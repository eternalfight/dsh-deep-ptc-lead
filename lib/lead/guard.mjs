// Lead-mode delegation guards (docs/GUARD-SPEC.md §1-§5).
// Same shape as lib/rules.mjs reachabilityGuard: (config, ledgerOf, teamsOf,
// langOf) => (exec) => denialReason | undefined, mounted on tools/pre-execute
// by lib/index.mjs (task-6). Counting/reset of directWork lives in the ledger
// fold (docs/LEAD-CONTRACT.md §1.2); the guard only reads the streak and owns
// escape-hatch bookkeeping (overrides) written back onto the live state.
// Fault isolation: any internal error must never block a tool call.

import { readyTasks, realTasks, statusOf } from './board.mjs';

const COORDINATION = new Set([
  'list_agents', 'spawn_teammate', 'send_message', 'wait_agent', 'interrupt_agent',
  'team_task_create', 'team_task_get', 'team_task_list', 'team_task_update',
  'create_goal', 'get_goal', 'update_goal', 'todo_write', 'ask_user_question',
  'subagent', 'subagent_fork', 'workflow', 'plan_mode',
  'ops_read_files', 'ops_inspect_local_file', 'ops_glob', 'ops_grep', 'ops_stat',
  'ops_result', 'list_mcp_resources', 'list_mcp_resource_templates', 'read_mcp_resource',
  'web_search', 'web_fetch', 'research', 'cache_search', 'advanced_search', 'multi_search',
  'platform_search', 'video_search', 'weather', 'acp_status', 'acp_read_original_image',
  'search_context', 'compress', 'decompress', 'skill',
]);
const COORDINATION_PREFIXES = ['schedule_', 'cordis_inspect_'];

const PRODUCTION = new Set([
  'write', 'edit', 'ops_write_file', 'ops_edit_file', 'ops_replace',
  'ops_copy', 'ops_move', 'ops_remove',
  'ops_bash', 'bash', 'pwsh', 'zsh',
]);

// PTC mode's transport, not work. In a Deep PTC session every real tool call is a
// sub-call dispatched from a `run_code` program (host: `tool/ptc-dispatch-start`),
// and the host reserves `run_code` itself as presentation transport - `tools.restrict()`
// refuses to even name it. Judging the transport as production meant the streak
// counted one solo write per step no matter what the program dispatched, and the
// denial landed on `run_code`, i.e. on the session's entire tool surface instead of
// on the offending call. The dispatched tools are judged individually.
const TRANSPORT = new Set(['run_code']);

const PATH_KEYS = ['file_path', 'path', 'target'];

const VERIFICATION_PREFIXES = [
  'npm test', 'npm run test', 'npm run check', 'npm run lint', 'npm run check:',
  'npx vitest', 'npx jest', 'node --test',
  'git status', 'git log', 'git diff', 'git show --stat', 'git show -s',
];

export function isVerificationCommand(command) {
  if (typeof command !== 'string') return false;
  const text = command.trim().toLowerCase();
  return VERIFICATION_PREFIXES.some(prefix => text === prefix || text.startsWith(prefix + ' '));
}

function isCoordination(name) {
  return COORDINATION.has(name) || COORDINATION_PREFIXES.some(prefix => name.startsWith(prefix));
}

// git diff --staged etc: `git diff`/`git log` prefixes already match; bare `git diff`
// variants with flags before subcommand are treated as PRODUCTION (conservative).

function normalizePath(p) {
  return String(p).replaceAll('\\', '/').toLowerCase().replace(/\/$/, '');
}

function pathOf(args) {
  for (const key of PATH_KEYS) {
    if (typeof args?.[key] === 'string') return args[key];
  }
  return undefined;
}

function liveTasks(teamsOf, agent) {
  try {
    const teams = teamsOf(agent);
    if (!teams || typeof teams.listTasks !== 'function') return undefined;
    return { tasks: teams.listTasks(agent) ?? [], self: teams.selfName };
  } catch {
    return undefined;
  }
}

// §2/§3 — the delegation guard proper.
// alertOf(agent, line) (optional): durable-alert channel. The guard's own pushes into
// state.alerts make the line visible in the current projection view, but that mutation
// is not appended to the session log and is replaced on the next fold; mount.mjs wires
// alertOf to ledger.mutate so advise lines survive. Dedupe is by includes() on the
// merged array, so the double write is idempotent.
export function delegationGuard(config, ledgerOf, teamsOf = () => undefined, langOf = () => undefined, alertOf = () => {}) {
  const maxDirectWrites = config.maxDirectWrites ?? 5;
  const maxOverridesPerTurn = config.maxOverridesPerTurn ?? 3;
  let lastDenial; // { key, turn, agentId } — retry escape hatch memory

  const denialText = (count, roster, lang) => {
    const rosterText = (roster ?? []).slice(0, 8).map(member => `${member.name}:${member.status}`).join(', ');
    return lang === 'zh'
      ? `Deep PTC Lead：你已连续 ${count} 次亲自生产操作，期间没有任何协调动作。你是 Lead——先把这块拆成 team_task_create 指派给队友（subagent / subagent_fork 也算分发），盯住任务板而不是自己写完。花名册：${rosterText || '（无人——正是该派活的时候）'}。确实必须亲自做：原样重试一次本调用（系统记为 override 并提示用户)。`
      : `Deep PTC Lead: ${count} consecutive production calls with no coordination action. You are the Lead: split this into a team_task_create and delegate (subagent / subagent_fork count as delegation); steer the board instead of writing it yourself. Roster: ${rosterText || '(empty — delegation time)'}. If it truly must be done hands-on: retry this exact call once (recorded as an override and surfaced to the user).`;
  };

  const scopeConflictText = (path, task, lang) => lang === 'zh'
    ? `Deep PTC Lead：${path} 在任务 ${task.id}「${task.subject ?? ''}」的作业范围内，owner=${task.owner ?? task.ownerName}。越界写入会互相覆盖：先 send_message 找 ${task.owner ?? task.ownerName} 协调，或由 Lead 调整任务范围。`
    : `Deep PTC Lead: ${path} lies inside the write scope of task ${task.id} "${task.subject ?? ''}" owned by ${task.owner ?? task.ownerName}. Out-of-scope writes overwrite each other: coordinate via send_message first, or re-scope the task as Lead.`;

  return exec => {
    if (config.leadMode === 'off') return undefined;
    try {
      const state = ledgerOf(exec.agent);
      if (!state || !state.directWork) return undefined;
      const name = exec.name;
      const args = exec.arguments ?? {};
      const lang = langOf() === 'en' ? 'en' : 'zh';
      const dw = state.directWork;

      // §3 write-scope conflict (fs-writing production tools only; deny in strict).
      if (PRODUCTION.has(name) && name !== 'ops_bash' && name !== 'bash' && name !== 'pwsh' && name !== 'zsh') {
        const path = pathOf(args);
        if (path) {
          const live = liveTasks(teamsOf, exec.agent);
          const tasks = (live?.tasks ?? state.board ?? [])
            .filter(task => (task.status ?? task.state) === 'in_progress' && Array.isArray(task.writeScopes) && task.writeScopes.length);
          const self = live?.self ?? exec.agent?.id;
          const ownerIsSelf = task => {
            const owner = task.owner ?? task.ownerName;
            return owner !== undefined && owner === self;
          };
          const hit = tasks.find(task => !ownerIsSelf(task)
            && task.writeScopes.some(scope => normalizePath(path).startsWith(normalizePath(scope))));
          if (hit) {
            if (config.leadMode === 'strict') return scopeConflictText(path, hit, lang);
            // advise: annotate only — the ledger alerts channel carries the ⚠ line.
            if (Array.isArray(state.alerts)) {
              const line = `⚠ scope: ${path} overlaps task ${hit.id} (${hit.owner ?? hit.ownerName})`;
              if (!state.alerts.includes(line) && state.alerts.length < 4) state.alerts.push(line);
              try { alertOf(exec.agent, line); } catch { /* durable copy is best-effort */ }
            }
          }
        }
      }

      if (isCoordination(name)) return undefined; // reset is folded by the ledger
      if (TRANSPORT.has(name)) return undefined; // PTC transport: the sub-calls are judged
      if (!PRODUCTION.has(name)) return undefined; // neutral

      // §2 production streak.
      if (isVerificationCommand(args.command)) return undefined; // never denies (counted by fold)
      // The per-turn override budget is reset by the `turn/start` fold, not here.
      // ToolExecutionInput has no `turn` field, so a real host leaves exec.turn
      // undefined; deriving one from state.turn made this compare `dw.turn`
      // (written by the fold, and re-written by our own state write-back) against
      // the live turn on every single call, so `overrides` was cleared before it
      // could ever reach maxOverridesPerTurn. Only trust an explicit exec.turn.
      const turn = Number.isFinite(exec.turn) ? exec.turn : (state.turn ?? 0);
      if (Number.isFinite(exec.turn) && dw.turn !== turn) {
        dw.turn = turn;
        dw.overrides = 0;
        lastDenial = undefined;
      }
      const thresholdHit = (dw.count ?? 0) >= maxDirectWrites;
      if (!thresholdHit) return undefined; // below threshold — allowed (fold counts)
      if (config.leadMode !== 'strict') {
        if (Array.isArray(state.alerts)) {
          const line = lang === 'zh' ? `⚠ 单干连击 ${dw.count} 次：先分发再继续` : `⚠ ${dw.count}-call solo streak: delegate before continuing`;
          if (!state.alerts.includes(line) && state.alerts.length < 4) state.alerts.push(line);
          try { alertOf(exec.agent, line); } catch { /* durable copy is best-effort */ }
        }
        return undefined;
      }

      // Escape hatch: exact retry of the denied call passes once.
      const key = `${exec.agent?.id ?? ''}\u0000${turn}\u0000${name}\u0000${JSON.stringify(args)}`;
      if (lastDenial && lastDenial.key === key) {
        lastDenial = undefined;
        dw.overrides = (dw.overrides ?? 0) + 1;
        dw.count = 0; // fresh streak after the override (fold continues from here)
        if (dw.overrides >= maxOverridesPerTurn && state.nudges) state.nudges.escalated = true;
        return undefined;
      }
      lastDenial = { key, turn };
      // Prefer the live tree roster (who is actually here now); the ledger roster
      // is only a memory of names seen in list_agents rows.
      const liveMembers = (() => {
        try { return liveTasks(teamsOf, exec.agent)?.members; } catch { return undefined; }
      })();
      return denialText(dw.count, Array.isArray(liveMembers) && liveMembers.length ? liveMembers : state.roster, lang);
    } catch {
      return undefined; // fault isolation: guards never block production
    }
  };
}

// §4 — false-completion guard. Mounted even when leadMode=off (goal integrity
// is mode-independent); independently disable via config.falseCompletionGuard=false.
export function leadFalseCompletionGuard(config, ledgerOf, teamsOf = () => undefined, langOf = () => undefined) {
  if (config.falseCompletionGuard === false) return () => undefined;
  return exec => {
    try {
      if (exec.name !== 'update_goal') return undefined;
      const args = exec.arguments ?? {};
      if (args.action !== 'complete') return undefined;
      const state = ledgerOf(exec.agent) ?? {};
      const live = liveTasks(teamsOf, exec.agent);
      // Only the real Team board counts here. A todo_write row cannot be verified or
      // completed through team_task_get/update, so counting it would deny a goal
      // completion with a demand the Lead has no tool to satisfy (lib/lead/board.mjs).
      const board = realTasks(live?.tasks ?? state.board ?? []);
      // No team footprint at all (solo goal, never used the board, never spawned,
      // never accepted a task): goal integrity is a LEAD rule — leave solo sessions
      // alone or every personal goal completion would demand task evidence.
      if (!board.length && !(state.roster?.length) && !state.lastTaskGetAt) return undefined;
      const pending = board.filter(task => (task.status ?? task.state) === 'pending').length;
      const inProgress = board.filter(task => (task.status ?? task.state) === 'in_progress').length;
      const lang = langOf() === 'en' ? 'en' : 'zh';
      if (pending > 0 || inProgress > 0) {
        return lang === 'zh'
          ? `Deep PTC Lead：任务板未完成（pending ${pending} / in_progress ${inProgress}）。先逐项 team_task_get 验收并 complete，再收口 goal。`
          : `Deep PTC Lead: the board is unfinished (pending ${pending} / in_progress ${inProgress}). Accept each task via team_task_get and complete them before closing the goal.`;
      }
      if (!state.lastTaskGetAt) {
        return lang === 'zh'
          ? 'Deep PTC Lead：本 goal 周期内没有任何 team_task_get 验收证据——看板全绿但没验过不算完。先 team_task_get 逐项验收再 complete。'
          : 'Deep PTC Lead: no team_task_get acceptance evidence in this goal cycle — a green board nobody verified is not done. Run team_task_get on each task first.';
      }
      return undefined;
    } catch {
      return undefined;
    }
  };
}

// §5 — next-action annotation (used by task-5 radar; pure).
// Only real Team board rows count: a todo_write row cannot be assigned or claimed
// (lib/lead/board.mjs), so pointing at one would be advice the Lead cannot follow.
export function nextActionFor({ board = [], members = [] }) {
  const ready = readyTasks(board);
  if (ready.length) return `还有 ready 未认领任务：${ready.map(task => task.id).join(', ')}——指派或认领。`;
  const free = realTasks(board).filter(task => statusOf(task) === 'pending');
  if (free.length) return `${free.map(task => task.id).join(', ')} 可拆解指派。`;
  const idle = members.filter(member => member.status === 'idle');
  if (idle.length) return `${idle.map(member => member.name).join(', ')} 空闲——拆解任务给他/她，别让自己停下来。`;
  return '跑差距检查：整合 / 验收 / 衍生活；三类皆空才向用户交付。';
}

// §8 — teammate concurrency cap (user rule: e.g. at most two teammates working at
// once). Counts every call that STARTS new work: spawning a teammate, and also
// waking an idle one with send_message (a wake opens a new turn, which is a new
// concurrent teammate without a spawn call anywhere - observed: two wakes took a
// team from 2 busy to 4 busy, then a spawn was allowed on top for 5). Steering a
// teammate that is already running costs nothing and is never blocked.
// strict denies with a bounded escape hatch; advise only pushes an alert line.
// maxConcurrentTeammates: 0 disables. Counted busy = teammates running a turn now
// (or still provisioning, which already holds a slot). A wake of a teammate that
// is NOT running also takes a slot: it opens a turn, so it is a new concurrent
// worker. The host disposes an idle continuable child, so such a teammate is no
// longer in agents.list() - the ledger roster supplies the name.
// Every tool that can start children under this agent. A workflow script calls
// agent() repeatedly with the caller as parent, so entering a run is a fan-out
// even though the tool itself names no teammate.
const SPAWN_TOOLS = new Set(['spawn_teammate', 'subagent', 'subagent_fork', 'workflow']);
const WAKE_TOOL = 'send_message';
const BUSY_STATUSES = new Set(['running', 'provisioning']);

// Where send_message names its recipient. Kept tolerant: the field has been
// 'agent' on every host we have seen, but a rename must degrade to "not a wake"
// (allow) rather than to a false block.
function wakeTargetName(args) {
  if (!args || typeof args !== 'object') return undefined;
  for (const key of ['agent', 'target', 'name', 'to']) {
    const value = args[key];
    if (typeof value === 'string' && value.trim() !== '') return value.trim();
  }
  return undefined;
}

export function concurrencyGuard(config, membersOf = () => undefined, langOf = () => 'zh', alertOf = () => {}, knownNamesOf = () => undefined) {
  const max = Number.isFinite(config?.maxConcurrentTeammates) ? config.maxConcurrentTeammates : 2;
  if (!max || max <= 0) return () => undefined;
  const lastDenial = new Map();
  // Slots booked by calls that were allowed but are not visible in the live
  // roster yet. A burst issues several spawns inside a single step and each call
  // reads a roster where no new teammate has registered yet, so counting only
  // running teammates let the cap count zero every time and never fire
  // (observed: six subagents issued within 8 ms under a cap of three, zero
  // denials). A booking is released as soon as the roster grows to account for
  // it, and it goes stale on its own if the host rejected that call.
  const booked = new Map();
  const RESERVATION_TTL_MS = 45_000;
  // The escape hatch is for a human decision taken right now, not for a retry
  // the lead issues two minutes later. Observed bypass: a spawn was denied at
  // 10:01:18, then the byte-identical call was re-issued at 10:03:33 and passed.
  const OVERRIDE_WINDOW_MS = 60_000;
  const OVERRIDE_COOLDOWN_MS = 300_000;
  return exec => {
    try {
      const tool = exec?.name;
      const isSpawn = SPAWN_TOOLS.has(tool);
      const isWake = tool === WAKE_TOOL;
      if (!isSpawn && !isWake) return undefined;
      const members = membersOf(exec.agent);
      if (!Array.isArray(members)) return undefined; // live roster unavailable: never block blind
      const busy = members.filter(m => BUSY_STATUSES.has(m?.status));
      // A wake only starts work when the recipient is not already running.
      let wakes = undefined;
      if (isWake) {
        const target = wakeTargetName(exec.arguments);
        if (target === undefined) return undefined;
        const member = members.find(m => m?.name === target);
        if (member !== undefined) {
          if (BUSY_STATUSES.has(member.status)) return undefined; // steering, not starting
        } else {
          // The recipient is not in the live tree. That is the normal state of an
          // idle teammate: the host disposes a continuable child once it settles,
          // so it leaves agents.list() and later agents.get() still reports
          // 'inactive'. The name survives in the ledger roster, and a send to it
          // resumes the child and opens a new turn - which is a new concurrent
          // teammate even though nothing was spawned. Treating an unresolvable
          // name as "not a teammate" made every such wake free: observed 53 wakes
          // in one session, zero denials, four children running at once under a
          // cap of two. A name nobody ever saw is still not our business.
          const known = knownNamesOf(exec.agent);
          const isKnown = Array.isArray(known) && known.some(name => name === target);
          if (!isKnown) return undefined;
        }
        wakes = target;
      }
      const owner = exec.agent?.id ?? '?';
      const now = Date.now();
      const rec = booked.get(owner) ?? { pending: 0, seen: 0, at: 0, overriddenAt: 0 };
      booked.set(owner, rec);
      if (rec.pending > 0) {
        // Roster growth consumes bookings: those teammates showed up.
        if (busy.length >= rec.seen + rec.pending) rec.pending = 0;
        else if (busy.length > rec.seen) rec.pending -= busy.length - rec.seen;
        if (rec.pending > 0 && now - rec.at >= RESERVATION_TTL_MS) rec.pending = 0;
      }
      rec.seen = busy.length;
      const taken = busy.length + rec.pending;
      if (taken < max) {
        rec.pending += 1;
        rec.at = now;
        return undefined;
      }
      const lang = langOf() === 'en' ? 'en' : 'zh';
      const names = busy.map(m => m?.name).filter(Boolean).slice(0, 6).join('、');
      // Booked teammates are named separately: the roster cannot show someone
      // the host has not registered yet, and a count with no explanation reads
      // like a bug to the lead.
      const spawned = rec.pending;
      const parts = [];
      if (names) parts.push(names);
      if (spawned > 0) parts.push(lang === 'zh' ? `另有 ${spawned} 个刚派出` : `${spawned} just spawned`);
      const roster = parts.length ? parts.join(lang === 'zh' ? '，' : ' ') : (lang === 'zh' ? '见花名册' : 'see roster');
      const count = taken > max
        ? (lang === 'zh' ? `${max}/${max} 上限，另超编 ${taken - max}` : `${max}/${max} (over by ${taken - max})`)
        : `${taken}/${max}`;
      if ((config?.leadMode ?? 'advise') === 'strict') {
        const key = `${owner}\u0000${exec.turn ?? 0}\u0000${tool}\u0000${wakes ?? ''}`;
        const argsKey = JSON.stringify(exec.arguments ?? null);
        const previous = lastDenial.get(key);
        const fresh = previous !== undefined
          && previous.argsKey === argsKey
          && previous.used !== true
          && now - previous.at <= OVERRIDE_WINDOW_MS
          && now - (rec.overriddenAt ?? 0) >= OVERRIDE_COOLDOWN_MS;
        if (fresh) {
          // Escape hatch: this identical retry passes once, and whatever it
          // starts still holds a slot, so the override cannot be stacked.
          previous.used = true;
          rec.overriddenAt = now;
          rec.pending += 1;
          rec.at = now;
          return undefined;
        }
        lastDenial.set(key, { argsKey, used: false, at: now });
        if (wakes !== undefined) {
          return lang === 'zh'
            ? `Deep PTC Lead：并发干活中的队友已达 ${count}（${roster}）。叫醒 ${wakes} 等于再开一个；先 wait_agent 收一个，再叫。`
            : `Deep PTC Lead: ${count} teammates are already working (${roster}). Waking ${wakes} opens another turn; let someone finish (wait_agent) before waking more.`;
        }
        return lang === 'zh'
          ? `Deep PTC Lead：并发干活中的队友已达 ${count}（${roster}）。先 wait_agent 等收尾或验收已完成任务，再开新队友；确需超编可在 60 秒内原样重试这一次（每人每 5 分钟一次）。`
          : `Deep PTC Lead: ${count} teammates are already working (${roster}). Let someone finish (wait_agent / accept tasks) before spawning more; retry this exact call within 60 seconds if you truly need an override (once per five minutes).`;
      }
      const line = wakes !== undefined
        ? (lang === 'zh'
          ? `⚠ 并发：干活中队友 ${count}（${roster}）——叫醒 ${wakes} 会再多一个，先收尾`
          : `⚠ concurrency: ${count} teammates working (${roster}) — waking ${wakes} adds another; finish current work first`)
        : (lang === 'zh'
          ? `⚠ 并发：干活中队友 ${count}（${roster}）——到上限先收尾再招人`
          : `⚠ concurrency: ${count} teammates working (${roster}) — finish current work before spawning more`);
      try { alertOf(exec.agent, line); } catch { /* best effort */ }
      return undefined;
    } catch {
      return undefined; // fault isolation: never block a call because the guard broke
    }
  };
}

