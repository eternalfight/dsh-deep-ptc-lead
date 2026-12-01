// Night shift: an unattended run a Lead starts from the conversation, and stops on its own.
//
// Why it exists: deep sleep mode (lib/deep-sleep.mjs) needs a human to answer a question batch
// and then click "start" on a confirmation card, so nobody can leave it running overnight. The
// night shift has no cards and no schedule: the user says "开跑夜班" in the conversation, the lead
// calls deep_night action=start with a checklist, and the host's own goal-round driver keeps
// starting turns until a budget runs out.
//
// The gate that makes "only when the conversation asks" real: start is refused unless the user
// spoke in THIS turn. Session events carry that fact (`user/message` with source.kind==='user'),
// so a goal round - which starts from source.kind==='goal' - can never extend its own shift.
//
// Stopping is never the model's judgement alone. Four hard budgets are checked on every pre-step:
// wall clock, goal rounds, consecutive rounds with no production, and the same error repeated.
// Hitting one pauses the goal, writes a closing report and notifies the user.
import { isDeepPtcSession } from '../session-preset.mjs';
import { isSubagentSession } from '../subagent-interaction.mjs';
import { coded, deliver, NO_SESSION, WRONG_MODE } from '../model-view.mjs';
import { sessionRecords } from '../cards-context.mjs';
import { makeIsLead } from './team.mjs';

export const NIGHT_KEY = 'deepPtcNight';
export const NIGHT_EVENT = 'plugin:dsh-deep-ptc-lead/night';
export const NIGHT_TOOL = 'deep_night';
export const NIGHT_COMMAND = 'deep-ptc-night';
export const NIGHT_MARK = '【NIGHT SHIFT】';
export const STATE_VERSION = 1;

export const MAX_CHECKLIST = 40;
export const MAX_DECISIONS = 40;
export const MAX_ERRORS = 12;
export const MAX_TEXT = 400;
export const MAX_RATIONALE = 300;
export const MAX_HOURS = 24;
export const MAX_ROUNDS_CAP = 200;

/** Budget defaults, mirrored by the settings schema (lib/index.mjs) and the mount Config. */
export const NIGHT_DEFAULTS = { enabled: true, maxHours: 8, maxRounds: 60, idleRounds: 3, repeatErrors: 3 };

const isPlainObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const text = (value, cap = MAX_TEXT) => typeof value === 'string' ? value.slice(0, cap) : '';
const count = (value, fallback = 0) => Number.isFinite(value) && value >= 0 ? Math.floor(value) : fallback;
const clamp = (value, low, high, fallback) => {
  const wanted = Number.isFinite(value) ? Math.floor(value) : fallback;
  return Math.min(high, Math.max(low, wanted));
};

/** Production tools whose arrival proves a round produced something. Mirrors GUARD-SPEC §1. */
const PRODUCTION = new Set([
  'write', 'edit', 'ops_write_file', 'ops_edit_file', 'ops_replace',
  'ops_copy', 'ops_move', 'ops_remove', 'ops_bash', 'bash', 'pwsh', 'zsh',
]);

export function blankNight() {
  return {
    v: STATE_VERSION,
    phase: 'off',
    checklist: [],
    decisions: [],
    errors: [],
    startedAt: 0,
    endsAt: 0,
    maxHours: NIGHT_DEFAULTS.maxHours,
    maxRounds: NIGHT_DEFAULTS.maxRounds,
    idleRounds: NIGHT_DEFAULTS.idleRounds,
    repeatErrors: NIGHT_DEFAULTS.repeatErrors,
    goalId: '',
    goalRounds: 0,
    lastRoundStartAt: 0,
    produced: false,
    zeroStreak: 0,
    progressAt: 0,
    turnStartedAt: 0,
    lastUserAt: 0,
    stopReason: '',
    report: '',
    reportAt: 0,
    runs: 0,
  };
}

export function parseNightState(value) {
  if (!isPlainObject(value)) throw new Error('night state must be an object');
  if (value.v !== STATE_VERSION) throw new Error(`night state must be version ${STATE_VERSION}`);
  const base = blankNight();
  base.phase = ['off', 'running', 'wrapped'].includes(value.phase) ? value.phase : 'off';
  if (Array.isArray(value.checklist)) {
    base.checklist = value.checklist.filter(isPlainObject).slice(0, MAX_CHECKLIST).map((row, index) => ({
      id: text(row.id, 64) || `c${index + 1}`,
      text: text(row.text),
      done: row.done === true,
    }));
  }
  if (Array.isArray(value.decisions)) {
    base.decisions = value.decisions.filter(isPlainObject).slice(-MAX_DECISIONS)
      .map(row => ({ at: count(row.at), text: text(row.text, MAX_RATIONALE) }));
  }
  if (Array.isArray(value.errors)) {
    base.errors = value.errors.filter(isPlainObject).slice(-MAX_ERRORS)
      .map(row => ({ sig: text(row.sig, 120), count: count(row.count), at: count(row.at) }));
  }
  base.startedAt = count(value.startedAt);
  base.endsAt = count(value.endsAt);
  base.maxHours = clamp(value.maxHours, 1, MAX_HOURS, NIGHT_DEFAULTS.maxHours);
  base.maxRounds = clamp(value.maxRounds, 1, MAX_ROUNDS_CAP, NIGHT_DEFAULTS.maxRounds);
  base.idleRounds = clamp(value.idleRounds, 1, 10, NIGHT_DEFAULTS.idleRounds);
  base.repeatErrors = clamp(value.repeatErrors, 1, 10, NIGHT_DEFAULTS.repeatErrors);
  base.goalId = text(value.goalId, 80);
  base.goalRounds = count(value.goalRounds);
  base.lastRoundStartAt = count(value.lastRoundStartAt);
  base.produced = value.produced === true;
  base.zeroStreak = count(value.zeroStreak);
  base.progressAt = count(value.progressAt);
  base.turnStartedAt = count(value.turnStartedAt);
  base.lastUserAt = count(value.lastUserAt);
  base.stopReason = text(value.stopReason, 40);
  base.report = text(value.report, 4000);
  base.reportAt = count(value.reportAt);
  base.runs = count(value.runs);
  return base;
}

/** One record type, whole-state: a replay of the log reproduces the shift exactly. */
export const records = { state: state => ({ ...state }) };

export const isRunning = state => state?.phase === 'running';

/** The user spoke in this turn, so a shift may start now. */
export function userJustSpoke(state) {
  if (!state) return false;
  return state.lastUserAt > 0 && state.lastUserAt >= state.turnStartedAt;
}

/**
 * Budget check. Returns null while the shift may continue, else {stop, reason}. Pure, so the
 * pre-step hook and the tool's own answer can never disagree.
 */
export function evaluateBudget(state, now = Date.now()) {
  if (!isRunning(state)) return null;
  if (state.endsAt > 0 && now >= state.endsAt) return { stop: 'hours', reason: `到了 ${state.maxHours} 小时的墙钟预算` };
  if (state.goalRounds >= state.maxRounds) return { stop: 'rounds', reason: `到了 ${state.maxRounds} 轮的轮数预算` };
  if (state.zeroStreak >= state.idleRounds) return { stop: 'idle', reason: `连续 ${state.idleRounds} 轮没有任何产出` };
  const hot = state.errors.find(row => row.count >= state.repeatErrors);
  if (hot) return { stop: 'errors', reason: `同一个报错重复了 ${hot.count} 次（${hot.sig}）` };
  return null;
}

export function remainingMinutes(state, now = Date.now()) {
  if (!isRunning(state) || state.endsAt === 0) return 0;
  return Math.max(0, Math.round((state.endsAt - now) / 60000));
}

/** The closing report: what ran, what landed, what did not, and why it stopped. */
export function buildReport(state, { now = Date.now(), reason = '' } = {}) {
  const done = state.checklist.filter(row => row.done).length;
  const open = state.checklist.filter(row => !row.done);
  const minutes = state.startedAt > 0 ? Math.max(0, Math.round(((state.reportAt || now) - state.startedAt) / 60000)) : 0;
  const lines = [
    '夜班收工报告',
    `跑了 ${minutes} 分钟、${state.goalRounds} 轮${reason === '' ? '' : `，因为${reason}收工`}`,
    `清单完成 ${done}/${state.checklist.length}`,
  ];
  if (open.length > 0) {
    lines.push('', '没做完：');
    for (const row of open.slice(0, 12)) lines.push(`- ${row.text}`);
    if (open.length > 12) lines.push(`- 还有 ${open.length - 12} 项`);
  }
  const decided = state.decisions.slice(-8);
  if (decided.length > 0) {
    lines.push('', '夜里替你定的主意：');
    for (const row of decided) lines.push(`- ${row.text}`);
    if (state.decisions.length > decided.length) lines.push(`- 另有 ${state.decisions.length - decided.length} 条写在会话里`);
  }
  const bad = state.errors.filter(row => row.count > 0).slice(-5);
  if (bad.length > 0) {
    lines.push('', '还没解决的报错：');
    for (const row of bad) lines.push(`- ${row.sig}（${row.count} 次）`);
  }
  return lines.join('\n');
}

/** The unattended contract, shown while a shift runs so the model never waits for a human. */
export function nightContext(state) {
  if (!isRunning(state)) return '';
  const open = state.checklist.filter(row => !row.done).length;
  return [
    '## 夜班模式（无人值守，用户不在）',
    '- 不要提问、不要等确认、不要调用 ask_user_question 或 deep_sleep：没人会回答。',
    '- 每个没定的细节自己定，用 deep_night action=note 记下决定与理由，收工报告会列给用户。',
    '- 每一轮都要留下可验证的产出：提交、测试通过、文件改动，或一条明确否决该方向的理由。',
    '- 清单项做完就用 deep_night action=check done=cN 打勾；收工报告按这个算完成度，没打勾就算没做完。',
    '- 派活优先：能并行的活分给队友，自己只做整合、验收与判断（lead 身份不变）。',
    '- 新的一轮先接清单上第一项没做完的事，不要重新规划，也不要重读已经读过的文件。',
    `- 清单还剩 ${open} 项；到点、到轮、连续 ${state.idleRounds} 轮无产出、或同一个错重复 ${state.repeatErrors} 次，守夜会替你收工。`,
  ].join('\n');
}

export function foldNight(state, event, now = Date.now()) {
  if (!event || typeof event.type !== 'string') return state;
  const data = isPlainObject(event.data) ? event.data : {};
  // Our own record is a whole state: a restore or a refold replays it verbatim.
  if (event.type === NIGHT_EVENT) {
    try { return parseNightState(data); } catch { return state; }
  }
  const base = state ?? blankNight();
  if (base.phase === 'off' && base.startedAt === 0 && event.type !== 'user/message' && event.type !== 'turn/start') return base;
  const ts = Number.isFinite(event.at) ? event.at : now;
  const next = JSON.parse(JSON.stringify(base));
  switch (event.type) {
    case 'user/message': {
      // A goal round is the host talking, not the user: it never opens a shift.
      const source = isPlainObject(data.source) ? data.source : {};
      if (source.kind !== 'user') return state;
      next.lastUserAt = ts;
      return next;
    }
    case 'turn/start': {
      next.turnStartedAt = ts;
      if (!isRunning(next)) return next;
      // The round that just ended counted only if some production call landed in it: `produced`
      // is set by the call itself and consumed here, so a round of pure reading still counts as
      // idle while a round with one write never does.
      if (next.lastRoundStartAt > 0) next.zeroStreak = next.produced ? 0 : next.zeroStreak + 1;
      next.produced = false;
      next.lastRoundStartAt = ts;
      next.goalRounds += 1;
      return next;
    }
    case 'tool/call':
    case 'tool/ptc-dispatch-start': {
      if (!isRunning(next)) return state;
      if (!PRODUCTION.has(String(data.name ?? ''))) return state;
      next.progressAt = ts;
      next.produced = true;
      next.zeroStreak = 0;
      return next;
    }
    case 'tool/result': {
      if (!isRunning(next)) return state;
      const failed = data.isError === true || data.ok === false;
      if (!failed) return state;
      const sig = text(data.error?.message ?? data.message ?? data.name ?? 'tool failed', 120);
      const row = next.errors.find(entry => entry.sig === sig);
      if (row) { row.count += 1; row.at = ts; } else next.errors.push({ sig, count: 1, at: ts });
      if (next.errors.length > MAX_ERRORS) next.errors.shift();
      return next;
    }
    default: return state;
  }
}

const service = (ctx, name) => typeof ctx.get === 'function' ? ctx.get(name) : undefined;
const refOf = view => ({ id: view.id, revision: view.revision });

function goalService(ctx) {
  const goals = service(ctx, 'goals');
  if (goals === undefined || typeof goals.get !== 'function') {
    throw new Error('This DSH has no goal service, so a night shift cannot continue across turns. Update DSH, or work inside this turn only.');
  }
  return goals;
}

/** Arm (or re-arm) the session goal the host's goal-round driver keeps feeding. */
export function armGoal(ctx, agent, { objective, maxRounds }) {
  const goals = goalService(ctx);
  const cap = Math.min(Math.max(1, Math.floor(maxRounds) || 1), MAX_ROUNDS_CAP);
  const current = goals.get(agent);
  let view;
  if (current === undefined || current.phase === 'complete' || current.phase === 'blocked') {
    view = goals.create(agent, { objective, maxGoalRounds: cap });
  } else {
    view = goals.edit(agent, refOf(current), { objective, ...(current.maxGoalRounds < cap ? { maxGoalRounds: cap } : {}) });
  }
  if (view.phase !== 'active' || view.activation !== 'armed') view = goals.resume(agent, refOf(view));
  return view;
}

function pauseGoal(ctx, agent) {
  const goals = service(ctx, 'goals');
  if (goals === undefined || agent === undefined) return;
  try {
    const current = goals.get(agent);
    if (current?.phase === 'active' && current.activation === 'armed') goals.pause(agent, refOf(current));
  } catch { /* a pause that fails must not keep the shift alive on its own */ }
}

/** The runtime the tool reads and writes; set once the layer is installed. */
export const nightRuntime = { read: () => blankNight(), append: undefined };

function definition(ctx, { config, isLead }) {
  return {
    name: NIGHT_TOOL,
    resident: true,
    description: 'Night shift: an unattended run that keeps working across turns until a budget stops it. '
      + 'action=start begins one and only works right after the user asked for it; status reports it; '
      + 'stop ends it early; note records one decision the user would otherwise have made.',
    parameters: { type: 'object', additionalProperties: false, required: ['action'], properties: {
      action: { type: 'string', enum: ['start', 'status', 'check', 'stop', 'note'],
        description: 'start begins the shift; status reports it; check ticks one checklist item off; stop ends it; note records one decision made without the user.' },
      objective: { type: 'string', description: 'start: the concrete completion objective for the whole shift.' },
      checklist: { type: 'array', description: 'start: the ordered items to finish tonight; each needs a checkable done condition.', items: {
        type: 'object', additionalProperties: false, required: ['text'], properties: {
          text: { type: 'string', description: 'One item with its checkable done condition, e.g. "把 guard 的三条拒绝路径补成测试并 node --test 全绿".' },
        } } },
      hours: { type: 'number', description: 'start: wall-clock budget in hours (default from the settings).' },
      rounds: { type: 'number', description: 'start: cap on goal rounds (default from the settings).' },
      note: { type: 'string', description: 'note: the decision and why, in one line.' },
      done: { type: 'string', description: 'check: the id of the checklist item that is finished (c1, c2, ...).' },
    } },
    output: { schema: {}, render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }] },
    async execute(args, exec) {
      const agent = exec.agent;
      const session = agent?.session;
      if (!session) throw new Error('No active conversation');
      if (isSubagentSession(session) || !isLead(agent)) throw new Error('夜班只由主控（lead）会话开启。 / Only the lead session can run a night shift.');
      const state = nightRuntime.read(session);
      if (args.action === 'status') {
        return {
          phase: state.phase, remainingMinutes: remainingMinutes(state), rounds: state.goalRounds, maxRounds: state.maxRounds,
          zeroStreak: state.zeroStreak, done: state.checklist.filter(row => row.done).length,
          total: state.checklist.length, stopReason: state.stopReason || null, report: state.report || null,
        };
      }
      if (args.action === 'check') {
        if (!isRunning(state)) throw new Error('夜班没有在跑。');
        const id = text(args.done, 16);
        const row = state.checklist.find(item => item.id === id);
        if (row === undefined) throw new Error(`清单里没有 ${id}。已有：${state.checklist.map(item => item.id).join('、')}`);
        if (row.done) return { done: state.checklist.filter(item => item.done).length, total: state.checklist.length };
        if (nightRuntime.append === undefined) throw new Error('夜班状态写不进去，先看会话日志。');
        const next = { ...state, checklist: state.checklist.map(item => item.id === id ? { ...item, done: true } : item) };
        await nightRuntime.append(session, NIGHT_EVENT, records.state(next));
        return { done: next.checklist.filter(item => item.done).length, total: next.checklist.length, item: row.text };
      }
      if (args.action === 'note') {
        if (!isRunning(state)) throw new Error('夜班没有在跑，不需要记决定。');
        if (nightRuntime.append === undefined) throw new Error('夜班状态写不进去，先看会话日志。');
        const line = text(args.note, MAX_RATIONALE);
        if (line === '') throw new Error('note 需要有内容。');
        const next = { ...state, decisions: [...state.decisions, { at: Date.now(), text: line }].slice(-MAX_DECISIONS) };
        await nightRuntime.append(session, NIGHT_EVENT, records.state(next));
        return { decisions: next.decisions.length };
      }
      if (args.action === 'stop') {
        if (!isRunning(state)) return { phase: state.phase };
        const closed = await closeShift(ctx, agent, state, '用户叫停', 'user');
        return { phase: 'wrapped', report: closed.report };
      }
      // start
      if (config.night?.enabled === false) throw new Error('夜班模式已在设置里关掉。 / The night shift is turned off in the settings.');
      if (isRunning(state)) throw new Error('夜班已经在跑了；要换目标先 stop。');
      if (!userJustSpoke(state)) {
        throw new Error('夜班只能由用户这句话触发：这一轮是自动续跑（没人说话），不能自己开工。等用户说开跑。 / A night shift starts only in a turn where the user spoke.');
      }
      const objective = text(args.objective, MAX_TEXT);
      if (objective === '') throw new Error('start 需要 objective：这一夜要完成的到底是什么。');
      const items = Array.isArray(args.checklist) ? args.checklist.filter(isPlainObject) : [];
      if (items.length === 0) throw new Error('start 需要 checklist：没有可验收的清单就不许开工。');
      const now = Date.now();
      const maxHours = clamp(args.hours, 1, MAX_HOURS, config.night?.maxHours ?? NIGHT_DEFAULTS.maxHours);
      const maxRounds = clamp(args.rounds, 1, MAX_ROUNDS_CAP, config.night?.maxRounds ?? NIGHT_DEFAULTS.maxRounds);
      const next = {
        ...blankNight(),
        phase: 'running',
        checklist: items.slice(0, MAX_CHECKLIST).map((row, index) => ({ id: `c${index + 1}`, text: text(row.text), done: false })),
        startedAt: now,
        endsAt: now + Math.round(maxHours * 3600000),
        maxHours,
        maxRounds,
        idleRounds: config.night?.idleRounds ?? NIGHT_DEFAULTS.idleRounds,
        repeatErrors: config.night?.repeatErrors ?? NIGHT_DEFAULTS.repeatErrors,
        progressAt: now,
        turnStartedAt: state.turnStartedAt,
        lastUserAt: state.lastUserAt,
        runs: state.runs + 1,
      };
      let view;
      try {
        view = armGoal(ctx, agent, { objective, maxRounds });
      } catch (error) {
        throw new Error(`夜班起不来：${error.message}`);
      }
      next.goalId = view?.id ?? '';
      if (nightRuntime.append === undefined) throw new Error('夜班状态写不进去，先看会话日志。');
      await nightRuntime.append(session, NIGHT_EVENT, records.state(next));
      return {
        phase: 'running', endsAt: next.endsAt, maxRounds, checklist: next.checklist.length,
        goal: view === undefined ? null : { id: view.id, phase: view.phase, maxGoalRounds: view.maxGoalRounds },
      };
    },
  };
}

async function closeShift(ctx, agent, state, reason, stopReason) {
  const now = Date.now();
  const report = buildReport({ ...state, reportAt: now }, { now, reason });
  pauseGoal(ctx, agent);
  const next = { ...state, phase: 'wrapped', stopReason, report, reportAt: now };
  try { await nightRuntime.append?.(agent?.session, NIGHT_EVENT, records.state(next)); } catch { /* the notice still lands */ }
  try { await deliver(agent, { text: `${NIGHT_MARK} ${report}`, summary: '夜班收工报告' }, 'deep-ptc-night'); } catch { /* a failed notice must not undo the closing write */ }
  return next;
}

/** Install the night layer from the lead mount. Best effort: a broken shift never costs the preset. */
export async function installLeadNight(ctx, ledger, config = {}) {
  void ledger;
  let isLead = () => false;
  try { isLead = makeIsLead(ctx); } catch { /* the layer stays inert */ }
  // The mount calls this without awaiting (it sits in the optional-layer loop), so an async
  // rejection here would surface as an unhandled rejection instead of a warning. Swallow it.
  try {
    await install(ctx, sessionRecords, { config, isLead });
  } catch (error) {
    ctx.logger?.warn?.('Deep PTC: night shift layer failed to mount (%s)', error?.message ?? error);
  }
}

export async function install(ctx, records_ = sessionRecords, { config = {}, isLead = () => false } = {}) {
  const appendPluginRecord = await records_().catch(error => {
    ctx.logger?.warn?.('Deep PTC: night shift persistence is off (%s)', error?.message ?? error);
    return undefined;
  });
  const schema = { parse: parseNightState };
  const projection = await ctx.sessionProjections.register({
    key: NIGHT_KEY, stateVersion: STATE_VERSION, stateSchema: schema,
    init: () => blankNight(), apply: foldNight,
    wire: { viewSchema: schema, view: state => state, summary: false },
  });
  if (typeof ctx.effect === 'function') ctx.effect(() => () => projection.dispose());

  const read = session => projection.stateOf?.(session) ?? blankNight();
  const append = (session, event, record) => appendPluginRecord?.(session, event, record);
  nightRuntime.read = read;
  nightRuntime.append = append;
  if (typeof ctx.effect === 'function') {
    ctx.effect(() => () => {
      if (nightRuntime.read === read) { nightRuntime.read = () => blankNight(); nightRuntime.append = undefined; }
    });
  }

  if (typeof ctx.tools?.register === 'function') {
    ctx.effect(() => ctx.tools.register(definition(ctx, { config, isLead })), 'Deep PTC: night shift tool');
  }

  // The unattended contract, so the model never asks for a human mid-shift.
  const systemPrompt = service(ctx, 'systemPrompt');
  systemPrompt?.context?.({
    name: 'deep-ptc:night', order: 125, interpolate: false,
    text: ({ agent }) => {
      if (!agent || isSubagentSession(agent.session) || !isDeepPtcSession(ctx, agent.session)) return '';
      try { return nightContext(read(agent.session)); } catch { return ''; }
    },
  });

  const commands = service(ctx, 'commands');
  commands?.register?.({
    name: NIGHT_COMMAND, recordInput: false,
    description: '夜班的开工与收工 / Start, stop or read the night shift',
    handler: request => runCommand(ctx, request, read, config, isLead),
  });

  // Budget enforcement cannot hang off one tool: a model that forgot it was on night shift keeps
  // calling everything else. The check therefore sits in front of every step.
  if (typeof ctx.on === 'function') {
    ctx.on('agent/pre-step', async (payload, next) => {
      const decision = await next();
      try {
        const agent = payload?.agent;
        const session = agent?.session;
        if (!session || !isLead(agent) || !isDeepPtcSession(ctx, session)) return decision;
        const state = read(session);
        if (!isRunning(state)) return decision;
        const hit = evaluateBudget(state, Date.now());
        if (hit === null) return decision;
        const closed = await closeShift(ctx, agent, state, hit.reason, hit.stop);
        if (decision?.kind !== 'enter' || !Array.isArray(decision.messages)) return decision;
        return {
          ...decision,
          messages: [{
            role: 'user',
            content: [{ type: 'text', text: `${NIGHT_MARK} 守夜替你收工了：${hit.reason}。\n${closed.report}\n不要重新开工：先把这份报告讲给用户，等他决定下一班。` }],
          }, ...decision.messages],
        };
      } catch { return decision; }
    }, { prepend: true });
  }
}

async function runCommand(ctx, request, read, config, isLead) {
  void config;
  const agent = request?.agent;
  const session = agent?.session;
  if (!session) return { kind: 'error', text: NO_SESSION };
  if (!isDeepPtcSession(ctx, session)) return { kind: 'error', text: WRONG_MODE };
  if (!isLead(agent)) return { kind: 'error', text: '夜班只在主控会话里。/ Only in a lead session.' };
  const raw = String(request?.rawInput ?? '').trim();
  const state = read(session);
  if (raw === '' || raw === 'status') {
    return {
      kind: 'success',
      text: coded(`night:${state.phase}`, state.phase === 'running'
        ? `夜班进行中：还剩 ${remainingMinutes(state)} 分钟、第 ${state.goalRounds}/${state.maxRounds} 轮、清单 ${state.checklist.filter(row => row.done).length}/${state.checklist.length}。`
        : `夜班未开（${state.phase}）${state.stopReason === '' ? '' : `，上次因为${state.stopReason}收工`}。说「开跑夜班」并给出清单即可开工。`),
    };
  }
  if (raw === 'stop' || raw === 'off') {
    if (!isRunning(state)) return { kind: 'success', text: '夜班没在跑。' };
    const closed = await closeShift(ctx, agent, state, '用户叫停', 'user');
    return { kind: 'success', text: coded('night:off', closed.report) };
  }
  return { kind: 'error', text: '用 status 或 stop。开工要在对话里说「开跑夜班」并给出清单，由模型调用 deep_night。/ Use status or stop; starting goes through the model after you ask for it.' };
}
