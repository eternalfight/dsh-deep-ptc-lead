// Lead ledger: folds a Lead session's event stream into deepPtcLeadState v1.
// Interface truth: docs/LEAD-CONTRACT.md §1. The guard (task-4) consumes of(agent);
// the anchor (lib/lead/anchor.mjs) renders the view every pre-step.
// Tool classification mirrors docs/GUARD-SPEC.md §1: keep PRODUCTION_TOOLS and
// COORDINATION_TOOLS in sync when that document is revised (contract §1.2 note).
// This module has no static imports beyond the preset probe: host.mjs is loaded
// lazily inside sessionRecords() so pure fold tests run without any installed
// Harness module. isDeepPtcSession is a two-line pure helper with no host import.

import { isDeepPtcSession } from '../session-preset.mjs';

export const LEAD_KEY = 'deepPtcLeadState';
// Plugin records are typed `plugin:` + lowercase slash-separated segments
// (PLUGIN_RECORD_TYPE in @deepseek-ai/dsh-session); appendPluginRecord throws on
// anything else, so a bare 'deep-ptc-lead' silently killed every write-back.
export const LEAD_EVENT = 'plugin:dsh-deep-ptc-lead/lead';

export const MAX_FILES = 20;
export const MAX_SEEN = 64;
export const MAX_ALERTS = 4;
export const MAX_ROSTER = 16;
// The job rows are the one unbounded list the ledger ever held: every teammate
// session shares the parent's scope, so a long team run filed hundreds of rows
// from child namespaces and every one of them rode along in each snapshot
// (observed: 667 rows / 148 KB in one session, 16787 snapshots in its log).
export const MAX_JOBS = 24;
// Rows written before this rule carry no owner and no marker, so a `running`
// row among them cannot be told apart from a teammate's job that the Lead can
// never settle (JOB_FOREIGN_SESSION). They retire, like the streak rule did.
export const JOB_RULE = 2;

// GUARD-SPEC §1 PRODUCTION: direct file/shell/code mutations count against the streak.
export const PRODUCTION_TOOLS = new Set([
  'write', 'edit', 'ops_write_file', 'ops_edit_file', 'ops_replace',
  'ops_copy', 'ops_move', 'ops_remove', 'ops_bash', 'bash', 'pwsh', 'zsh', 'run_code',
]);

// GUARD-SPEC §1 COORDINATION: delegation and read-only observation reset the streak.
// update_goal 故意不在表内（契约 §1.2 行 48）：它只更新 objective.status，不得清 count
// （假完成守卫 task-4 要读这条 streak）；create_goal / get_goal 仍是 coordination。
export const COORDINATION_TOOLS = new Set([
  'list_agents', 'spawn_teammate', 'send_message', 'wait_agent', 'interrupt_agent',
  'team_task_create', 'team_task_get', 'team_task_list', 'team_task_update',
  'create_goal', 'get_goal', 'todo_write', 'plan',
  'ask_user_question', 'subagent', 'subagent_fork', 'workflow',
  'ops_read_files', 'ops_inspect_local_file', 'ops_glob', 'ops_grep', 'ops_stat', 'ops_result',
  'web_search', 'web_fetch', 'research', 'cache_search', 'advanced_search', 'multi_search',
  'platform_search', 'video_search', 'weather', 'acp_status', 'search_context',
]);
export const COORDINATION_PREFIXES = ['team_task_', 'schedule_', 'cordis_inspect_'];

// PTC mode's transport. `run_code` is how a Deep PTC session calls every real tool;
// it is the only name `tool/call` ever carries there. It is never production on its
// own (the tools it dispatches are judged individually through
// `tool/ptc-dispatch-start`) and never coordination either, so it must classify as
// neutral - otherwise one step of ordinary work looked like one more solo write,
// and the streak guard denied the transport itself, which is the session's whole
// tool surface.
export const TRANSPORT_TOOLS = new Set(['run_code']);

// Which counting rule produced the persisted streak. A cell folded by the older
// rule counted the `run_code` transport once per step, so its count is not
// comparable with a fresh one (observed: 486 after a long session). Carrying the
// marker lets parseLeadState retire such a count instead of restoring a number
// the next production call would immediately be denied for.
export const STREAK_RULE = 2;

const SHELL_TOOLS = new Set(['ops_bash', 'bash', 'pwsh', 'zsh']);
const VERIFICATION_SEGMENT = /^\s*(?:git\s+(?:status|log|diff|show\s+--stat)(?:\s[^;&|`]*)?|npm\s+(?:test|run\s+(?:check|lint))(?:\s[^;&|`]*)?|node\s+--test(?:\s[^;&|`]*)?|node\s+scripts\/check\.mjs(?:\s[^;&|`]*)?)\s*$/u;

export function classifyTool(name) {
  const tool = String(name ?? '');
  if (TRANSPORT_TOOLS.has(tool)) return 'neutral';
  if (PRODUCTION_TOOLS.has(tool)) return 'production';
  if (COORDINATION_TOOLS.has(tool)) return 'coordination';
  for (const prefix of COORDINATION_PREFIXES) if (tool.startsWith(prefix)) return 'coordination';
  return 'neutral';
}

// Conservative prefix table shared with the guard (contract §1.2): a shell/run_code
// call counts but never resets and is never denied when every &&- or ;-joined
// segment is a pure status/test command. Anything fancier stays PRODUCTION.
export function isVerificationCommand(name, args = {}) {
  const tool = String(name ?? '');
  if (!SHELL_TOOLS.has(tool) && tool !== 'run_code') return false;
  const command = typeof args.command === 'string' ? args.command
    : typeof args.code === 'string' ? args.code
      : typeof args.input === 'string' ? args.input : '';
  if (!command.trim()) return false;
  const segments = command.split(/&&|;/u);
  return segments.length > 0 && segments.every(segment => VERIFICATION_SEGMENT.test(segment));
}

export function blankLeadState(header = {}) {
  return {
    v: 1,
    leadSession: header?.agentPreset === 'deep-ptc',
    teamEnabled: true,
    // The host hands init() the session header, which carries the id even though
    // the projection cache only persists a reduced identity. Job rows are filed
    // by owner, so this is what tells the Lead's own background commands apart
    // from a teammate's (which it can list but never settle: JOB_FOREIGN_SESSION).
    leadSessionId: typeof header?.id === 'string' && header.id ? header.id : null,
    turn: 0,
    objective: { text: '', status: 'none' },
    roster: [],
    board: [],
    jobs: [],
    jobRule: JOB_RULE,
    directWork: { count: 0, overrides: 0, turn: 0, files: [], rule: STREAK_RULE },
    nudges: {},
    alerts: [],
    seen: [],
  };
}

const isPlainObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);const stringArray = value => Array.isArray(value) ? value.map(item => String(item)) : [];
const cloneState = value => JSON.parse(JSON.stringify(value));
// Every state object in this module is built from blankLeadState(), so the key
// order is stable and a plain serialisation is a cheap, exact "did anything
// change?" test. It is what stops an unchanged write-back record from feeding
// itself back into the log.
const sameState = (a, b) => {
  if (a === b) return true;
  try { return JSON.stringify(a) === JSON.stringify(b); } catch { return false; }
};

// state.nudges is free-form per contract §1.1, and the watchdog only ever deletes
// a stall/settled marker once the job recovers. A teammate's shell job never
// recovers from the Lead's side (JOB_FOREIGN_SESSION), so its marker lived
// forever: one real session carried 691 stall keys worth 35 KB, rewritten on
// every fold. Keep the newest markers and drop the rest; a dropped marker only
// costs one repeated reminder.
export const MAX_NUDGES = 32;

function pruneNudges(nudges) {
  if (!isPlainObject(nudges)) return nudges;
  for (const key of ['stalls', 'settled']) {
    const map = nudges[key];
    if (!isPlainObject(map)) continue;
    const ids = Object.keys(map);
    if (ids.length <= MAX_NUDGES) continue;
    const kept = ids
      .map(id => {
        const row = map[id] ?? {};
        const at = Number(row.warnedAt ?? row.alertedAt ?? row.at ?? 0);
        return { id, at: Number.isFinite(at) ? at : 0 };
      })
      .sort((a, b) => b.at - a.at)
      .slice(0, MAX_NUDGES);
    const next = {};
    for (const entry of kept) next[entry.id] = map[entry.id];
    nudges[key] = next;
  }
  return nudges;
}

export function parseLeadState(value) {
  if (!isPlainObject(value)) throw new Error('lead state must be an object');
  const base = blankLeadState(value.leadSession ? { agentPreset: 'deep-ptc' } : {});
  if (value.v !== 1) throw new Error('lead state must be version 1');
  base.turn = Number.isFinite(value.turn) ? value.turn : 0;
  if (isPlainObject(value.objective)) {
    base.objective = {
      text: typeof value.objective.text === 'string' ? value.objective.text : '',
      status: ['none', 'active', 'paused', 'blocked', 'complete'].includes(value.objective.status)
        ? value.objective.status : 'none',
    };
  }
  if (Array.isArray(value.roster)) base.roster = value.roster.filter(isPlainObject).slice(0, MAX_ROSTER)
    .map(row => ({ name: String(row.name ?? ''), status: String(row.status ?? 'unknown'), lastSeenAt: Number.isFinite(row.lastSeenAt) ? row.lastSeenAt : 0 }));
  if (Array.isArray(value.board)) base.board = value.board.filter(isPlainObject).map(row => ({
    id: String(row.id ?? ''), subject: String(row.subject ?? ''), status: String(row.status ?? 'pending'),
    owner: typeof row.owner === 'string' ? row.owner : null,
    writeScopes: stringArray(row.writeScopes), blockedBy: stringArray(row.blockedBy),
  }));
  if (Array.isArray(value.jobs)) base.jobs = value.jobs.filter(isPlainObject).map(row => ({
    id: String(row.id ?? ''), kind: String(row.kind ?? ''), purpose: String(row.purpose ?? ''),
    startedAt: Number.isFinite(row.startedAt) ? row.startedAt : 0,
    status: String(row.status ?? 'running'), lastActedAt: Number.isFinite(row.lastActedAt) ? row.lastActedAt : 0,
    owner: typeof row.owner === 'string' && row.owner ? row.owner : null,
  }));
  // Rows written before JOB_RULE carry no owner, so a running one among them
  // cannot be told apart from a teammate's job this session can never settle.
  // They retire the same way the pre-STREAK_RULE count did; settled rows are
  // kept because they can still explain a failure the Lead has to answer for.
  if (value.jobRule !== JOB_RULE) {
    base.jobs = base.jobs.filter(row => row.status !== 'running');
    base.jobs.length = Math.min(base.jobs.length, MAX_JOBS);
  } else if (Array.isArray(value.jobs)) {
    base.jobs = base.jobs.slice(-MAX_JOBS);
  }
  if (typeof value.leadSessionId === 'string' && value.leadSessionId) base.leadSessionId = value.leadSessionId;
  if (isPlainObject(value.directWork)) {
    base.directWork = {
      count: Number.isFinite(value.directWork.count) ? value.directWork.count : 0,
      overrides: Number.isFinite(value.directWork.overrides) ? value.directWork.overrides : 0,
      turn: Number.isFinite(value.directWork.turn) ? value.directWork.turn : 0,
      files: stringArray(value.directWork.files).slice(0, MAX_FILES),
      // A count written by an older rule retires to 0: it measured the run_code
      // transport, not work, so keeping it would deny the first real call of the
      // next turn for a streak nobody actually ran.
      rule: STREAK_RULE,
    };
    if (value.directWork.rule !== STREAK_RULE) base.directWork.count = 0;
    if (typeof value.directWork.lastTool === 'string') base.directWork.lastTool = value.directWork.lastTool;
  }
  if (isPlainObject(value.nudges)) base.nudges = pruneNudges(cloneState(value.nudges));
  if (typeof value.teamEnabled === 'boolean') base.teamEnabled = value.teamEnabled;
  if (Number.isFinite(value.lastTaskGetAt)) base.lastTaskGetAt = value.lastTaskGetAt;
  if (Array.isArray(value.alerts)) base.alerts = value.alerts.map(String).slice(0, MAX_ALERTS);
  if (Array.isArray(value.seen)) base.seen = stringArray(value.seen).slice(0, MAX_SEEN);
  return base;
}

function parseArguments(raw) {
  if (isPlainObject(raw)) return raw;
  if (typeof raw !== 'string' || !raw.trim()) return {};
  try {
    const parsed = JSON.parse(raw);
    return isPlainObject(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

// Tool results are parsed blindly by SHAPE (task snapshots), never by tool name:
// a result event carries no reliable tool name, and the board is advisory with the
// radar as its live dual track (docs/HOST-PROBE.md §4).
function parseResultValue(data) {
  const message = data?.message;
  let text = '';
  if (typeof message?.content === 'string') text = message.content;
  else if (Array.isArray(message?.content)) {
    text = message.content.filter(part => part?.type === 'text' && typeof part.text === 'string')
      .map(part => part.text).join('');
  } else if (typeof data?.result === 'string') text = data.result;
  const trimmed = text.trim();
  if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) return null;
  try {
    const parsed = JSON.parse(trimmed);
    return isPlainObject(parsed) || Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function normalizeTaskRow(raw) {
  if (!isPlainObject(raw) || raw.id === undefined) return null;
  return {
    id: String(raw.id), subject: String(raw.subject ?? ''),
    status: String(raw.status ?? 'pending'),
    owner: typeof raw.owner === 'string' && raw.owner ? raw.owner : (typeof raw.ownerName === 'string' && raw.ownerName ? raw.ownerName : null),
    writeScopes: stringArray(raw.writeScopes ?? raw.write_scopes),
    blockedBy: stringArray(raw.blockedBy ?? raw.blocked_by),
  };
}

function upsertBoardRow(state, row) {
  if (!row) return;
  const index = state.board.findIndex(existing => existing.id === row.id);
  if (index >= 0) state.board[index] = { ...state.board[index], ...row };
  else state.board.push(row);
}

function upsertRoster(state, name, ts, status) {
  const entry = String(name ?? '').trim();
  if (!entry) return;
  const existing = state.roster.find(member => member.name === entry);
  if (existing) {
    existing.lastSeenAt = ts;
    if (status) existing.status = status;
  } else {
    state.roster.push({ name: entry, status: status ?? 'unknown', lastSeenAt: ts });
    if (state.roster.length > MAX_ROSTER) state.roster.shift();
  }
}

function bookStreak(state, name, args, ts) {
  const kind = classifyTool(name);
  state.directWork.rule = STREAK_RULE;
  if (kind === 'production') {
    if (isVerificationCommand(name, args)) {
      state.directWork.count += 1; // verification: count only, never resets, no files
    } else {
      state.directWork.count += 1;
      state.directWork.lastTool = name;
      const candidate = ['file_path', 'path', 'target', 'to'].map(key => args[key])
        .find(value => typeof value === 'string' && value);
      if (candidate && !state.directWork.files.includes(candidate)) {
        state.directWork.files.push(candidate);
        if (state.directWork.files.length > MAX_FILES) state.directWork.files.shift();
      }
    }
    state.directWork.turn = state.turn;
  } else if (kind === 'coordination') {
    state.directWork.count = 0;
  }
  void ts;
}

const GOAL_ACTIONS = {
  pause: 'paused', resume: 'active', complete: 'complete', blocked: 'blocked', edit: null,
};

function foldToolCall(state, data, ts) {
  const name = String(data.name ?? '');
  const args = parseArguments(data.arguments);
  if (name === 'spawn_teammate') {
    upsertRoster(state, args.name ?? args.target, ts, 'active');
  } else if (name === 'subagent' || name === 'subagent_fork') {
    // The host removed spawn_teammate; teammates are ordinary subagents now, so
    // this is the call that actually grows the team. Without it the roster stayed
    // empty forever, the concurrency guard saw no busy members, and every denial
    // message read "(empty — delegation time)" to a lead who had just delegated.
    //
    // Status is left unknown on purpose: the ledger is a memory of names, while
    // the live subagent tree reports the authoritative AgentStatus. Marking a row
    // 'provisioning' here would outlive the subagent and permanently occupy a
    // concurrency slot once it left agents.list().
    upsertRoster(state, args.label ?? args.name ?? args.description, ts, null);
  } else if (name === 'send_message' || name === 'wait_agent' || name === 'interrupt_agent') {
    upsertRoster(state, args.target ?? args.name, ts, null);
  } else if (name === 'team_task_create') {
    const callId = typeof data.callId === 'string' ? data.callId : `${ts}`;
    upsertBoardRow(state, {
      id: `pending:${callId}`, subject: String(args.subject ?? ''), status: 'pending', owner: null,
      writeScopes: stringArray(args.write_scopes), blockedBy: stringArray(args.blocked_by),
    });
  } else if (name === 'team_task_update') {
    const row = state.board.find(task => task.id === String(args.task_id ?? ''));
    if (row) {
      if (args.action === 'claim') { row.status = 'in_progress'; if (args.owner) row.owner = String(args.owner); }
      else if (args.action === 'complete') row.status = 'completed';
      else if (args.action === 'reopen') row.status = 'pending';
      else if (args.action === 'edit') {
        if (typeof args.subject === 'string') row.subject = args.subject;
        if (args.write_scopes !== undefined) row.writeScopes = stringArray(args.write_scopes);
      } else if (args.action === 'set_dependencies') row.blockedBy = stringArray(args.blocked_by);
      else if (args.action === 'reassign') row.owner = args.owner ? String(args.owner) : null;
    }
  } else if (name === 'team_task_get') {
    state.lastTaskGetAt = ts;
  } else if (name === 'todo_write') {
    state.board = state.board.filter(task => !task.id.startsWith('todo:'));
    const todos = Array.isArray(args.todos) ? args.todos : [];
    todos.forEach((todo, index) => {
      const status = todo?.status === 'completed' ? 'completed'
        : todo?.status === 'in_progress' ? 'in_progress' : 'pending';
      state.board.push({
        id: `todo:${index}`, subject: String(todo?.content ?? ''), status, owner: null,
        writeScopes: [], blockedBy: [],
      });
    });
  } else if (name === 'create_goal') {
    if (typeof args.objective === 'string' && args.objective) state.objective = { text: args.objective, status: 'active' };
  } else if (name === 'update_goal') {
    const mapped = GOAL_ACTIONS[args.action];
    if (typeof args.objective === 'string' && args.objective) state.objective.text = args.objective;
    if (mapped) state.objective.status = mapped;
  }
  bookStreak(state, name, args, ts);
}

function foldToolResult(state, data) {
  const value = parseResultValue(data);
  if (!value) return;
  const snapshot = Array.isArray(value) ? value : Array.isArray(value.tasks) ? value.tasks
    : Array.isArray(value.items) ? value.items : null;
  if (snapshot) {
    const rows = snapshot.map(normalizeTaskRow).filter(Boolean);
    if (rows.length || (isPlainObject(value) && Array.isArray(value.tasks))) {
      const todos = state.board.filter(task => task.id.startsWith('todo:'));
      const byId = new Map(rows.map(row => [row.id, row]));
      state.board = [...state.board.filter(task => !task.id.startsWith('todo:') && byId.has(task.id)).map(task => byId.get(task.id)),
        ...rows.filter(row => !state.board.some(existing => existing.id === row.id)), ...todos];
    }
    return;
  }
  const task = isPlainObject(value) ? (isPlainObject(value.task) ? value.task : (value.id !== undefined && value.subject !== undefined ? value : null)) : null;
  if (task) upsertBoardRow(state, normalizeTaskRow(task));
}

const SETTLED_CAUSES = { producer: 'completed', kill: 'killed', teardown: 'failed' };

// Job events reach the fold in two shapes and neither is optional: the live
// stream (ctx.jobs.events) wraps the full view in `job`, while the session log -
// the only source a restart has - writes the same facts flat as
// jobId/owner/kind/label/startedAt. Reading only data.job built no row at all on
// replay, so a restarted ledger had no job history and the rows it could not
// rebuild stayed marked running forever.
function jobFacts(data, ts) {
  const view = isPlainObject(data.job) ? data.job : {};
  const id = String(view.id ?? data.jobId ?? data.id ?? '');
  if (!id) return null;
  const owner = typeof view.owner === 'string' && view.owner ? view.owner
    : (typeof data.owner === 'string' && data.owner ? data.owner : null);
  return {
    id,
    kind: String(view.kind ?? data.kind ?? ''),
    purpose: String(view.label ?? data.label ?? ''),
    startedAt: Number.isFinite(view.startedAt) ? view.startedAt
      : (Number.isFinite(data.startedAt) ? data.startedAt : ts),
    owner,
  };
}

// A teammate's background command shares this session's job scope but belongs to
// the teammate's namespace: from here it can be listed and never settled
// (dsh-jobs-local assertAccess throws JOB_FOREIGN_SESSION). Filing those rows made
// the block claim work in flight that the Lead could not touch.
function ownedBy(state, owner) {
  if (!owner) return true;
  const self = state.leadSessionId;
  if (typeof self !== 'string' || !self) return true;
  return owner === self;
}

function foldJobEvent(state, type, data, ts) {
  if (type === 'job/output') {
    const id = String(data.id ?? data.jobId ?? '');
    const row = id ? state.jobs.find(job => job.id === id) : null;
    if (row) row.lastActedAt = ts;
    return;
  }
  const facts = jobFacts(data, ts);
  if (!facts) return;
  if (type === 'job/registered') {
    if (!ownedBy(state, facts.owner)) return;
    upsertJob(state, { ...facts, status: 'running', lastActedAt: ts });
    return;
  }
  // The settle side must name the row it settles. The old predicate shadowed
  // `job` with its own parameter, so it was true for the first entry and every
  // settlement marked whichever row happened to sit at the front.
  const row = state.jobs.find(entry => entry.id === facts.id);
  if (!row) return;
  const view = isPlainObject(data.job) ? data.job : {};
  row.status = String(view.status ?? data.status ?? SETTLED_CAUSES[data.cause] ?? 'completed');
  if (Number.isFinite(view.finishedAt)) row.lastActedAt = view.finishedAt;
}

function upsertJob(state, row) {
  const index = state.jobs.findIndex(job => job.id === row.id);
  if (index >= 0) state.jobs[index] = { ...state.jobs[index], ...row };
  else state.jobs.push(row);
  // Jobs were the one unbounded list in the ledger: a long session reached 667
  // rows and 148 KB of state, which is then rewritten on every fold. Finished
  // rows go first - a running one is the only kind the block still reports.
  while (state.jobs.length > MAX_JOBS) {
    const settled = state.jobs.findIndex(job => job.status !== 'running');
    state.jobs.splice(settled >= 0 ? settled : 0, 1);
  }
}

// team/task is the host's own durable record of the board (TeamTaskSnapshot), so
// the ledger stops depending on the live service being reachable or on this
// plugin having observed a team_task_* call in the same turn.
function foldTeamTask(state, data) {
  const task = isPlainObject(data?.task) ? data.task : null;
  if (!task?.id) return;
  const id = String(task.id);
  const status = task.status === 'deleted' ? null : String(task.status ?? 'pending');
  const index = state.board.findIndex(row => row.id === id);
  if (status === null) {
    if (index >= 0) state.board.splice(index, 1);
    return;
  }
  const row = {
    id,
    subject: String(task.subject ?? ''),
    status,
    owner: task.ownerName ?? task.ownerId ?? '',
    writeScopes: Array.isArray(task.writeScopes) ? task.writeScopes.map(String) : [],
    blockedBy: Array.isArray(task.blockedBy) ? task.blockedBy.map(String) : [],
  };
  if (index >= 0) state.board[index] = row;
  else state.board.push(row);
}

// team/member carries TeamMemberSnapshot: phase is the host's own lifecycle
// ('provisioning' | 'active' | 'failed'), so the roster no longer has to guess
// from AgentStatus and no longer needs the removed membership API.
function foldTeamMember(state, data, ts) {
  const member = isPlainObject(data?.member) ? data.member : null;
  const name = typeof member?.name === 'string' ? member.name : '';
  if (!name) return;
  const status = member.phase === 'failed' ? 'failed'
    : member.phase === 'provisioning' ? 'provisioning' : 'active';
  const index = state.roster.findIndex(row => row.name === name);
  const row = { name, status, lastSeenAt: ts };
  if (index >= 0) state.roster[index] = { ...state.roster[index], ...row };
  else state.roster.push(row);
}

// The goal reaches the ledger through two different shapes:
// - the session event `goal/change` carries GoalChangeMeta directly
//   ({ operation, version, goal? | cleared? }), folded by the host;
// - the host event `goal/changed` carries { agent, change } where change is the
//   same GoalChangeMeta (see the Event catalog: payload.change - "fresh current
//   projection or clear tombstone"). Reading payload itself would fold the Agent.
// A clear tombstone has no goal, so it resets the objective instead of keeping it.
function foldGoalChanged(state, data) {
  const change = isPlainObject(data?.change) ? data.change : data;
  if (change?.operation === 'clear') {
    state.objective.text = '';
    state.objective.status = 'none';
    return;
  }
  const goal = isPlainObject(change?.goal) ? change.goal : (isPlainObject(change) ? change : {});
  if (typeof goal.objective === 'string' && goal.objective) state.objective.text = goal.objective;
  const phase = goal.phase ?? goal.status;
  if (['active', 'paused', 'blocked', 'complete'].includes(phase)) state.objective.status = phase;
}

function dedupeKey(event, data) {
  const type = event.type;
  if (type === 'tool/call' || type === 'tool/result') {
    const callId = data.callId ?? data.message?.source?.callId;
    return typeof callId === 'string' && callId ? `${type}:${callId}` : null;
  }
  // One run_code program dispatches many sub-calls; each carries its own
  // subCallId, so the transport callId cannot key them (every sub-call of one
  // program would collapse onto the same entry and only the first would count).
  if (type === 'tool/ptc-dispatch-start') {
    return typeof data.subCallId === 'string' && data.subCallId ? `${type}:${data.subCallId}` : null;
  }
  if (type === 'turn/start') return Number.isFinite(data.turn) ? `${type}:${data.turn}` : null;
  if (type === 'job/output') return data.id !== undefined ? `${type}:${data.id}:${data.total ?? ''}` : null;
  if (type === 'job/registered') {
    const id = data.job?.id ?? data.jobId;
    return id !== undefined ? `${type}:${id}` : null;
  }
  if (type === 'job/settled') {
    // Keyed on the settle identity, not on the cause: two settlements of one job
    // (a kill after a producer finish) must both fold, or the row can stay
    // running for the rest of the session.
    const id = data.job?.id ?? data.jobId;
    const status = data.job?.status ?? data.status ?? data.cause;
    return id !== undefined ? `${type}:${id}:${status ?? ''}` : null;
  }
  // Both shapes: the host event wraps GoalChangeMeta in `change`, the session
  // event carries it directly. The revision lives on the change's `ref`, and a
  // clear tombstone has no goal, so without `ref` every clear collapsed onto one
  // key and later ones were swallowed by the seen memo.
  if (type === 'goal/changed' || type === 'goal/change') {
    const change = isPlainObject(data.change) ? data.change : data;
    const revision = change?.ref?.revision ?? change?.revision ?? change?.goal?.revision ?? event.at;
    return `goal:${change?.operation ?? ''}:${revision ?? ''}`;
  }
  return null;
}

// foldLead(state, event, now?) folds one event and returns a NEW state (or the same
// reference when nothing applies). Events carrying a known dedupe key that was seen
// before are no-ops (contract §1.2 idempotency); seen is a cap-64 memo, and a fresh
// replay from blankLeadState re-derives the whole streak correctly regardless.
export function foldLead(state, event, now = Date.now()) {
  if (!event || typeof event.type !== 'string') return state;
  const data = isPlainObject(event.data) ? event.data : {};
  // Our own durable write-back: a persisted state replaces the folded one, so a
  // restore (or a refold over the log) keeps alerts/nudges/objective that no
  // other event carries. Guarded by parseLeadState so a foreign/old record can
  // never corrupt the cell. It is checked BEFORE the preset gate: the write-back
  // is also how a Session whose preset was chosen after its immutable creation
  // header gets a lead cell at all (see registerLeadLedger's view()).
  if (event.type === LEAD_EVENT) {
    try {
      const restored = parseLeadState(data);
      if (!restored.leadSession) return state;
      // The append lands in the log and comes straight back through this fold.
      // Returning a fresh object for an identical payload made that echo look
      // like a change, so `fold()` wrote it again: one session's log held 11
      // copies of the same record back to back, and 16913 records (883 MB,
      // 86% of the whole log) for a session that did ordinary work. Identical
      // payloads now collapse, which also makes a refold idempotent.
      return sameState(restored, state) ? state : restored;
    } catch {
      return state;
    }
  }
  // `agent-preset/selected` is the host's own durable record of the selection
  // (SessionEventMap), emitted after the immutable creation header. Folding it
  // here - also before the gate - makes the cell adopt itself from the log alone,
  // with no dependence on the live agentPresets service being reachable.
  if (event.type === 'agent-preset/selected') {
    if (data.agentPreset !== 'deep-ptc') return state;
    if (state?.leadSession === true) return state;
    return { ...cloneState(state ?? blankLeadState()), leadSession: true };
  }
  if (!state?.leadSession) return state;
  const key = dedupeKey(event, data);
  if (key && state.seen.includes(key)) return state;
  const next = cloneState(state);
  if (key) {
    next.seen.push(key);
    if (next.seen.length > MAX_SEEN) next.seen.shift();
  }
  const ts = Number.isFinite(event.at) ? event.at : now;
  switch (event.type) {
    case 'turn/start': {
      if (Number.isFinite(data.turn) && data.turn !== next.turn) {
        next.turn = data.turn;
        next.directWork.overrides = 0;
      }
      break;
    }
    case 'tool/call': foldToolCall(next, data, ts); break;
    // PTC sessions do ALL their work through `run_code`, so `tool/call` in the log
    // is only ever the transport: the real tool names (ops_bash, write, subagent,
    // send_message ...) arrive as `tool/ptc-dispatch-start`. Folding both would
    // double-count; folding only tool/call (the old behaviour) counted the
    // transport as one production call per step and never saw a single
    // coordination call, so the streak grew monotonically (observed: 486) while
    // every delegation looked like solo work. Transport is skipped in foldToolCall.
    case 'tool/ptc-dispatch-start': foldToolCall(next, data, ts); break;
    case 'tool/result': foldToolResult(next, data); break;
    case 'job/registered':
    case 'job/output':
    case 'job/settled': foldJobEvent(next, event.type, data, ts); break;
    case 'goal/changed':
    case 'goal/change': foldGoalChanged(next, data); break;
    case 'team/task': foldTeamTask(next, data); break;
    case 'team/member': foldTeamMember(next, data, ts); break;
    case 'team/mode': {
      // The team switch is the one signal that decides whether the guards apply.
      // Hosts record it as a session event, so it survives compaction and a
      // restart without the plugin holding any memory of its own.
      next.teamEnabled = data.enabled !== false;
      break;
    }
    default: return state;
  }
  return next;
}

async function sessionRecords() {
  const { importHost } = await import('../host.mjs');
  const { appendPluginRecord } = await importHost('@deepseek-ai/dsh-session');
  if (typeof appendPluginRecord !== 'function') throw new Error('the installed session module has no appendPluginRecord');
  return appendPluginRecord;
}

// registerLeadLedger(ctx, config, records?) is the production entry (contract §1.3,
// wired by lead in apply()). The host auto-folds SessionEventMap entries through the
// registered apply; the returned fold() exists for synthetic job/goal events and
// for tests that drive the fold by hand. records is injectable per lib/cards-context.mjs.
export async function registerLeadLedger(ctx, config = {}, records = sessionRecords) {
  const projection = await ctx.sessionProjections.register({
    key: LEAD_KEY,
    stateVersion: 1,
    stateSchema: { parse: parseLeadState },
    init: header => blankLeadState(header ?? {}),
    apply: foldLead,
    wire: { viewSchema: { parse: value => value }, view: state => state, summary: false },
  });
  if (typeof ctx.effect === 'function') ctx.effect(() => () => projection.dispose());
  const disposers = [];
  let append = null;
  records().then(fn => { append = fn; }).catch(error => {
    ctx.logger?.warn?.('Deep PTC: lead ledger persistence is off (%s)', error?.message ?? error);
  });
  const observed = new Set();
  // Sessions whose deep-ptc preset we have already written into the log. A blank
  // Session picks its preset AFTER the immutable creation header, so init()'s
  // header test is false for every session started from the picker; without this
  // adoption the whole lead layer stays dark on exactly those sessions.
  // The adopted state is cached so repeated view() calls return one reference:
  // a fresh object per call would make the client change feed fire on every read.
  const adopted = new Map();
  // States hydrated from an existing log were parsed before the session id was
  // available, so they carry no leadSessionId and the owner filter would have to
  // fail open on every job. Stamp it once from the header that is in hand.
  const stamped = new Set();
  const view = session => {
    if (session) observed.add(session);
    const state = projection.stateOf?.(session) ?? blankLeadState(session?.header ?? {});
    const identity = session?.header?.id;
    if (state && typeof identity === 'string' && identity && state.leadSessionId !== identity) {
      const key = session.id ?? identity;
      if (!stamped.has(key)) {
        stamped.add(key);
        const next = { ...cloneState(state), leadSessionId: identity };
        adopted.set(key, next);
        try { append?.(session, LEAD_EVENT, next); } catch { /* next read retries */ }
        if (next.leadSession === true) return next;
      }
    }
    if (!session || state?.leadSession === true) return state;
    const key = session.id ?? 'anonymous';
    const cached = adopted.get(key);
    if (cached) return cached;
    let deepPtc = false;
    try { deepPtc = isDeepPtcSession(ctx, session); } catch { deepPtc = false; }
    if (!deepPtc) return state;
    const next = { ...cloneState(state), leadSession: true };
    adopted.set(key, next);
    // Durable: the host folds this record back through apply(), so the cell (and
    // the projection cache the client reads) carries leadSession from then on.
    // Best effort: a write refused mid-publication must not break the read path.
    try { append?.(session, LEAD_EVENT, next); } catch { /* next read retries via the cell */ }
    return next;
  };
  const fold = (session, event) => {
    const current = view(session);
    const next = foldLead(current, event);
    if (next !== current && session) append?.(session, LEAD_EVENT, next);
    return next;
  };
  const of = agent => {
    const state = view(agent?.session);
    return {
      directWork: state.directWork, board: state.board, roster: state.roster,
      jobs: state.jobs, nudges: state.nudges, lastTaskGetAt: state.lastTaskGetAt,
      alerts: state.alerts,
    };
  };
// A write is a full copy of the state into the session log, so writing when
  // nothing changed is pure cost: the watchdog ticks every few seconds and used
  // to re-append an identical record each time, which is how one session ended up
  // carrying 11 copies of the same payload in a row. Both writers now compare
  // first and stay silent when the state would be unchanged.
  const setAlerts = (session, lines) => {
    const current = view(session);
    const alerts = (Array.isArray(lines) ? lines : []).map(line => String(line)).slice(0, MAX_ALERTS);
    if (sameState(current.alerts, alerts)) return current;
    const next = cloneState(current);
    next.alerts = alerts;
    if (session) append?.(session, LEAD_EVENT, next);
    return next;
  };
  const mutate = (session, updater) => {
    const current = view(session);
    const next = cloneState(current);
    updater(next);
    if (sameState(current, next)) return current;
    if (session) append?.(session, LEAD_EVENT, next);
    return next;
  };
  const callDispose = handle => {
    if (typeof handle === 'function') handle();
    else if (typeof handle?.dispose === 'function') handle.dispose();
  };
  if (typeof ctx.jobs?.events?.subscribe === 'function') {
    // Job/goal events have no session attached; fan them out to every lead session
    // this ledger has seen. Multi-lead deployments are single-process and rare; the
    // radar's live lists (docs/HOST-PROBE.md §4) correct any cross-talk.
    const handle = ctx.jobs.events.subscribe({ owners: 'scope' }, jobEvent => {
      const type = jobEvent?.type === 'output' ? 'job/output'
        : jobEvent?.type === 'registered' ? 'job/registered'
          : jobEvent?.type === 'settled' ? 'job/settled' : null;
      if (!type) return;
      // Carry the view through unchanged for registered/settled: it is the shape
      // jobFacts() reads, and it holds the owner this filter needs.
      const data = type === 'job/output'
        ? { id: jobEvent.id ?? jobEvent.job?.id, total: jobEvent.total, owner: jobEvent.owner }
        : { job: jobEvent.job, cause: jobEvent.cause, status: jobEvent.job?.status };
      for (const session of observed) fold(session, { type, data });
    });
    disposers.push(() => callDispose(handle));
  } else {
    ctx.logger?.warn?.('Deep PTC: no job event stream; lead ledger job rows will lag');
  }
  if (typeof ctx.on === 'function') {
    // Host payload is { agent, change } (see the Event catalog: "payload.change -
    // fresh current projection or clear tombstone"). Reading payload.goal, or
    // payload itself, folded the Agent object and lost the objective entirely.
    const handle = ctx.on('goal/changed', payload => {
      const data = { change: isPlainObject(payload?.change) ? payload.change : payload };
      const session = payload?.agent?.session;
      if (session) fold(session, { type: 'goal/changed', data });
      else for (const observed_ of observed) fold(observed_, { type: 'goal/changed', data });
    });
    disposers.push(() => callDispose(handle));
  }
  void config;
  return {
    fold,
    view,
    of,
    setAlerts,
    mutate,
    dispose() {
      for (const dispose of disposers.splice(0)) { try { dispose(); } catch { /* best effort */ } }
      projection.dispose();
    },
  };
}
