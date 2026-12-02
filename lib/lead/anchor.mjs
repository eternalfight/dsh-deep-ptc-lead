// Lead identity anchor: renderLedger turns deepPtcLeadState into the small
// 【LEAD LEDGER】 block; installLeadAnchor re-injects it on every agent/pre-step so
// the Lead's role memory survives context compaction (the waterfall replaces the
// messages entering the step - docs/HOST-PROBE.md §5, docs/LEAD-CONTRACT.md §2).
// Pure render + separate mount, so both halves are directly unit-testable.
import { isDeepPtcSession } from '../session-preset.mjs';
import { isTodoRow, todoProgress } from './board.mjs';
import { makeIsLead } from './team.mjs';
import { createLeadAnchorMessage, isLeadAnchor } from './anchor-message.mjs';

export const ANCHOR_MARK = '【LEAD LEDGER】';
export const IDENTITY_LINE = `${ANCHOR_MARK}身份五职责：拆解→分发→盯梢→验收→整合。刚刚发生过压缩时，以本块为准（不要凭记忆单干）。`;

const MAX_ROSTER_ROWS = 8;
const MAX_BOARD_ROWS = 10;
const MAX_JOB_ROWS = 6;

const minutesSince = (now, ts) => (Number.isFinite(ts) ? Math.max(0, Math.round((now - ts) / 60000)) : null);

// One line only: the shift is on, and what the anchor cannot know is how much of its
// budget is gone. Without it a compaction mid-shift leaves a model that does not know
// it may not ask questions, which is exactly the failure the shift exists to prevent.
function nightLine(night, now) {
  if (!night || night.phase !== 'running') return null;
  const left = Math.max(0, Math.round(((night.endsAt ?? 0) - now) / 60000));
  const done = (night.checklist ?? []).filter(row => row.done).length;
  return `夜班：进行中，剩 ${left} 分钟、第 ${night.goalRounds ?? 0}/${night.maxRounds ?? 0} 轮，清单 ${done}/${(night.checklist ?? []).length}（无人值守：不提问、不问确认，做完用 deep_night check 打勾）`;
}

// Pure. Token budget stays ~400 by capping every section (contract §2).
// lang is reserved for an English rendering (contract §3 persona is zh-first; the
// anchor keeps zh for both for now so tests have one canonical string).
export function renderLedger(state, { now = Date.now(), lang = 'zh', stallMinutes = 5, maxOverridesPerTurn = 3, night = null } = {}) {
  void lang;
  if (!state || state.leadSession !== true) return '';
  const lines = [IDENTITY_LINE];
  // Alert lines may already carry their own ⚠ (guard advise lines, escalated
  // watchdog lines) - never double-prefix, the ⚠ is the visual flag.
  for (const alert of state.alerts ?? []) {
    const text = String(alert);
    lines.push(text.startsWith('⚠') ? text : `⚠ ${text}`);
  }
  const objective = state.objective ?? { text: '', status: 'none' };
  if (objective.text || objective.status !== 'none') {
    lines.push(`目标：${objective.text || '（未登记）'}〔${objective.status}〕`);
  }
  const roster = (state.roster ?? []).slice(0, MAX_ROSTER_ROWS);
  if (roster.length) {
    lines.push(`花名册：${roster.map(member => {
      const idle = minutesSince(now, member.lastSeenAt);
      return `${member.name}:${member.status}${idle === null ? '' : `（静默 ${idle}m）`}`;
    }).join('、')}`);
  }
  // Only real Team tasks can be claimed; todo_write rows share the same array but
  // no team_task_* tool can ever touch them (lib/lead/board.mjs explains why).
  const board = (state.board ?? []).filter(row => !isTodoRow(row));
  const cells = [
    ...board
      .filter(row => row.status === 'pending' && !row.owner && !(row.blockedBy ?? []).length)
      .map(row => `${row.id}待认领`),
    ...board.filter(row => row.status === 'in_progress')
      .map(row => `${row.id}→${row.owner ?? '?'}`),
  ];
  if (cells.length) {
    const shown = cells.slice(0, MAX_BOARD_ROWS);
    lines.push(`看板：${shown.join('、')}${cells.length > shown.length ? `…等${cells.length}项` : ''}`);
  }
  const todos = todoProgress(state.board);
  if (todos.total) lines.push(`待办：${todos.done}/${todos.total} 已完成（个人清单，不是任务板，不能认领）`);
  const jobs = (state.jobs ?? []).filter(job => job.status === 'running');
  if (jobs.length) {
    lines.push(`在跑：${jobs.slice(0, MAX_JOB_ROWS).map(job => {
      const age = minutesSince(now, Number.isFinite(job.lastActedAt) ? job.lastActedAt : job.startedAt);
      const stall = age !== null && age > stallMinutes ? '⚠stall' : '';
      return `${job.id}${job.purpose ? ` ${job.purpose}` : ''}（${age ?? '?'}m）${stall}`;
    }).join('、')}`);
  }
  const shift = nightLine(night, now);
  if (shift) lines.push(shift);
  const direct = state.directWork ?? { count: 0, overrides: 0 };
  lines.push(`直写连击：${direct.count}（本轮越权 ${direct.overrides}/${maxOverridesPerTurn}）`);
  return lines.join('\n');
}

// Mount per the host's own injector precedent (dsh-tmux-context, dsh-agent-instructions,
// dsh-repeat-tool-reminder): await next(), then return the anchor prepended to the
// DECISION. The step enters `decision.messages`, not `payload.messages`
// (dsh-agent-loop/lib/index.js `preStep`), so mutating the payload - what this function
// used to do - injected nothing. `{ prepend: true }` puts us outside the loop's own
// default, which appends the projected runtime context.
// Gates (contract §2): leadMode !== 'off', the session is deep-ptc, and the agent is
// the Lead - teammate sessions carry the same preset, so isLead must gate.
export function installLeadAnchor(ctx, ledger, config = {}) {
  const leadMode = config.leadMode ?? 'advise';
  const stallMinutes = config.stallMinutes ?? 5;
  const maxOverridesPerTurn = config.maxOverridesPerTurn ?? 3;
  // Default lead test comes from lib/lead/team.mjs: the subagent tree root of a
  // deep-ptc session. The old membership probe (tryMembership/membership) was
  // removed from the host, which made this default return false forever and the
  // anchor never inject. Injectable through config for tests.
  const isLead = typeof config.isLead === 'function' ? config.isLead : makeIsLead(ctx);
  // Tests inject the constructor; the mount passes the runtime's own (see mount.mjs).
  const build = typeof config.createAnchor === 'function'
    ? config.createAnchor
    : text => createLeadAnchorMessage(config.createUserMessage, text);
  const install = () => ctx.on('agent/pre-step', async (payload, next) => {
    const proceed = () => (typeof next === 'function' ? next() : undefined);
    if (leadMode === 'off') return proceed();
    const agent = payload?.agent;
    const session = agent?.session;
    if (!isDeepPtcSession(ctx, session)) return proceed();
    if (!isLead(agent)) return proceed();
    const decision = await proceed();
    if (decision?.kind !== 'enter' || !Array.isArray(decision.messages)) return decision;
    // A message already admitted stays: the anchor restates state, never erases a turn.
    if (decision.messages.some(isLeadAnchor)) return decision;
    try {
      // The night shift is a separate projection, so the ledger cannot see it. Read it
      // through the injected reader and let a missing one be simply "no shift": the
      // anchor is the last thing allowed to fail over an optional layer.
      let night = null;
      if (typeof config.readNight === 'function') {
        try { night = config.readNight(session); } catch { night = null; }
      }
      const text = renderLedger(ledger.view(session), {
        now: Date.now(), stallMinutes, maxOverridesPerTurn, night,
      });
      if (!text) return decision;
      return { ...decision, messages: [build(text), ...decision.messages] };
    } catch (error) {
      ctx.logger?.warn?.('Deep PTC: lead anchor skipped (%s)', error?.message ?? error);
      return decision;
    }
  }, { prepend: true });
  return ctx.effect(install);
}
