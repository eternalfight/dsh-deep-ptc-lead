// Ledger fold contract (docs/LEAD-CONTRACT.md §7): pure foldLead tests plus the
// registerLeadLedger mount against a fake host (cards-context.test.mjs style).
import assert from 'node:assert/strict';
import test from 'node:test';

import { blankLeadState, classifyTool, foldLead, isVerificationCommand, JOB_RULE, MAX_JOBS, MAX_NUDGES, parseLeadState, registerLeadLedger, LEAD_EVENT, STREAK_RULE } from '../lib/lead/ledger.mjs';

const leadState = () => blankLeadState({ agentPreset: 'deep-ptc' });
const callEvent = (name, args, callId) => ({ type: 'tool/call', data: { callId, name, arguments: JSON.stringify(args) } });
const resultEvent = (value, callId) => ({ type: 'tool/result', data: { callId, message: { content: [{ type: 'text', text: JSON.stringify(value) }] } } });
const foldAll = (state, events) => events.reduce((current, event) => foldLead(current, event), state);

test('foldLead ignores sessions without the deep-ptc preset', () => {
  const plain = blankLeadState();
  assert.equal(plain.leadSession, false);
  assert.equal(foldLead(plain, callEvent('write', { file_path: 'a.mjs' }, 'x1')), plain);
  assert.equal(foldLead(plain, { type: 'turn/start', data: { turn: 4 } }), plain);
});

test('production calls build the direct-write streak', () => {
  let state = foldLead(leadState(), callEvent('write', { file_path: 'src/a.mjs', content: 'x' }, 'c1'));
  assert.equal(state.directWork.count, 1);
  assert.equal(state.directWork.lastTool, 'write');
  assert.deepEqual(state.directWork.files, ['src/a.mjs']);
  state = foldLead(state, callEvent('ops_edit_file', { path: 'src/b.mjs' }, 'c2'));
  assert.equal(state.directWork.count, 2);
  assert.equal(state.directWork.lastTool, 'ops_edit_file');
  assert.equal(state.directWork.files.length, 2);
});

test('coordination calls reset the streak', () => {
  let state = foldAll(leadState(), [
    callEvent('write', { file_path: 'a.mjs' }, 'c1'),
    callEvent('write', { file_path: 'b.mjs' }, 'c2'),
  ]);
  assert.equal(state.directWork.count, 2);
  state = foldLead(state, callEvent('send_message', { target: 'w1', message: 'hi' }, 'c3'));
  assert.equal(state.directWork.count, 0);
  state = foldAll(state, [
    callEvent('write', { file_path: 'c.mjs' }, 'c4'),
    callEvent('write', { file_path: 'd.mjs' }, 'c5'),
  ]);
  assert.equal(state.directWork.count, 2);
  state = foldLead(state, callEvent('team_task_get', { task_id: 'task-7' }, 'c6'));
  assert.equal(state.directWork.count, 0);
});

test('verification commands count but never reset', () => {
  assert.equal(isVerificationCommand('ops_bash', { command: 'npm test' }), true);
  assert.equal(isVerificationCommand('ops_bash', { command: 'git status && npm run lint' }), true);
  assert.equal(isVerificationCommand('run_code', { code: 'node --test test/x.test.mjs' }), true);
  assert.equal(isVerificationCommand('ops_bash', { command: 'git commit -m x' }), false);
  assert.equal(isVerificationCommand('ops_bash', { command: 'npm test && git commit -m x' }), false);
  assert.equal(isVerificationCommand('edit', { command: 'npm test' }), false);
  let state = foldAll(leadState(), [
    callEvent('edit', { file_path: 'a.mjs' }, 'c1'),
    callEvent('edit', { file_path: 'b.mjs' }, 'c2'),
  ]);
  state = foldLead(state, callEvent('ops_bash', { command: 'git status && npm test' }, 'v1'));
  assert.equal(state.directWork.count, 3);
  assert.equal(state.directWork.files.length, 2);
  assert.equal(state.directWork.lastTool, 'edit');
  state = foldLead(state, callEvent('ops_bash', { command: 'rm -rf dist' }, 'v2'));
  assert.equal(state.directWork.count, 4);
  assert.equal(state.directWork.lastTool, 'ops_bash');
});

test('the goal family books objective without touching the streak', () => {
  assert.equal(classifyTool('update_goal'), 'neutral');
  assert.equal(classifyTool('create_goal'), 'coordination');
  let state = foldAll(leadState(), [
    callEvent('write', { file_path: 'a.mjs' }, 'c1'),
    callEvent('write', { file_path: 'b.mjs' }, 'c2'),
    callEvent('write', { file_path: 'c.mjs' }, 'c3'),
  ]);
  state = foldLead(state, callEvent('update_goal', { goal_id: 'g1', action: 'complete' }, 'g1'));
  assert.equal(state.directWork.count, 3);
  assert.equal(state.objective.status, 'complete');
  state = foldLead(state, callEvent('update_goal', { action: 'edit', objective: 'new text' }, 'g2'));
  assert.equal(state.objective.text, 'new text');
  assert.equal(state.objective.status, 'complete');
  state = foldLead(state, callEvent('create_goal', { objective: 'ship demo' }, 'g3'));
  assert.deepEqual(state.objective, { text: 'ship demo', status: 'active' });
  assert.equal(state.directWork.count, 0);
  state = foldLead(state, { type: 'goal/changed', data: { goal: { objective: 'watched', phase: 'blocked' } } });
  assert.deepEqual(state.objective, { text: 'watched', status: 'blocked' });
});

test('goal changes fold from both host shapes and a clear tombstone resets', () => {
  let state = leadState();
  // Host event: payload is { agent, change }, and change is the GoalChangeMeta.
  // Reading payload itself would fold the Agent and lose the objective.
  state = foldLead(state, {
    type: 'goal/changed',
    data: {
      agent: { id: 'session-root', session: { id: 'session-root' } },
      change: { operation: 'create', ref: { id: 'goal-1', revision: 1 }, goal: { objective: 'ship lead mode', phase: 'active' } },
    },
  });
  assert.deepEqual(state.objective, { text: 'ship lead mode', status: 'active' });
  // Session event: GoalChangeMeta arrives directly.
  state = foldLead(state, {
    type: 'goal/change',
    data: { operation: 'pause', version: 1, goal: { objective: 'ship lead mode', phase: 'paused' } },
  });
  assert.deepEqual(state.objective, { text: 'ship lead mode', status: 'paused' });
  // Clear tombstone carries no goal; the objective must not survive it.
  state = foldLead(state, { type: 'goal/change', data: { operation: 'clear', version: 1 } });
  assert.deepEqual(state.objective, { text: '', status: 'none' });
});

test('team events give the board, the roster and the switch from the host log', () => {
  let state = leadState();
  state = foldLead(state, {
    type: 'team/task',
    data: {
      version: 2, teamId: 'team-1',
      task: {
        id: 'task-1', revision: 1, subject: 'Wire the guard', description: '', status: 'in_progress',
        ownerId: 'session-worker', ownerName: 'worker-1', blockedBy: [], writeScopes: ['lib/lead/guard.mjs'],
      },
    },
  });
  assert.deepEqual(state.board, [{
    id: 'task-1', subject: 'Wire the guard', status: 'in_progress', owner: 'worker-1',
    writeScopes: ['lib/lead/guard.mjs'], blockedBy: [],
  }]);
  // A later snapshot of the same task updates in place, it does not duplicate.
  state = foldLead(state, {
    type: 'team/task',
    data: { version: 2, teamId: 'team-1', task: { id: 'task-1', revision: 2, subject: 'Wire the guard', description: '', status: 'completed', ownerName: 'worker-1', blockedBy: [], writeScopes: [] } },
  });
  assert.equal(state.board.length, 1);
  assert.equal(state.board[0].status, 'completed');
  // A deleted task leaves the board.
  state = foldLead(state, {
    type: 'team/task',
    data: { version: 2, teamId: 'team-1', task: { id: 'task-1', revision: 3, subject: 'Wire the guard', description: '', status: 'deleted', blockedBy: [], writeScopes: [] } },
  });
  assert.deepEqual(state.board, []);
  // team/member carries the host's own phase, not AgentStatus.
  state = foldLead(state, {
    type: 'team/member',
    data: { version: 2, teamId: 'team-1', member: { id: 'session-worker', name: 'worker-1', description: '', provider: 'p', context: 'fresh', phase: 'provisioning' } },
  }, 500);
  assert.deepEqual(state.roster, [{ name: 'worker-1', status: 'provisioning', lastSeenAt: 500 }]);
  state = foldLead(state, {
    type: 'team/member',
    data: { version: 2, teamId: 'team-1', member: { id: 'session-worker', name: 'worker-1', description: '', provider: 'p', context: 'fresh', phase: 'active' } },
  }, 900);
  assert.deepEqual(state.roster, [{ name: 'worker-1', status: 'active', lastSeenAt: 900 }]);
  // The team switch is durable state, so the guards keep honouring it after a restart.
  state = foldLead(state, { type: 'team/mode', data: { enabled: false } });
  assert.equal(state.teamEnabled, false);
  state = foldLead(state, { type: 'team/mode', data: { enabled: true } });
  assert.equal(state.teamEnabled, true);
  // Round-trip through the persisted record keeps the new field.
  const restored = foldLead(blankLeadState(), {
    type: LEAD_EVENT,
    data: JSON.parse(JSON.stringify({ ...state, teamEnabled: false })),
  });
  assert.equal(restored.teamEnabled, false);
});

test('team task calls and results build the board', () => {
  let state = foldLead(leadState(), callEvent('team_task_create', { subject: 'A', write_scopes: ['lib/a'], blocked_by: ['task-0'] }, 'ct1'));
  assert.deepEqual(state.board, [{
    id: 'pending:ct1', subject: 'A', status: 'pending', owner: null,
    writeScopes: ['lib/a'], blockedBy: ['task-0'],
  }]);
  state = foldLead(state, callEvent('team_task_get', { task_id: 'task-7' }, 'cg1'), 1000);
  assert.equal(state.lastTaskGetAt, 1000);
  state = foldLead(state, resultEvent({ task: { id: 'task-7', subject: 'B', status: 'in_progress', ownerName: 'core-builder' } }, 'cg1'));
  const row = state.board.find(task => task.id === 'task-7');
  assert.equal(row.owner, 'core-builder');
  assert.equal(row.status, 'in_progress');
  const snapshot = [
    { id: 'task-7', subject: 'B', status: 'completed', ownerName: 'core-builder' },
    { id: 'task-8', subject: 'C', status: 'pending' },
  ];
  state = foldLead(state, resultEvent({ tasks: snapshot }, 'cl1'));
  assert.deepEqual(state.board.map(task => task.id), ['task-7', 'task-8']);
  assert.equal(state.board[0].status, 'completed');
  assert.equal(foldLead(state, resultEvent({ tasks: snapshot }, 'cl1')), state, 'snapshot replay must be a no-op');
  state = foldLead(state, callEvent('team_task_update', { task_id: 'task-8', action: 'claim', expected_revision: 1 }, 'cu1'));
  assert.equal(state.board.find(task => task.id === 'task-8').status, 'in_progress');
  state = foldLead(state, callEvent('team_task_update', { task_id: 'task-8', action: 'complete', expected_revision: 2 }, 'cu2'));
  assert.equal(state.board.find(task => task.id === 'task-8').status, 'completed');
});

test('todo_write replaces only todo rows', () => {
  let state = foldLead(leadState(), resultEvent({ tasks: [{ id: 'task-7', subject: 'B', status: 'pending' }] }, 'r1'));
  state = foldLead(state, callEvent('todo_write', { todos: [{ content: 't1', status: 'in_progress' }, { content: 't2' }] }, 'tw1'));
  assert.deepEqual(state.board.map(task => task.id), ['task-7', 'todo:0', 'todo:1']);
  assert.equal(state.board[1].status, 'in_progress');
  assert.equal(state.board[1].subject, 't1');
  state = foldLead(state, callEvent('todo_write', { todos: [{ content: 't3' }] }, 'tw2'));
  assert.deepEqual(state.board.map(task => task.id), ['task-7', 'todo:0']);
  assert.equal(state.board[1].subject, 't3');
});

test('roster books spawns and traffic without losing status', () => {
  let state = foldLead(leadState(), callEvent('spawn_teammate', { name: 'w1', description: 'work' }, 's1'), 2000);
  assert.deepEqual(state.roster, [{ name: 'w1', status: 'active', lastSeenAt: 2000 }]);
  state = foldLead(state, callEvent('send_message', { target: 'w1', message: 'ping' }, 's2'), 5000);
  assert.equal(state.roster.length, 1);
  assert.equal(state.roster[0].lastSeenAt, 5000);
  assert.equal(state.roster[0].status, 'active');
  state = foldLead(state, callEvent('send_message', { target: 'w2', message: 'ping' }, 's3'), 6000);
  assert.equal(state.roster[1].status, 'unknown');
  assert.equal(state.directWork.count, 0);
});

test('turn changes clear overrides and seen events replay as no-ops', () => {
  let state = foldLead(leadState(), { type: 'turn/start', data: { turn: 1 } });
  assert.equal(state.turn, 1);
  state.directWork.overrides = 2;
  state = foldLead(state, { type: 'turn/start', data: { turn: 2 } });
  assert.equal(state.turn, 2);
  assert.equal(state.directWork.overrides, 0);
  assert.equal(foldLead(state, { type: 'turn/start', data: { turn: 2 } }), state);
  const replayed = foldLead(
    foldLead(state, callEvent('write', { file_path: 'dup.mjs' }, 'dup1')),
    callEvent('write', { file_path: 'dup.mjs' }, 'dup1'),
  );
  assert.equal(replayed.directWork.count, 1);
});

test('job events fold into the jobs list', () => {
  let state = leadState();
  state = foldLead(state, { type: 'job/registered', data: { job: { id: 'j1', kind: 'shell', label: 'build', startedAt: 100 } } }, 300);
  assert.deepEqual(state.jobs, [{ id: 'j1', kind: 'shell', purpose: 'build', startedAt: 100, owner: null, status: 'running', lastActedAt: 300 }]);
  state = foldLead(state, { type: 'job/output', data: { id: 'j1', total: 5 } }, 400);
  assert.equal(state.jobs[0].lastActedAt, 400);
  assert.equal(foldLead(state, { type: 'job/output', data: { id: 'j1', total: 5 } }, 450), state, 'same-total output replay must be a no-op');
  state = foldLead(state, { type: 'job/output', data: { id: 'j1', total: 6 } }, 500);
  assert.equal(state.jobs[0].lastActedAt, 500);
  state = foldLead(state, { type: 'job/settled', data: { job: { id: 'j1' }, cause: 'kill' } }, 600);
  assert.equal(state.jobs[0].status, 'killed');
});

test('the logged job shape builds rows on replay', () => {
  // The session log is the only source a restart has, and it writes the facts
  // flat (jobId/owner/kind/label/startedAt) rather than nested under `job`.
  // Reading only data.job meant a restarted ledger rebuilt no job history at all.
  let state = leadState();
  state = foldLead(state, { type: 'job/registered', data: { jobId: 'bash-1', kind: 'bash', label: 'run tests', startedAt: 1000 } }, 1100);
  assert.deepEqual(state.jobs, [{ id: 'bash-1', kind: 'bash', purpose: 'run tests', startedAt: 1000, owner: null, status: 'running', lastActedAt: 1100 }]);
  state = foldLead(state, { type: 'job/settled', data: { jobId: 'bash-1', status: 'completed', cause: 'producer' } }, 2000);
  assert.equal(state.jobs[0].status, 'completed');
  assert.equal(state.jobs[0].lastActedAt, 1100, 'a flat settle carries no finishedAt; the last output stays the mark');
});

test('a settlement marks the job it names, not the first row', () => {
  // The old predicate reused `job` as its own parameter, so `job.id === ...`
  // compared a row to itself and the first entry absorbed every settlement.
  const state = foldAll(leadState(), [
    { type: 'job/registered', data: { jobId: 'j1', kind: 'bash', label: 'one', startedAt: 1 } },
    { type: 'job/registered', data: { jobId: 'j2', kind: 'bash', label: 'two', startedAt: 2 } },
    { type: 'job/registered', data: { jobId: 'j3', kind: 'bash', label: 'three', startedAt: 3 } },
    { type: 'job/settled', data: { jobId: 'j2', status: 'completed' } },
  ]);
  assert.deepEqual(state.jobs.map(row => row.status), ['running', 'completed', 'running']);
});

test("a teammate's job is not filed in the Lead's ledger", () => {
  // dsh-jobs-local shares the job scope with child sessions but refuses
  // cross-session access (JOB_FOREIGN_SESSION), so a teammate's background
  // command is work the Lead can neither read nor kill.
  const state = foldAll(blankLeadState({ id: 'session-lead', agentPreset: 'deep-ptc' }), [
    { type: 'job/registered', data: { jobId: 'mine', owner: 'session-lead', kind: 'bash', label: 'build', startedAt: 1 } },
    { type: 'job/registered', data: { jobId: 'theirs', owner: 'session-art4', kind: 'bash', label: 'render', startedAt: 2 } },
  ]);
  assert.deepEqual(state.jobs.map(row => row.id), ['mine']);
});

test('running rows written before the owner rule retire', () => {
  // Those rows carry no owner, so a running one cannot be told apart from a
  // teammate's; they would otherwise greet every restart as unkillable work.
  const legacy = parseLeadState({
    v: 1, leadSession: true, turn: 3, jobs: [
      { id: 'old-run', kind: 'bash', purpose: 'x', startedAt: 1, status: 'running', lastActedAt: 2 },
      { id: 'old-done', kind: 'bash', purpose: 'y', startedAt: 1, status: 'completed', lastActedAt: 2 },
    ],
  });
  assert.deepEqual(legacy.jobs.map(row => row.id), ['old-done']);
  assert.equal(legacy.jobRule, JOB_RULE);
});

test('the jobs list is capped, dropping finished rows first', () => {
  const events = [];
  for (let index = 0; index < MAX_JOBS + 6; index += 1) {
    events.push({ type: 'job/registered', data: { jobId: `j${index}`, kind: 'bash', label: 'x', startedAt: index } });
  }
  events.push({ type: 'job/settled', data: { jobId: 'j0', status: 'completed' } });
  const state = foldAll(leadState(), events);
  assert.equal(state.jobs.length, MAX_JOBS);
  assert.equal(state.jobs.some(row => row.id === 'j0'), false, 'the settled row goes first');
  assert.equal(state.jobs[state.jobs.length - 1].id, `j${MAX_JOBS + 5}`);
});

test('caps bound direct-write files and the seen memo', () => {
  const events = Array.from({ length: 70 }, (_unused, index) => callEvent('write', { file_path: `f${index}.mjs` }, `cap${index}`));
  const state = foldAll(leadState(), events);
  assert.equal(state.directWork.count, 70);
  assert.equal(state.directWork.files.length, 20);
  assert.equal(state.directWork.files[19], 'f69.mjs');
  assert.equal(state.seen.length, 64);
});

test('registerLeadLedger folds through the projection and persists via records', async () => {
  const store = new Map();
  const persisted = [];
  const warnings = [];
  const ctx = {
    logger: { warn: (...args) => warnings.push(args) },
    effect(register) { const dispose = register(); return () => dispose?.(); },
    sessionProjections: {
      async register(definition) {
        return { stateOf: session => store.get(session) ?? definition.init(session?.header), dispose() {} };
      },
    },
  };
  const records = async () => (session, type, value) => { persisted.push(type); store.set(session, value); };
  const ledger = await registerLeadLedger(ctx, {}, records);
  await new Promise(resolve => setImmediate(resolve));
  const session = { id: 'lead', header: { agentPreset: 'deep-ptc' } };
  const next = ledger.fold(session, callEvent('edit', { file_path: 'x.mjs' }, 'r1'));
  assert.equal(next.directWork.count, 1);
  assert.deepEqual(persisted, [LEAD_EVENT]);
  assert.equal(ledger.view(session).directWork.count, 1);
  assert.equal(ledger.view(session).directWork.files[0], 'x.mjs');
  const alerted = ledger.setAlerts(session, ['a', 'b', 'c', 'd', 'e']);
  assert.equal(alerted.alerts.length, 4);
  assert.deepEqual(Object.keys(ledger.of({ session })).sort(),
    ['alerts', 'board', 'directWork', 'jobs', 'lastTaskGetAt', 'nudges', 'roster']);
  ledger.mutate(session, state => { state.objective = { text: 'o', status: 'active' }; });
  assert.equal(ledger.view(session).objective.status, 'active');
  // The watchdog ticks on a timer and re-applies the same alerts every time; a
  // write per tick is what put 10996 records into a 104 MB log. An update that
  // changes nothing must not append.
  const before = persisted.length;
  ledger.mutate(session, state => { state.objective = { ...state.objective }; });
  ledger.setAlerts(session, ledger.view(session).alerts);
  assert.equal(persisted.length, before, 'an unchanged update must not write');
  assert.match(warnings[0][0], /no job event stream/u);
  ledger.dispose();
});

test('registerLeadLedger fans job and goal events out to observed sessions', async () => {
  const store = new Map();
  const jobCallbacks = [];
  const handlers = new Map();
  const ctx = {
    logger: { warn() {} },
    effect(register) { const dispose = register(); return () => dispose?.(); },
    sessionProjections: {
      async register(definition) {
        return { stateOf: session => store.get(session) ?? definition.init(session?.header), dispose() {} };
      },
    },
    jobs: { events: { subscribe(_options, callback) { jobCallbacks.push(callback); return { dispose() {} }; } } },
    on(event, handler) { handlers.set(event, handler); return () => handlers.delete(event); },
  };
  const records = async () => (session, _type, value) => { store.set(session, value); };
  const ledger = await registerLeadLedger(ctx, {}, records);
  await new Promise(resolve => setImmediate(resolve));
  const session = { id: 'lead-fan', header: { agentPreset: 'deep-ptc' } };
  ledger.view(session);
  assert.equal(jobCallbacks.length, 1);
  jobCallbacks[0]({ type: 'registered', job: { id: 'j9', label: 'watch' } });
  assert.equal(ledger.view(session).jobs.length, 1);
  assert.equal(ledger.view(session).jobs[0].purpose, 'watch');
  handlers.get('goal/changed')({
    agent: { session },
    change: { operation: 'pause', ref: { id: 'goal-1', revision: 2 }, goal: { objective: 'g', phase: 'paused' } },
  });
  assert.equal(ledger.view(session).objective.status, 'paused');
  assert.equal(ledger.view(session).objective.text, 'g');
  // A clear tombstone through the same host payload drops the objective.
  handlers.get('goal/changed')({
    agent: { session },
    change: { operation: 'clear', ref: { id: 'goal-1', revision: 3 } },
  });
  assert.deepEqual(ledger.view(session).objective, { text: '', status: 'none' });
  ledger.dispose();
});

// Every session started from the preset picker has an immutable creation header
// with no agentPreset: the selection is recorded afterwards. init() therefore
// yields leadSession:false, and before this adoption path the whole lead layer
// (anchor, both guards, persona) stayed dark on exactly those sessions.
test('a session whose preset was chosen after its header still becomes a lead cell', async () => {
  const store = new Map();
  const persisted = [];
  const ctx = {
    logger: { warn() {} },
    effect(register) { const dispose = register(); return () => dispose?.(); },
    sessionProjections: {
      async register(definition) {
        return {
          stateOf: session => store.get(session) ?? definition.init(session?.header),
          dispose() {},
        };
      },
    },
    agentPresets: { presetForSession: session => session.preset ?? null },
  };
  const records = async () => (session, type, value) => { persisted.push(type); store.set(session, value); };
  const ledger = await registerLeadLedger(ctx, {}, records);
  await new Promise(resolve => setImmediate(resolve));
  const session = { id: 'picked', header: {}, preset: 'deep-ptc' };
  // init() alone says false - this is the header the host actually writes.
  assert.equal(blankLeadState(session.header).leadSession, false);
  const state = ledger.view(session);
  assert.equal(state.leadSession, true);
  assert.deepEqual(persisted, [LEAD_EVENT]);
  // Same reference on the next read: a fresh object would churn the change feed.
  assert.equal(ledger.view(session), state);
  // And the fold now accepts events for it.
  const folded = ledger.fold(session, callEvent('edit', { file_path: 'y.mjs' }, 'p1'));
  assert.equal(folded.directWork.count, 1);
  ledger.dispose();
});

test('a non-deep-ptc session is never adopted', async () => {
  const store = new Map();
  const persisted = [];
  const ctx = {
    logger: { warn() {} },
    effect(register) { const dispose = register(); return () => dispose?.(); },
    sessionProjections: {
      async register(definition) {
        return { stateOf: session => store.get(session) ?? definition.init(session?.header), dispose() {} };
      },
    },
    agentPresets: { presetForSession: () => 'standard' },
  };
  const records = async () => (session, type, value) => { persisted.push(type); store.set(session, value); };
  const ledger = await registerLeadLedger(ctx, {}, records);
  await new Promise(resolve => setImmediate(resolve));
  const session = { id: 'plain', header: {} };
  assert.equal(ledger.view(session).leadSession, false);
  assert.deepEqual(persisted, []);
  ledger.dispose();
});

test('the write-back record folds a persisted state back, before the preset gate', () => {
  const persisted = { ...blankLeadState({ agentPreset: 'deep-ptc' }), turn: 7 };
  persisted.alerts = ['⚠ 队友空跑'];
  const restored = foldLead(blankLeadState(), { type: LEAD_EVENT, data: persisted });
  assert.equal(restored.turn, 7);
  assert.deepEqual(restored.alerts, ['⚠ 队友空跑']);
  // A record that claims nothing (or is malformed) leaves the cell untouched.
  const plain = blankLeadState();
  assert.equal(foldLead(plain, { type: LEAD_EVENT, data: { v: 1, leadSession: false } }), plain);
  assert.equal(foldLead(plain, { type: LEAD_EVENT, data: { v: 99 } }), plain);
  assert.equal(foldLead(plain, { type: LEAD_EVENT, data: 'nope' }), plain);
});

// Every append comes straight back through this fold. Returning a fresh object
// for an identical payload made that echo look like a change, so fold() wrote it
// again: one session's log carried 11 copies of one record back to back, and
// 16913 records (883 MB, 86% of the log) for ordinary work. This is the guard.
test('a write-back that repeats the current state collapses instead of echoing', () => {
  const state = { ...blankLeadState({ agentPreset: 'deep-ptc' }), turn: 3 };
  state.jobs = [{ id: 'bash-1', kind: 'bash', purpose: 'build', startedAt: 1, status: 'running', lastActedAt: 2, owner: 's1' }];
  const echo = foldLead(state, { type: LEAD_EVENT, data: JSON.parse(JSON.stringify(state)) });
  assert.equal(echo, state, 'the echo must not look like a change');

  // A round trip through the schema alone must not move a single byte either,
  // or the very first write-back after every restart would re-open the loop.
  const roundTripped = parseLeadState(JSON.parse(JSON.stringify(state)));
  assert.equal(JSON.stringify(roundTripped), JSON.stringify(state));

  // A payload that really differs still replaces the cell.
  const changed = foldLead(state, { type: LEAD_EVENT, data: { ...JSON.parse(JSON.stringify(state)), turn: 4 } });
  assert.notEqual(changed, state);
  assert.equal(changed.turn, 4);
});

// state.nudges is free-form and the watchdog only deletes a marker once the job
// recovers - which never happens for a teammate's job (JOB_FOREIGN_SESSION). One
// real session reached 691 stall keys worth 35 KB, rewritten on every fold.
test('nudge markers are capped when a persisted state is parsed', () => {
  const stalls = {};
  for (let n = 1; n <= 60; n += 1) stalls[`bash-${n}`] = { warnedAt: n };
  const parsed = parseLeadState({
    ...JSON.parse(JSON.stringify(blankLeadState({ agentPreset: 'deep-ptc' }))),
    nudges: { stalls },
  });
  assert.equal(Object.keys(parsed.nudges.stalls).length, MAX_NUDGES);
  // The newest markers survive: a dropped one only costs a repeated reminder.
  assert.ok(parsed.nudges.stalls['bash-60']);
  assert.equal(parsed.nudges.stalls['bash-1'], undefined);
});

// The host records the blank-session selection as its own session event
// (`agent-preset/selected`, SessionEventMap). Folding it means the cell adopts
// itself from the durable log, without depending on the live preset service.
test('agent-preset/selected adopts the cell from the log alone', () => {
  const blank = blankLeadState();
  assert.equal(blank.leadSession, false);
  const adopted = foldLead(blank, { type: 'agent-preset/selected', data: { agentPreset: 'deep-ptc' } });
  assert.equal(adopted.leadSession, true);
  // Idempotent: re-selecting the same preset returns the same reference.
  assert.equal(foldLead(adopted, { type: 'agent-preset/selected', data: { agentPreset: 'deep-ptc' } }), adopted);
  // Another preset never turns a cell on, and never turns an adopted one off.
  assert.equal(foldLead(blank, { type: 'agent-preset/selected', data: { agentPreset: 'standard' } }), blank);
  assert.equal(foldLead(adopted, { type: 'agent-preset/selected', data: { agentPreset: 'cordis' } }).leadSession, true);
});

// PTC sessions do every real tool call as a sub-call dispatched from a run_code
// program: the log carries `tool/call` for the transport only, and the actual
// names arrive as `tool/ptc-dispatch-start`. Folding only the transport counted
// one solo write per step and never saw a single coordination call (observed on a
// real session: streak 486 with zero resets, guard denying run_code itself).
const dispatchEvent = (name, args, subCallId) => ({
  type: 'tool/ptc-dispatch-start',
  data: { rootCallId: 'r1', parentCallId: 'r1', subCallId, name, arguments: args },
});

test('ptc dispatches are what counts, and the transport does not', () => {
  assert.equal(classifyTool('run_code'), 'neutral');
  const state = foldAll(leadState(), [
    callEvent('run_code', { code: 'x' }, 'c1'),
    dispatchEvent('ops_bash', { command: 'npm run build' }, 'c1:ptc:1'),
    dispatchEvent('write', { file_path: 'a.mjs' }, 'c1:ptc:2'),
    dispatchEvent('write', { file_path: 'b.mjs' }, 'c1:ptc:3'),
  ]);
  // Three real production sub-calls; the run_code transport adds nothing.
  assert.equal(state.directWork.count, 3);
  assert.equal(state.directWork.lastTool, 'write');
  assert.deepEqual(state.directWork.files, ['a.mjs', 'b.mjs']);
});

test('a delegation sub-call resets the streak, exactly like the top-level tool', () => {
  const state = foldAll(leadState(), [
    dispatchEvent('write', { file_path: 'a.mjs' }, 'c1:ptc:1'),
    dispatchEvent('write', { file_path: 'b.mjs' }, 'c1:ptc:2'),
    dispatchEvent('subagent', { name: 'art12-verify', description: '回归验证' }, 'c1:ptc:3'),
    dispatchEvent('send_message', { target: 'art12-verify' }, 'c1:ptc:4'),
  ]);
  assert.equal(state.directWork.count, 0);
  assert.deepEqual(state.roster.map(member => member.name), ['art12-verify']);
});

test('each ptc sub-call is deduped by its own subCallId', () => {
  const once = foldAll(leadState(), [dispatchEvent('write', { file_path: 'a.mjs' }, 'c1:ptc:1')]);
  const twice = foldLead(once, dispatchEvent('write', { file_path: 'a.mjs' }, 'c1:ptc:1'));
  assert.equal(twice, once); // same subCallId: replay is a no-op
  const other = foldLead(once, dispatchEvent('write', { file_path: 'a.mjs' }, 'c1:ptc:2'));
  assert.equal(other.directWork.count, 2); // a different sub-call still counts
});

// A cell persisted under the old counting rule measured the run_code transport,
// so its streak is not a streak of work. Restoring it would deny the first real
// call of the next turn (the real session that hit this had 486).
test('a streak written under the old rule retires instead of being restored', () => {
  const legacy = { ...blankLeadState({ agentPreset: 'deep-ptc' }), turn: 12 };
  legacy.directWork = { count: 486, overrides: 0, turn: 12, files: ['a.mjs'] }; // no `rule`
  const restored = parseLeadState(legacy);
  assert.equal(restored.directWork.count, 0);
  assert.equal(restored.directWork.turn, 12);
  assert.deepEqual(restored.directWork.files, ['a.mjs']);

  // A count written under the current rule survives a round trip untouched.
  const current = { ...blankLeadState({ agentPreset: 'deep-ptc' }), turn: 3 };
  current.directWork = { count: 4, overrides: 1, turn: 3, files: [], rule: STREAK_RULE };
  assert.equal(parseLeadState(current).directWork.count, 4);
});
