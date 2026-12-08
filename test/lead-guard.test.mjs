// Lead-mode delegation guard decision table (docs/GUARD-SPEC.md §2/§3/§4/§5).
// Implementation: lib/lead/guard.mjs (task-4, lead). Signatures follow
// docs/LEAD-CONTRACT.md §5 (positional args, plugin convention of
// reachabilityGuard). Direct-write streak COUNTING lives in the ledger fold
// (LEAD-CONTRACT §1.2), not in the guard: the guard reads ledgerOf() state and
// only mutates escape-hatch bookkeeping (overrides/turn). Style follows
// test/reachability.test.mjs (node:test + assert/strict, plain fakes).
import test from 'node:test';
import assert from 'node:assert/strict';
import { concurrencyGuard, delegationGuard, leadFalseCompletionGuard, nextActionFor } from '../lib/lead/guard.mjs';

const STRICT = { leadMode: 'strict', maxDirectWrites: 5, maxDirectFiles: 3, maxOverridesPerTurn: 3 };
const ADVISE = { ...STRICT, leadMode: 'advise' };
const OFF = { ...STRICT, leadMode: 'off' };

function fakeAgent(id = 'lead-1') {
  return { id, inbox: { nextStep: [], nextTurn: [] } };
}

function ledgerState(over = {}) {
  return {
    directWork: { count: 0, lastTool: undefined, overrides: 0, turn: 1, files: [] },
    lastTaskGetAt: undefined,
    board: [],
    roster: [],
    jobs: [],
    alerts: [],
    ...over,
  };
}

const ledgerOfWith = state => () => state;
const teamsOfWith = (tasks, selfName) => () => ({
  listTasks: () => tasks.map(t => ({ ...t })),
  selfName,
});

// Real tools/pre-execute ToolExecution shape is flat: exec.name / exec.arguments
// (already parsed) / exec.agent. It carries NO turn field (ToolExecutionInput in
// @deepseek-ai/dsh-tools), so the default fake omits it on purpose: the guard must
// hold its own without one. Pass `turn` explicitly only to test the reset path.
function execFor(name, args = {}, over = {}) {
  return { agent: fakeAgent(), name, arguments: args, ...over };
}

const WRITE = { file_path: 'src/a.ts', content: 'x' };
const COORD = { target: 'mate-a', message: 'hi' };

// ---- §2 判定表 ----------------------------------------------------------------

test('coordination tools are never denied (streak reset is folded by the ledger)', () => {
  const state = ledgerState({ directWork: { count: 9, lastTool: 'write', overrides: 0, turn: 1, files: [] } });
  const guard = delegationGuard(STRICT, ledgerOfWith(state));
  assert.equal(guard(execFor('send_message', COORD)), undefined);
});

test('production below threshold allowed; guard does not mutate the count (fold owns it)', () => {
  const state = ledgerState({ directWork: { count: 2, lastTool: 'write', overrides: 0, turn: 1, files: [] } });
  const guard = delegationGuard(STRICT, ledgerOfWith(state));
  assert.equal(guard(execFor('write', WRITE)), undefined);
  assert.equal(state.directWork.count, 2, 'guard must not double-count alongside the ledger fold');
});

test('strict denies production at/over threshold with guidance', () => {
  const state = ledgerState({ directWork: { count: 5, lastTool: 'write', overrides: 0, turn: 1, files: [] } });
  const guard = delegationGuard(STRICT, ledgerOfWith(state));
  const denial = guard(execFor('write', WRITE));
  assert.equal(typeof denial, 'string');
  assert.match(denial, /Lead/);
  assert.match(denial, /spawn_teammate|subagent|team_task/);
});

test('strict retry of a denied call passes once and records override', () => {
  const state = ledgerState({ directWork: { count: 5, lastTool: 'write', overrides: 0, turn: 2, files: [] } });
  const guard = delegationGuard(STRICT, ledgerOfWith(state));
  const call = execFor('ops_replace', { pattern: 'a', replacement: 'b' }, { turn: 2 });
  assert.equal(typeof guard(call), 'string', 'first attempt denied');
  assert.equal(guard(call), undefined, 'retry allowed');
  assert.equal(state.directWork.overrides, 1);
  assert.equal(state.directWork.count, 0, 'override resets streak (guard-owned field)');
  state.directWork.count = 5; // simulate the ledger fold re-counting new production
  assert.equal(typeof guard(execFor('ops_replace', { pattern: 'c', replacement: 'd' }, { turn: 2 })), 'string',
    'fresh streak must build again once fold re-counts');
});

test('a real host sends no exec.turn: the override budget still accumulates', () => {
  // Observed on a real session: the write-back of our own state carries a stale
  // directWork.turn (0) while the live turn is 3. Deriving `turn` from state.turn
  // made dw.turn !== turn true on every call, so overrides was cleared before it
  // could reach maxOverridesPerTurn and the escape hatch never escalated.
  const state = ledgerState({
    turn: 3,
    nudges: {},
    directWork: { count: 5, lastTool: 'write', overrides: 0, turn: 0, files: [] },
  });
  const guard = delegationGuard(STRICT, ledgerOfWith(state));
  let denials = 0;
  for (let i = 0; i < 3; i += 1) {
    const call = execFor('ops_replace', { pattern: `p${i}`, replacement: `r${i}` });
    if (typeof guard(call) === 'string') denials += 1;
    assert.equal(guard(call), undefined, 'exact retry always passes');
    state.directWork.count = 5; // the fold re-counts the next production call
  }
  assert.equal(denials, 3, 'every fresh call is denied once');
  assert.equal(state.directWork.overrides, 3, 'overrides survive the absent exec.turn');
  assert.equal(state.nudges?.escalated, true, 'reaching the budget escalates');
});

test('an explicit exec.turn still resets the budget', () => {
  const state = ledgerState({
    turn: 1,
    nudges: {},
    directWork: { count: 5, lastTool: 'write', overrides: 2, turn: 1, files: [] },
  });
  const guard = delegationGuard(STRICT, ledgerOfWith(state));
  assert.equal(typeof guard(execFor('write', WRITE, { turn: 4 })), 'string', 'new turn: over threshold again');
  assert.equal(state.directWork.overrides, 0, 'a real turn boundary clears the budget');
  assert.equal(state.directWork.turn, 4);
});

test('advise mode never denies', () => {
  const state = ledgerState({ directWork: { count: 40, lastTool: 'write', overrides: 0, turn: 1, files: [] } });
  const guard = delegationGuard(ADVISE, ledgerOfWith(state));
  assert.equal(guard(execFor('write', WRITE)), undefined);
});

test('off mode is inert', () => {
  const state = ledgerState({ directWork: { count: 99, lastTool: 'write', overrides: 9, turn: 1, files: [] } });
  const guard = delegationGuard(OFF, ledgerOfWith(state));
  assert.equal(guard(execFor('write', WRITE)), undefined);
  assert.equal(state.directWork.overrides, 9, 'off mode touches nothing');
});

test('verification commands never deny at threshold', () => {
  const state = ledgerState({ directWork: { count: 9, lastTool: 'write', overrides: 0, turn: 1, files: [] } });
  const guard = delegationGuard(STRICT, ledgerOfWith(state));
  assert.equal(guard(execFor('ops_bash', { command: 'npm test' })), undefined);
  assert.equal(guard(execFor('ops_bash', { command: 'git status' })), undefined);
});

test('over-budget escape hatches stay allowed but state stays visible for escalation', () => {
  const state = ledgerState({ directWork: { count: 5, lastTool: 'write', overrides: 3, turn: 4, files: [] } });
  const guard = delegationGuard(STRICT, ledgerOfWith(state));
  assert.equal(typeof guard(execFor('write', WRITE, { turn: 4 })), 'string');
  assert.equal(guard(execFor('write', WRITE, { turn: 4 })), undefined, 'retry still passes (escape hatch)');
  assert.equal(state.directWork.overrides, 4, 'over budget recorded; escalation ⚠ line is watchdog/alerts duty');
});

// ---- §3 write_scopes 冲突 ------------------------------------------------------

test('strict refuses paths inside another owner in-progress task', () => {
  const tasks = [{ id: 'task-2', status: 'in_progress', ownerName: 'core-builder', subject: '台账', writeScopes: ['lib/lead/'] }];
  const state = ledgerState();
  const guard = delegationGuard(STRICT, ledgerOfWith(state), teamsOfWith(tasks, 'lead-1'), () => 'zh', a => a.id);
  const denial = guard(execFor('write', { file_path: 'lib/lead/ledger.mjs', content: 'x' }));
  assert.equal(typeof denial, 'string');
  assert.match(denial, /core-builder/);
  assert.match(denial, /task-2/);
});

test('own in-progress scope allowed', () => {
  const tasks = [{ id: 'task-4', status: 'in_progress', ownerName: 'lead-1', subject: '守卫', writeScopes: ['lib/lead/guard.mjs'] }];
  const state = ledgerState();
  const guard = delegationGuard(STRICT, ledgerOfWith(state), teamsOfWith(tasks, 'lead-1'), () => 'zh', a => a.id);
  assert.equal(guard(execFor('write', { file_path: 'lib/lead/guard.mjs', content: 'x' })), undefined);
});

test('scope matching normalizes separators and case', () => {
  const tasks = [{ id: 'task-2', status: 'in_progress', ownerName: 'mate', subject: 's', writeScopes: ['LIB\\LEAD\\'] }];
  const state = ledgerState();
  const guard = delegationGuard(STRICT, ledgerOfWith(state), teamsOfWith(tasks, 'lead-1'), () => 'zh', a => a.id);
  assert.equal(typeof guard(execFor('write', { file_path: 'lib/lead/x.mjs', content: 'x' })), 'string');
});

test('unknown self name cannot claim own scope; foreign owner still denies', () => {
  const tasks = [{ id: 'task-2', status: 'in_progress', ownerName: 'other', subject: 's', writeScopes: ['lib/lead/'] }];
  const state = ledgerState();
  const guard = delegationGuard(STRICT, ledgerOfWith(state), teamsOfWith(tasks, undefined), () => 'zh', () => undefined);
  assert.equal(typeof guard(execFor('write', { file_path: 'lib/lead/x.mjs', content: 'x' })), 'string');
});

// ---- §4 防假完成 ---------------------------------------------------------------

test('update_goal complete denied while board unfinished', () => {
  const state = ledgerState({ board: [{ id: 't1', status: 'pending' }, { id: 't2', status: 'in_progress' }], lastTaskGetAt: 1 });
  const guard = leadFalseCompletionGuard(STRICT, ledgerOfWith(state));
  const denial = guard(execFor('update_goal', { action: 'complete' }));
  assert.equal(typeof denial, 'string');
  assert.match(denial, /pending|in_progress/);
});

test('update_goal complete denied without acceptance evidence', () => {
  const state = ledgerState({ board: [{ id: 't1', status: 'completed' }], lastTaskGetAt: undefined });
  const guard = leadFalseCompletionGuard(STRICT, ledgerOfWith(state));
  assert.equal(typeof guard(execFor('update_goal', { action: 'complete' })), 'string');
});

test('update_goal complete allowed when board complete and verified', () => {
  const state = ledgerState({ board: [{ id: 't1', status: 'completed' }], lastTaskGetAt: Date.now() });
  const guard = leadFalseCompletionGuard(STRICT, ledgerOfWith(state));
  assert.equal(guard(execFor('update_goal', { action: 'complete' })), undefined);
});

test('update_goal other actions and unrelated tools pass through', () => {
  const state = ledgerState({ board: [{ id: 't1', status: 'pending' }] });
  const guard = leadFalseCompletionGuard(STRICT, ledgerOfWith(state));
  assert.equal(guard(execFor('update_goal', { action: 'edit' })), undefined);
  assert.equal(guard(execFor('write', WRITE)), undefined);
});

test('false completion guard stays active with leadMode off', () => {
  const state = ledgerState({ board: [{ id: 't1', status: 'pending' }], lastTaskGetAt: 1 });
  const guard = leadFalseCompletionGuard(OFF, ledgerOfWith(state));
  assert.equal(typeof guard(execFor('update_goal', { action: 'complete' })), 'string');
});

test('falseCompletionGuard false unmounts it', () => {
  const state = ledgerState({ board: [{ id: 't1', status: 'pending' }], lastTaskGetAt: 1 });
  const guard = leadFalseCompletionGuard({ ...STRICT, falseCompletionGuard: false }, ledgerOfWith(state));
  assert.equal(guard(execFor('update_goal', { action: 'complete' })), undefined);
});

// ---- §5 next-action 附言优先级 ---------------------------------------------------

test('nextActionFor priority: ready > pending > idle roster > gap check', () => {
  const board = [
    { id: 't9', status: 'pending', blockedBy: [] },
    { id: 't8', status: 'in_progress', ownerName: 'mate' },
  ];
  assert.match(nextActionFor({ board, members: [] }), /t9/);
  const blocked = [{ id: 't7', status: 'pending', blockedBy: ['t8'] }];
  assert.match(nextActionFor({ board: blocked, members: [{ name: 'mate-b', status: 'idle' }] }), /mate-b|拆解|指派/);
  assert.match(nextActionFor({ board: [], members: [] }), /差距|交付|验收/);
});

// ---- §8 并发上限 concurrencyGuard ------------------------------------------------

const CAP2 = { leadMode: 'strict', maxConcurrentTeammates: 2 };
const CAP2_ADVISE = { ...CAP2, leadMode: 'advise' };
const CAP_OFF = { leadMode: 'off', maxConcurrentTeammates: 2 };
const CAP_UNSET = { leadMode: 'strict' }; // no key → defaults to 2

const busyMembers = (...statuses) => () => statuses.map((status, i) => ({ name: `mate-${i}`, status }));
const SPAWN = { name: 'mate-new', description: 'do work', prompt: 'go' };

test('concurrency: max 0 (or off leadMode) is inert', () => {
  const zero = concurrencyGuard({ leadMode: 'strict', maxConcurrentTeammates: 0 }, busyMembers('running', 'running', 'running'));
  assert.equal(zero(execFor('spawn_teammate', SPAWN)), undefined);
  const off = concurrencyGuard(CAP_OFF, busyMembers('running', 'running'));
  assert.equal(off(execFor('spawn_teammate', SPAWN)), undefined);
});

test('concurrency: below cap allows; only working teammates count against the cap', () => {
  const below = concurrencyGuard(CAP2, busyMembers('running', 'inactive', 'failed'));
  assert.equal(below(execFor('spawn_teammate', SPAWN)), undefined, 'only 1 working → allow');
  // AgentStatus is 'idle' | 'running' on the live host: an idle teammate is a
  // free slot. 'provisioning' is a TeamMemberPhase and still occupies one, so a
  // burst of spawns cannot slip through while the new teammates are starting up.
  const atCap = concurrencyGuard(CAP2, busyMembers('running', 'idle', 'failed', 'running'));
  assert.match(atCap(execFor('spawn_teammate', SPAWN)) ?? '', /Deep PTC Lead/, 'two running → at cap');
  const provisioning = concurrencyGuard(CAP2, busyMembers('running', 'provisioning'));
  assert.match(provisioning(execFor('spawn_teammate', SPAWN)) ?? '', /Deep PTC Lead/,
    'a provisioning teammate already holds a slot');
  const oneProvisioning = concurrencyGuard(CAP2, busyMembers('provisioning', 'idle'));
  assert.equal(oneProvisioning(execFor('spawn_teammate', SPAWN)), undefined, 'one of two slots used → allow');
});

test('concurrency: current hosts spawn teammates with subagent, not spawn_teammate', () => {
  // The cap used to gate only spawn_teammate, a tool the host removed when Team
  // moved onto ordinary subagents - so the user's "at most two" never fired.
  const guard = concurrencyGuard(CAP2, busyMembers('running', 'running'));
  assert.match(guard(execFor('subagent', { description: 'x', prompt: 'go' })) ?? '', /Deep PTC Lead/);
  const forked = concurrencyGuard(CAP2, busyMembers('running', 'running'));
  assert.match(forked(execFor('subagent_fork', { description: 'x', prompt: 'go' })) ?? '', /Deep PTC Lead/);
});

test('concurrency: strict denies at cap, names busy members; identical retry passes once', () => {
  const guard = concurrencyGuard(CAP2, busyMembers('running', 'running', 'idle'));
  const exec = execFor('spawn_teammate', SPAWN);
  const denial = guard(exec);
  assert.match(denial ?? '', /Deep PTC Lead/);
  assert.match(denial ?? '', /2\/2/);
  assert.match(denial ?? '', /mate-0/);
  assert.match(denial ?? '', /mate-1/);
  assert.ok(!denial.includes('mate-2'), 'inactive member must not be listed as busy');
  assert.equal(guard(exec), undefined, 'exact retry is the escape hatch: allowed once');
  assert.match(guard(exec) ?? '', /Deep PTC Lead/, 'third identical attempt denied again');
});

test('concurrency: advise never denies but files the ⚠ alert', () => {
  const alerts = [];
  const guard = concurrencyGuard(CAP2_ADVISE, busyMembers('running', 'running'), () => 'zh',
    (agent, line) => alerts.push([agent.id, line]));
  assert.equal(guard(execFor('spawn_teammate', SPAWN)), undefined);
  assert.equal(alerts.length, 1);
  assert.match(alerts[0][1], /⚠ 并发：干活中队友 2\/2/);
});

test('concurrency: non-spawn tools and unknown roster are untouched', () => {
  const guard = concurrencyGuard(CAP2, busyMembers('running', 'running'));
  assert.equal(guard(execFor('write', WRITE)), undefined);
  assert.equal(guard(execFor('ops_bash', { command: 'ls' })), undefined);
  const blind = concurrencyGuard(CAP2, () => undefined);
  assert.equal(blind(execFor('spawn_teammate', SPAWN)), undefined, 'no live roster → never block blind');
  const throwing = concurrencyGuard(CAP2, () => { throw new Error('service down'); });
  assert.equal(throwing(execFor('spawn_teammate', SPAWN)), undefined, 'fault isolation: allow');
});

test('concurrency: cap unset defaults to 2; a different spawn still gets its own denial', () => {
  const guard = concurrencyGuard(CAP_UNSET, busyMembers('running', 'running'));
  const a = execFor('spawn_teammate', SPAWN);
  assert.match(guard(a) ?? '', /Deep PTC Lead/);
  const b = execFor('spawn_teammate', { ...SPAWN, name: 'mate-other' });
  assert.match(guard(b) ?? '', /Deep PTC Lead/, 'spawn B is judged on its own call');
});

// A real session issued six subagents inside one step (8 ms apart) under a cap of
// three and the guard stayed silent: every call read a roster where none of the
// new teammates had registered yet, so the count was zero each time. The cap
// therefore has to remember the calls it has already allowed, and release each
// booking once the roster grows by that much (or once it goes stale).
test('concurrency: a burst inside one step still stops at the cap', () => {
  const guard = concurrencyGuard({ leadMode: 'strict', maxConcurrentTeammates: 3 }, () => [], () => 'zh');
  const spawn = i => ({ agent: { id: 'lead-burst' }, name: 'subagent', turn: 30, arguments: { description: `mate-${i}`, prompt: 'go' } });
  const verdicts = [0, 1, 2, 3, 4, 5].map(i => guard(spawn(i)));
  assert.equal(verdicts.slice(0, 3).filter(v => v === undefined).length, 3, 'first three take the slots');
  assert.equal(verdicts.slice(3).filter(v => v !== undefined).length, 3, 'the rest are denied');
  assert.match(verdicts[3], /3\/3/);
  assert.match(verdicts[3], /刚派出/, 'the denial explains the bookings the roster cannot show yet');
});

test('concurrency: bookings are released when the roster catches up', () => {
  let roster = [];
  const guard = concurrencyGuard({ leadMode: 'strict', maxConcurrentTeammates: 2 }, () => roster, () => 'zh');
  const spawn = i => ({ agent: { id: 'lead-catchup' }, name: 'subagent', turn: 5, arguments: { description: `mate-${i}`, prompt: 'go' } });
  assert.equal(guard(spawn(0)), undefined);
  assert.equal(guard(spawn(1)), undefined);
  assert.match(guard(spawn(2)) ?? '', /2\/2/, 'cap reached on bookings alone');
  roster = [{ name: 'mate-0', status: 'running' }, { name: 'mate-1', status: 'running' }];
  assert.match(guard(spawn(3)) ?? '', /2\/2/, 'still at the cap, now from the live roster');
  roster = [{ name: 'mate-0', status: 'running' }, { name: 'mate-1', status: 'idle' }];
  assert.equal(guard(spawn(4)), undefined, 'one finished → the next spawn is allowed');
});

test('concurrency: a booking that never materialises goes stale', () => {
  const guard = concurrencyGuard({ leadMode: 'strict', maxConcurrentTeammates: 1 }, () => [], () => 'zh');
  const spawn = i => ({ agent: { id: 'lead-stale' }, name: 'subagent', turn: 9, arguments: { description: `mate-${i}`, prompt: 'go' } });
  assert.equal(guard(spawn(0)), undefined);
  assert.match(guard(spawn(1)) ?? '', /1\/1/);
  const realNow = Date.now;
  Date.now = () => realNow() + 60_000;
  try {
    assert.equal(guard(spawn(2)), undefined, 'the abandoned booking expired instead of blocking forever');
  } finally {
    Date.now = realNow;
  }
});

test('concurrency: an override takes a slot too, so it cannot be used to bypass the cap', () => {
  const guard = concurrencyGuard({ leadMode: 'strict', maxConcurrentTeammates: 1 }, () => [], () => 'zh');
  const exec = { agent: { id: 'lead-slot' }, name: 'subagent', turn: 1, arguments: { description: 'x', prompt: 'go' } };
  assert.equal(guard(exec), undefined, 'first spawn allowed');
  assert.match(guard(exec) ?? '', /1\/1/, 'identical retry denied once');
  assert.equal(guard(exec), undefined, 'the documented override passes');
  assert.match(guard(exec) ?? '', /1\/1/, 'but the next one is denied again: the override held a slot');
});

// Waking an idle teammate opens a new turn: it is a new concurrent teammate with
// no spawn call anywhere. Observed bypass: two send_message wakes took a team from
// 2 busy to 4 busy, and a spawn was then allowed on top for 5.
test('concurrency: waking an idle teammate takes a slot too', () => {
  const guard = concurrencyGuard(CAP2, busyMembers('running', 'running', 'idle'));
  const wake = execFor('send_message', { agent: 'mate-2', message: 'go' });
  const denial = guard(wake);
  assert.match(denial ?? '', /Deep PTC Lead/);
  assert.match(denial ?? '', /叫醒 mate-2/, 'the denial names what the wake would add');
  assert.match(denial ?? '', /2\/2/);
});

test('concurrency: steering a teammate that is already running is never a wake', () => {
  const guard = concurrencyGuard(CAP2, busyMembers('running', 'running'));
  assert.equal(guard(execFor('send_message', { agent: 'mate-0', message: 'hurry' })), undefined);
});

test('concurrency: a wake of a teammate the live tree dropped still takes a slot', () => {
  // Observed bypass: the host disposes a continuable child when it settles, so an
  // idle teammate leaves agents.list(). A send_message to it resumes the child and
  // opens a new turn - a new concurrent worker - but with an empty live roster the
  // guard could not resolve the name and read it as "not a teammate". One session
  // did this 53 times and ran four children at once under a cap of two.
  const known = () => ['apk-analyst', 'live-verifier', 'player-builder'];
  const first = concurrencyGuard(CAP2, () => [], () => 'zh', () => {}, known);
  assert.equal(first(execFor('send_message', { agent: 'apk-analyst', message: 'go' })), undefined,
    'first wake takes the first slot');
  // The woken child is now running, which the next call sees.
  let roster = [{ name: 'apk-analyst', status: 'running' }];
  const second = concurrencyGuard(CAP2, () => roster, () => 'zh', () => {}, known);
  assert.equal(second(execFor('send_message', { agent: 'live-verifier', message: 'go' })), undefined,
    'second wake takes the second slot');
  roster = [{ name: 'apk-analyst', status: 'running' }, { name: 'live-verifier', status: 'running' }];
  const third = concurrencyGuard(CAP2, () => roster, () => 'zh', () => {}, known);
  const denial = third(execFor('send_message', { agent: 'player-builder', message: 'go' }));
  assert.match(denial ?? '', /Deep PTC Lead/, 'third wake is denied at the cap');
  assert.match(denial ?? '', /player-builder/);
});

test('concurrency: a burst of wakes cannot walk past the cap either', () => {
  // Same step, empty live roster, three wakes issued back to back.
  const known = () => ['a', 'b', 'c'];
  const guard = concurrencyGuard(CAP2, () => [], () => 'zh', () => {}, known);
  assert.equal(guard(execFor('send_message', { agent: 'a', message: 'go' })), undefined);
  assert.equal(guard(execFor('send_message', { agent: 'b', message: 'go' })), undefined);
  assert.match(guard(execFor('send_message', { agent: 'c', message: 'go' })) ?? '', /Deep PTC Lead/,
    'the third wake in one step is booked out');
});

test('concurrency: entering a workflow run is gated like a spawn', () => {
  // A workflow script calls agent() repeatedly with the caller as parent, so the
  // tool fans out even though it names no teammate. At the cap it must not start.
  const roster = () => [{ name: 'a', status: 'running' }, { name: 'b', status: 'running' }];
  const guard = concurrencyGuard(CAP2, roster, () => 'zh', () => {});
  assert.match(guard(execFor('workflow', { script: 'return 1', meta: { name: 'x', description: 'y' } })) ?? '',
    /Deep PTC Lead/);
  // Below the cap the same call is allowed.
  const room = concurrencyGuard(CAP2, () => [{ name: 'a', status: 'running' }], () => 'zh', () => {});
  assert.equal(room(execFor('workflow', { script: 'return 1', meta: { name: 'x', description: 'y' } })), undefined);
});

test('concurrency: a name nobody ever saw is still not a teammate', () => {
  const guard = concurrencyGuard(CAP2, () => [], () => 'zh', () => {}, () => ['apk-analyst']);
  assert.equal(guard(execFor('send_message', { agent: 'stranger', message: 'hi' })), undefined,
    'an unknown name behaves exactly as before: allow, the send itself fails');
});




test('concurrency: a send to someone outside the team is not a wake', () => {
  const guard = concurrencyGuard(CAP2, busyMembers('running', 'running'));
  assert.equal(guard(execFor('send_message', { agent: 'somebody-else', message: 'hi' })), undefined);
  assert.equal(guard(execFor('send_message', {})), undefined, 'no recipient field at all');
});

test('concurrency: the override has to be taken right away, not minutes later', () => {
  // The cap is held by a live roster here, not by a booking: a booking expires on
  // its own after 45 s, which would refill the slot and hide the window under test.
  const guard = concurrencyGuard({ leadMode: 'strict', maxConcurrentTeammates: 1 }, busyMembers('running'), () => 'zh');
  const exec = { agent: { id: 'lead-late' }, name: 'subagent', turn: 2, arguments: { description: 'x', prompt: 'go' } };
  assert.match(guard(exec) ?? '', /1\/1/, 'at the cap from the live roster');
  const realNow = Date.now;
  Date.now = () => realNow() + 120_000; // two minutes later: the human moment has passed
  try {
    assert.match(guard(exec) ?? '', /1\/1/, 'a late byte-identical retry is denied, not waved through');
  } finally {
    Date.now = realNow;
  }
});

test('concurrency: the override is good once, then it waits out its cooldown', () => {
  const guard = concurrencyGuard({ leadMode: 'strict', maxConcurrentTeammates: 1 }, busyMembers('running'), () => 'zh');
  const first = { agent: { id: 'lead-cool' }, name: 'subagent', turn: 3, arguments: { description: 'a', prompt: 'go' } };
  assert.match(guard(first) ?? '', /1\/1/, 'at the cap: denied');
  assert.equal(guard(first), undefined, 'the documented override passes within the window');
  const second = { agent: { id: 'lead-cool' }, name: 'subagent', turn: 3, arguments: { description: 'b', prompt: 'go' } };
  assert.match(guard(second) ?? '', /1\/1/, 'cooldown: no second override inside five minutes');
});






// ---- §4/§5 the personal todo list is not a task board -------------------------------

test('false completion ignores todo rows it cannot verify through team tools', () => {
  // Live failure this pins: a session without Agent Teams has no team_task_* tool at
  // all, so a pending todo row made "complete the goal" impossible to satisfy.
  const state = ledgerState({
    board: [
      { id: 'todo:0', status: 'pending' },
      { id: 'todo:1', status: 'in_progress' },
    ],
  });
  const guard = leadFalseCompletionGuard(STRICT, ledgerOfWith(state));
  assert.equal(guard(execFor('update_goal', { action: 'complete' })), undefined, 'a todo-only plan is a solo goal');
  // A real board row still holds the goal open.
  const mixed = ledgerState({ board: [{ id: 'todo:0', status: 'pending' }, { id: 'task-1', status: 'pending' }] });
  assert.match(leadFalseCompletionGuard(STRICT, ledgerOfWith(mixed))(execFor('update_goal', { action: 'complete' })) ?? '', /pending 1/);
});

test('nextActionFor ignores the personal list entirely', () => {
  const todos = [{ id: 'todo:0', status: 'pending', blockedBy: [] }, { id: 'todo:1', status: 'pending', blockedBy: [] }];
  const advice = nextActionFor({ board: todos, members: [] });
  assert.ok(!advice.includes('todo:'));
  assert.ok(!advice.includes('ready'), 'no ready-task advice for rows nothing can claim');
});
