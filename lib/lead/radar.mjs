// Dispatch radar (docs/LEAD-CONTRACT.md §5, task-5): every agent/pre-step it
// reads the live board/roster (agentTeams first, ledger fallback) and pushes
// 📡 lines into the ledger alerts channel - the same wake path as the watchdog:
// the anchor renders alerts at the head of the next 【LEAD LEDGER】, so the
// radar never needs a programmatic wake (docs/HOST-PROBE.md §6).
// Three signals:
//   a) a board task just flipped to completed while the goal is open -> append
//      the nextActionFor({board, members}) guidance line (held until the lead
//      moved two turns, the same "acted on it" proxy as the watchdog);
//   b) an idle roster member while a ready (pending, unowned, unblocked) task
//      exists -> name the pair;
//   c) >=3 open todo_write rows with no real board tasks and no roster ->
//      "plan without delegation": split the todo list into team tasks.
// Idempotent like the watchdog: lines are rebuilt every scan; foreign alerts
// (guard advise, watchdog ⚠) are preserved; only ledger.mutate writes.
import { isTodoRow, readyTasks } from './board.mjs';
import { nextActionFor } from './guard.mjs';
import { liveRoster, makeIsLead, teamOn } from './team.mjs';
import { isDeepPtcSession } from '../session-preset.mjs';

const MAX_ALERTS = 4;
const OWNED_PREFIX = '📡 ';
const ownedByRadar = line => String(line).startsWith(OWNED_PREFIX);

export function installLeadRadar(ctx, ledger, config = {}) {
  const leadMode = config.leadMode ?? 'advise';
  if (leadMode === 'off') return { dispose() {}, scan() {} };
  const isLead = typeof config.isLead === 'function' ? config.isLead : makeIsLead(ctx);
  const snapshots = new Map(); // session key -> { completed:Set<string>, nextAction?: {ids, turnAt} }
  const keyOf = session => session?.id ?? String(session);
  const statusOf = task => task.status ?? task.state;

  // Whether team_task_* exists for this session right now. The host registers those
  // tools only while Agent Teams is enabled, so advice that names one is advice the
  // model cannot act on when it is off. Unknown (service missing / throwing) counts
  // as off: staying quiet beats pointing at a tool that may not be there.
  const teamSession = agent => teamOn(ctx, agent);

  const liveTasks = (agent, state) => {
    try {
      const tasks = typeof ctx.get === 'function' ? ctx.get('agentTeams')?.listTasks?.(agent) : undefined;
      // Empty live board -> ledger rows, so todo_write-only plans (which never
      // touch the team service) are still visible to signal (c).
      return Array.isArray(tasks) && tasks.length ? tasks : state.board ?? [];
    } catch {
      return state.board ?? [];
    }
  };
  const liveMembers = (agent, state) => {
    try {
      // Team no longer exposes listMembers: the roster is the live subagent tree
      // under this lead (lib/lead/team.mjs). Fall back to the ledger's memory.
      const members = liveRoster(ctx, agent, state.roster);
      return Array.isArray(members) && members.length ? members : state.roster ?? [];
    } catch {
      return state.roster ?? [];
    }
  };

  const scan = agent => {
    const session = agent?.session;
    if (!session) return;
    const state = ledger.view(session);
    if (!state || state.leadSession !== true) return;
    const tasks = liveTasks(agent, state);
    const members = liveMembers(agent, state);
    const key = keyOf(session);
    const previous = snapshots.get(key);
    const previousCompleted = previous?.completed ?? new Set();
    const completed = new Set(tasks.filter(task => statusOf(task) === 'completed').map(task => task.id));
    const snapshot = previous ?? { completed: new Set() };
    snapshot.completed = completed;
    snapshots.set(key, snapshot);
    const lines = [];

    // a) acceptance -> next action
    if (previous) {
      const fresh = [...completed].filter(id => !previousCompleted.has(id));
      if (fresh.length) snapshot.nextAction = { ids: fresh, turnAt: state.turn ?? 0 };
    }
    if (snapshot.nextAction) {
      const turn = state.turn ?? 0;
      if (turn - snapshot.nextAction.turnAt < 2) {
        lines.push(`📡 任务 ${snapshot.nextAction.ids.join('、')} 已完成——下一步：${nextActionFor({ board: tasks, members })}`);
      } else {
        snapshot.nextAction = undefined;
      }
    }

    // b) idle member + ready task
    const idle = members.filter(member => member.status === 'inactive' || member.status === 'idle');
    const ready = readyTasks(tasks);
    if (idle.length && ready.length) {
      lines.push(`📡 ${idle.map(member => member.name).join('、')} 空闲，${ready.map(task => task.id).join('、')} 待认领——send_message 派活`);
    }

    // c) planning without delegating: a todo list that should be a task board.
    // Only worth saying where team_task_create actually exists — the host gates every
    // team_task_* tool on agentTeams.isEnabled, so with Team mode off this would be
    // advice pointing at a tool the model does not have (lib/lead/board.mjs).
    const openTodos = tasks.filter(task => isTodoRow(task) && statusOf(task) !== 'completed');
    const realTasks = tasks.filter(task => !isTodoRow(task));
    if (teamSession(agent) && openTodos.length >= 3 && !realTasks.length && !(state.roster ?? []).length) {
      lines.push(`📡 有 ${openTodos.length} 项待办却没有任务板——拆成 team_task_create 指派出去`);
    }

    if (lines.length || (state.alerts ?? []).some(ownedByRadar)) {
      ledger.mutate(session, current => {
        const foreign = (current.alerts ?? []).filter(line => !ownedByRadar(line));
        // Each side may hold at most MAX_ALERTS-1 slots, so neither a full
        // guard-alert list nor a burst of own signals can silence the other;
        // foreign lines keep the front in order. (Same rule as watchdog.mjs.)
        const merged = [...foreign.slice(0, MAX_ALERTS - 1), ...lines.slice(0, MAX_ALERTS - 1)].slice(0, MAX_ALERTS);
        const same = merged.length === (current.alerts ?? []).length
          && merged.every((line, index) => line === current.alerts[index]);
        if (!same) current.alerts = merged;
      });
    }
  };

  const dispose = ctx.effect(() => ctx.on('agent/pre-step', async (payload, next) => {
    const proceed = () => (typeof next === 'function' ? next() : undefined);
    try {
      const agent = payload?.agent;
      if (agent && isDeepPtcSession(ctx, agent.session) && isLead(agent)) scan(agent);
    } catch (error) {
      ctx.logger?.warn?.('Deep PTC: lead radar skipped (%s)', error?.message ?? error);
    }
    return proceed();
  }));
  return { dispose, scan };
}
