// Lead watchdog (task-3, docs/LEAD-CONTRACT.md §4, docs/HOST-PROBE.md §2/§6):
// two timers of attention for the Lead - (1) job watchdog: a running job whose
// ledger row stopped getting output events, or a failed/killed job nobody has
// acted on, nags via the alerts channel; (2) anti-stall watchdog: an active
// objective with every wake source empty (no running job, no in-progress task,
// no fresh teammate signal, no pending ask) and a silent Lead gets an idle
// roll-call - escalating to a double ⚠ after two ignored rounds.
// Nudges ride state.alerts, rendered into every pre-step block by the anchor -
// but a Lead that has stopped generates no steps at all, which is exactly when
// the roll-call is needed. With idleWake on (default) and the host schedule
// service present, every due roll-call also files a one-shot {kind:'after'}
// delivery to the lead's own session (schedule.create, docs/HOST-PROBE.md §6):
// the delivery wakes the session so the ⚠ line actually lands. Without the
// service the layer degrades to the nudge-at-next-pre-step baseline. Turns
// caused by our own delivery are attributed (stateSignature) so the wake loop
// cannot keep resetting its own escalation counter.
// Ledger bookkeeping lives in state.nudges (free-form per contract §1.1); the
// fold never touches it. Writes go through ledger.mutate only - setAlerts
// REPLACES the array and would drop the guard's advise lines.
import { isDeepPtcSession } from '../session-preset.mjs';
import { makeIsLead } from './team.mjs';

const DEFAULT_INTERVAL_MS = 15_000;
const MAX_ALERTS = 4; // keep in sync with ledger MAX_ALERTS
const IDLE_ROUNDS = 2; // nudges before escalation
const WAKE_MARKER = '【LEAD-WAKE】'; // carried in the delivered prompt (logs/tests)
const WAKE_EARLY_MS = 60_000; // a scheduled delivery may land slightly early

// Lines this module owns; everything else in state.alerts is foreign (guard
// advise lines, future producers) and survives merges untouched.
const OWNED = ['⚠ job ', '⚠⚠ job ', '⚠ 空闲点名', '⚠⚠ 空闲点名'];
const ownedByWatchdog = line => OWNED.some(prefix => String(line).startsWith(prefix));

const minutes = ms => Math.max(0, Math.round(ms / 60_000));
const objectiveShort = text => String(text ?? '').replace(/\s+/g, ' ').trim().slice(0, 20);

// Cheap "did anything move" digest for wake attribution: statuses, owners,
// job progress, solo-work count. Reads that never reach the ledger are not
// visible work - which is the point of the attribution window.
function stateSignature(state) {
  return JSON.stringify([
    state.objective?.status ?? null,
    (state.board ?? []).map(row => [row.id, row.status, row.owner ?? null]),
    (state.roster ?? []).map(member => [member.name, member.status, member.lastSeenAt ?? null]),
    (state.jobs ?? []).map(job => [job.id, job.status, job.lastActedAt ?? null]),
    state.directWork?.count ?? 0,
    state.lastTaskGetAt ?? null,
  ]);
}

export function installLeadWatchdog(ctx, ledger, config = {}) {
  const leadMode = config.leadMode ?? 'advise';
  if (leadMode === 'off') return { tick() {}, dispose() {} };

  const now = typeof config.now === 'function' ? config.now : () => Date.now();
  const stallMs = (config.stallMinutes ?? 5) * 60_000;
  const idleMs = (config.idleNudgeMinutes ?? 2) * 60_000;
  const lang = typeof config.lang === 'function' ? config.lang : () => undefined;
  const idleWake = config.idleWake !== false;
  let wakeWarned = false;

  // Per-session memory that does not belong in the durable ledger: the last
  // ledger `turn` we saw (turn growth = Lead activity) and when we last saw
  // any Lead activity at all (idle clock). Job last-activity is read from the
  // ledger rows themselves - the fold refreshes row.lastActedAt on every
  // job/output event, so the watchdog never has to read job output (and must
  // never call jobs.read(): it consumes the model's cursor, docs/HOST-PROBE.md §2).
  const sessions = new Map(); // session -> { key, lastActivityAt }
  let warned = false;
  const warnOnce = error => {
    if (warned) return;
    warned = true;
    ctx.logger?.warn?.('Deep PTC: lead watchdog degraded (%s); job/idle nudges are off until restart', error?.message ?? error);
  };

  const isLead = makeIsLead(ctx);
  const leadAgents = () => {
    const agents = ctx.get?.('agents')?.list?.() ?? [];
    const out = [];
    for (const agent of agents) {
      try {
        // Same predicate the guards use (lib/lead/team.mjs): a deep-ptc session
        // that is the root of its subagent tree. The removed membership probe
        // made this list always empty, so no job was ever watched.
        if (isLead(agent)) out.push(agent);
      } catch {
        // membership unknown -> not a lead (strict, same rule as mount.mjs)
      }
    }
    return out;
  };

  // One inspection pass. Exported via the return handle so tests (and a future
  // schedule-based check) can drive it without waiting for the timer.
  function tick() {
    try {
      const ts = now();
      for (const agent of leadAgents()) {
        const session = agent.session;
        const state = ledger.view(session);
        if (!state || state.leadSession !== true) continue;

        const sig = stateSignature(state);
        let entry = sessions.get(session);
        if (!entry) {
          entry = { lastActivityAt: ts, prevTurn: state.turn ?? 0, prevSig: sig };
          sessions.set(session, entry);
        }

        // --- Lead activity detection: ledger turn growth means the Lead spoke.
        // Wake attribution: when we scheduled this roll-call ourselves, the
        // delivered prompt's turn alone must NOT reset the idle clock - the
        // wake loop would otherwise reset its own escalation and ⚠⚠ would
        // never arrive. Inside the predicted delivery window, only a state
        // change counts as real activity (documented approximation).
        const turn = state.turn ?? 0;
        const wake = state.nudges?.wake;
        const sigChanged = sig !== entry.prevSig;
        entry.prevSig = sig;
        if (turn !== entry.prevTurn) {
          entry.prevTurn = turn;
          const predicted = wake && Number.isFinite(wake.requestedAt)
            ? wake.requestedAt + (wake.afterSeconds ?? 0) * 1000
            : null;
          if (predicted !== null && !wake.attributedAt && !sigChanged
            && ts >= predicted - WAKE_EARLY_MS && ts <= predicted + idleMs) {
            recordNudge(ledger, session, s => {
              if (s.nudges?.wake) s.nudges.wake.attributedAt = ts;
            });
          } else {
            entry.lastActivityAt = ts;
          }
        }

        const nudges = state.nudges ?? {};
        const alerts = [];

        // --- (1) job stall: running rows silent past stallMinutes. The line
        // holds in the block for as long as the stall stands; the nudge stamp
        // is recorded once (re-nudging cadence, if ever wanted, reads warnedAt).
        for (const job of state.jobs ?? []) {
          if (job.status !== 'running') continue;
          const last = Number.isFinite(job.lastActedAt) ? job.lastActedAt : job.startedAt;
          const silent = ts - last;
          if (silent > stallMs) {
            alerts.push(`⚠ job ${job.id}（${job.purpose || '后台任务'}）已 ${minutes(silent)} 分钟无输出增长——判断挂死还是静默：readAt 看内容，或 kill 掉换路`);
            if (!nudges.stalls?.[job.id]) {
              recordNudge(ledger, session, s => {
                const n = (s.nudges ??= {});
                (n.stalls ??= {})[job.id] = { warnedAt: ts };
              });
            }
          } else if (nudges.stalls?.[job.id]) {
            // output resumed: forget the stamp so a new stall can warn again.
            recordNudge(ledger, session, s => {
              if (s.nudges?.stalls?.[job.id]) delete s.nudges.stalls[job.id];
            });
          }
        }

        // --- (1b) settled-but-unhandled: failed/killed rows nag until the Lead
        // takes two turns (turn proxy for "acted", documented approximation).
        for (const job of state.jobs ?? []) {
          if (job.status !== 'failed' && job.status !== 'killed') continue;
          const mark = nudges.settled?.[job.id];
          if (!mark) {
            alerts.push(`⚠ job ${job.id}（${job.purpose || '后台任务'}）已 ${job.status} 未处置——看一眼 detail 决定修复或放行`);
            recordNudge(ledger, session, s => {
              const n = (s.nudges ??= {});
              (n.settled ??= {})[job.id] = { alertedAt: ts, turnAtAlert: turn };
            });
          } else if (turn < (mark.turnAtAlert ?? 0) + 2) {
            alerts.push(`⚠ job ${job.id}（${job.purpose || '后台任务'}）已 ${job.status} 未处置——看一眼 detail 决定修复或放行`);
          } else {
            recordNudge(ledger, session, s => {
              if (s.nudges?.settled?.[job.id]) delete s.nudges.settled[job.id];
            });
          }
        }

        // --- (2) anti-stall: objective open + every wake source empty + silent Lead.
        const objectiveOpen = ['active', 'paused', 'blocked'].includes(state.objective?.status);
        const anyRunningJob = (state.jobs ?? []).some(job => job.status === 'running');
        const anyTaskWorking = (state.board ?? []).some(row => row.status === 'in_progress');
        // Pending asks: no host pending-list API (HOST-PROBE §6) -> teammate
        // statuses are the ledger-folded proxy; unknown statuses never suppress
        // (conservative: only asking/paused count as "someone owes an answer").
        const pendingAsk = (state.roster ?? []).some(member => member.status === 'asking' || member.status === 'paused');
        const freshTeammate = (state.roster ?? []).some(member =>
          Number.isFinite(member.lastSeenAt) && ts - member.lastSeenAt < 2 * idleMs);
        const idleFor = ts - entry.lastActivityAt;
        const idleWarned = Array.isArray(nudges.idleWarnedAt) ? nudges.idleWarnedAt : [];

        if (objectiveOpen && !anyRunningJob && !anyTaskWorking && !pendingAsk && !freshTeammate
          && idleFor > idleMs) {
          const lastNudge = idleWarned.length ? idleWarned[idleWarned.length - 1] : 0;
          const due = ts - lastNudge > idleMs;
          const round = due ? idleWarned.length + 1 : idleWarned.length;
          if (round >= 1) {
            // The line stays in the block for as long as the roll-call stands -
            // re-nudging is what timestamps say; holding is what the Lead reads.
            const mark = round > IDLE_ROUNDS ? '⚠⚠' : '⚠';
            alerts.push(`${mark} 空闲点名（第 ${Math.min(round, IDLE_ROUNDS + 1)}/${IDLE_ROUNDS + 1}）：目标「${objectiveShort(state.objective?.text)}」未完成且唤醒源全空——team_task_list 差距检查拆任务派活，或确认完成交付`);
          }
          if (due) {
            recordNudge(ledger, session, s => {
              const n = (s.nudges ??= {});
              const list = Array.isArray(n.idleWarnedAt) ? n.idleWarnedAt : (n.idleWarnedAt = []);
              list.push(ts);
              if (round > IDLE_ROUNDS) n.escalated = true;
            });
            scheduleWake(session, ts, wake);
          }
        } else if (idleWarned.length && !objectiveOpen) {
          // objective closed or replaced: reset the roll-call counter.
          recordNudge(ledger, session, s => {
            if (s.nudges) { delete s.nudges.idleWarnedAt; delete s.nudges.escalated; }
          });
          clearWake(session);
        } else if (idleWarned.length && entry.lastActivityAt > idleWarned[idleWarned.length - 1]) {
          // the Lead moved after the last roll-call: the nag worked, reset.
          recordNudge(ledger, session, s => {
            if (s.nudges) { delete s.nudges.idleWarnedAt; delete s.nudges.escalated; }
          });
          clearWake(session);
        }

        // --- alerts merge: foreign lines (guard advise etc.) preserved, ours
        // rebuilt from scratch each tick, whole array capped.
        if (alerts.length || (state.alerts ?? []).some(ownedByWatchdog)) {
          recordNudge(ledger, session, s => {
            const foreign = (s.alerts ?? []).filter(line => !ownedByWatchdog(line));
            // Each side may hold at most MAX_ALERTS-1 slots, so neither a full
            // guard-alert list nor a burst of job signals can silence the other;
            // foreign lines keep the front in order. (Same rule as radar.mjs.)
            const merged = [...foreign.slice(0, MAX_ALERTS - 1), ...alerts.slice(0, MAX_ALERTS - 1)].slice(0, MAX_ALERTS);
            const same = merged.length === (s.alerts ?? []).length
              && merged.every((line, i) => line === s.alerts[i]);
            if (!same) s.alerts = merged;
          });
        }
      }
    } catch (error) {
      warnOnce(error);
    }
  }

  // recordNudge dedupes back-to-back identical mutations: view() is cheap but
  // mutate() appends a session record, so only write when the updater changes
  // something meaningful. We cannot cheaply diff here; instead batch the tick's
  // writes: the updaters below are idempotent (map-keyed), so a redundant write
  // costs one small record and never corrupts state.
  function recordNudge(ledgerHandle, session, updater) {
    ledgerHandle.mutate(session, updater);
  }

  // One pending self-wake per lead session, spaced by the roll-call cadence.
  // The wake stamp is recorded synchronously (the create is async): the next
  // tick sees the cooldown even before the service answers. Losing a previous
  // taskId on re-arm is fine - one-shots retire after delivery.
  function scheduleWake(session, ts, pending) {
    if (!idleWake) return;
    if (pending && ts - (pending.requestedAt ?? 0) < idleMs) return;
    const schedule = ctx.get?.('schedule');
    if (!schedule?.create) return; // baseline: nudges ride the next pre-step only
    const sessionId = typeof session === 'string' ? session : session?.id;
    if (!sessionId) return;
    const afterSeconds = Math.max(60, Math.min(3600, Math.round(idleMs / 1000)));
    recordNudge(ledger, session, s => {
      const n = (s.nudges ??= {});
      n.wake = { requestedAt: ts, afterSeconds };
    });
    const prompt = `${WAKE_MARKER} 定点点名：上一轮检查时目标未完成且唤醒源全空。现在跑一次差距检查：team_task_list 找未认领/未拆的任务并派发或认领，list_agents 看队友状态、叫醒闲着的，查后台任务是否有新输出；确无活可派时，向用户说明在等什么或交付。这条点名由 deep-ptc lead watchdog 插件安排，不是用户消息。`;
    Promise.resolve()
      .then(() => schedule.create(
        {
          title: 'Deep PTC lead roll-call',
          prompt,
          timing: { kind: 'after', after_seconds: afterSeconds },
          target: { kind: 'session', sessionId },
        },
        sessionId))
      .then(entry => {
        if (entry?.id) recordNudge(ledger, session, s => {
          if (s.nudges?.wake?.requestedAt === ts) s.nudges.wake.taskId = entry.id;
        });
      })
      .catch(error => {
        if (wakeWarned) return;
        wakeWarned = true;
        ctx.logger?.warn?.('Deep PTC: lead idle-wake scheduling failed (%s); nudges only ride the next pre-step', error?.message ?? error);
      });
  }

  function clearWake(session) {
    let wake;
    try {
      wake = ledger.view(session)?.nudges?.wake;
    } catch {
      wake = undefined;
    }
    if (!wake) return;
    recordNudge(ledger, session, s => {
      if (s.nudges) delete s.nudges.wake;
    });
    if (wake.taskId) {
      Promise.resolve()
        .then(() => ctx.get?.('schedule')?.edit?.({ id: wake.taskId, action: 'delete' }))
        .catch(() => {}); // best effort: a fired one-shot is a harmless roll-call
    }
  }

  const timer = setInterval(() => tick(), config.checkIntervalMs ?? DEFAULT_INTERVAL_MS);
  if (typeof timer === 'object' && timer) timer.unref?.();
  const dispose = () => clearInterval(timer);
  if (typeof ctx.effect === 'function') ctx.effect(() => dispose);

  void lang; // reserved: English alert texts (contract §3 keeps zh canonical)
  return { tick, dispose };
}
