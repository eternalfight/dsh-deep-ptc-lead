// Dispatch radar behaviour table (docs/LEAD-CONTRACT.md §7, task-5).
import assert from 'node:assert/strict';
import test from 'node:test';

import { installLeadRadar } from '../lib/lead/radar.mjs';
import { blankLeadState } from '../lib/lead/ledger.mjs';

function fakeLedger(state) {
  const writes = { count: 0 };
  return {
    writes,
    view: () => state,
    mutate(_session, updater) {
      const next = structuredClone(state);
      updater(next);
      Object.assign(state, next);
      writes.count += 1;
    },
  };
}

function fakeRuntime({ isLeadMember = true, preset = 'deep-ptc', members = [], tasks = [], teamEnabled = true } = {}) {
  const handlers = new Map();
  const warnings = [];
  // Live host shape: a lead is the root of its own subagent tree; teammates are
  // ordinary descendants carrying parentSession + origin 'subagent'.
  const session = {
    id: 'session',
    header: {
      ...preset ? { agentPreset: preset } : {},
      ...isLeadMember ? {} : { parentSession: 'session-root', origin: 'subagent' },
    },
  };
  const agent = { id: session.id, session };
  // Read through to the mutable fixtures: the tests flip a member's status
  // between scans to prove the radar line clears.
  const liveMembers = members.map((m, i) => ({
    id: `member-${i}`,
    get status() { return m.status; },
    session: { id: `member-${i}`, header: { parentSession: session.id, origin: 'subagent' } },
  }));
  const ctx = {
    logger: { warn: (...args) => warnings.push(args) },
    effect(register) { const dispose = register(); return () => dispose?.(); },
    on(event, handler) { handlers.set(event, handler); return () => handlers.delete(event); },
    get(name) {
      if (name === 'subagents') {
        return {
          rootOf: candidate => (candidate?.session?.header?.parentSession
            ? { id: session.id, session: { id: session.id, header: {} } }
            : candidate),
          namesOf: candidate => ({ self: candidate?.session?.header?.parentSession
            ? (members.find((_, i) => `member-${i}` === candidate.id)?.name ?? candidate.id)
            : 'lead' }),
        };
      }
      if (name === 'agents') return { list: () => [agent, ...liveMembers] };
      if (name === 'agentTeams') return { isEnabled: () => teamEnabled, listTasks: () => tasks };
      return undefined;
    },
  };
  const step = async () => {
    let nextCalls = 0;
    await handlers.get('agent/pre-step')({ agent: { session } }, () => { nextCalls += 1; });
    return nextCalls;
  };
  return { ctx, session, warnings, step };
}

const leadState = () => blankLeadState({ agentPreset: 'deep-ptc' });
const radarLines = state => (state.alerts ?? []).filter(line => line.startsWith('📡 '));

test('installLeadRadar stays fully inert when leadMode is off', () => {
  const state = leadState();
  const ledger = fakeLedger(state);
  const runtime = fakeRuntime();
  const radar = installLeadRadar(runtime.ctx, ledger, { leadMode: 'off' });
  radar.scan({ session: runtime.session });
  assert.equal(ledger.writes.count, 0);
});

test('first scan records a baseline without nagging', () => {
  const state = leadState();
  state.board = [{ id: 'task-1', subject: '', status: 'completed', owner: 'w1', writeScopes: [], blockedBy: [] }];
  const ledger = fakeLedger(state);
  const runtime = fakeRuntime({ tasks: state.board });
  const radar = installLeadRadar(runtime.ctx, ledger, {});
  radar.scan({ session: runtime.session });
  assert.deepEqual(radarLines(state), []);
});

test('a task flipping to completed appends a next-action line that expires after the lead moves', () => {
  const state = leadState();
  state.board = [
    { id: 'task-1', subject: '', status: 'in_progress', owner: 'w1', writeScopes: [], blockedBy: [] },
    { id: 'task-2', subject: '', status: 'pending', owner: null, writeScopes: [], blockedBy: [] },
  ];
  const ledger = fakeLedger(state);
  const runtime = fakeRuntime({ tasks: state.board });
  const radar = installLeadRadar(runtime.ctx, ledger, {});
  radar.scan({ session: runtime.session }); // baseline: nothing completed yet
  state.board[0].status = 'completed';
  radar.scan({ session: runtime.session });
  const lines = radarLines(state);
  assert.equal(lines.length, 1, 'completion nags exactly once');
  assert.match(lines[0], /task-1 已完成——下一步/);
  assert.match(lines[0], /task-2/, 'nextActionFor points at the ready task');
  radar.scan({ session: runtime.session });
  assert.equal(radarLines(state).length, 1, 'idempotent while the situation stands');
  state.turn = 5;
  radar.scan({ session: runtime.session });
  state.turn = 7;
  radar.scan({ session: runtime.session });
  assert.deepEqual(radarLines(state), [], 'the lead moved on; the radar clears its line');
});

test('an idle member with a ready task gets named, and the line clears when either changes', () => {
  const state = leadState();
  const ledger = fakeLedger(state);
  const members = [{ name: 'w1', status: 'inactive', lastSeenAt: Date.now() }];
  const tasks = [{ id: 'task-7', subject: '', status: 'pending', owner: null, blockedBy: [] }];
  const runtime = fakeRuntime({ members, tasks });
  const radar = installLeadRadar(runtime.ctx, ledger, {});
  radar.scan({ session: runtime.session });
  const lines = radarLines(state);
  assert.equal(lines.length, 1);
  assert.match(lines[0], /w1 空闲/);
  assert.match(lines[0], /task-7 待认领/);
  members[0].status = 'running';
  radar.scan({ session: runtime.session });
  assert.deepEqual(radarLines(state), []);
});

test('a todo list with no board and no roster is called out as planning without delegating', () => {
  const state = leadState();
  state.board = [
    { id: 'todo:0', subject: 'a', status: 'pending', owner: null, writeScopes: [], blockedBy: [] },
    { id: 'todo:1', subject: 'b', status: 'in_progress', owner: null, writeScopes: [], blockedBy: [] },
    { id: 'todo:2', subject: 'c', status: 'pending', owner: null, writeScopes: [], blockedBy: [] },
  ];
  const ledger = fakeLedger(state);
  const runtime = fakeRuntime({ members: [], tasks: [] }); // live empty -> ledger fallback
  const radar = installLeadRadar(runtime.ctx, ledger, {});
  radar.scan({ session: runtime.session });
  assert.match(radarLines(state)[0] ?? '', /3 项待办却没有任务板/);
  state.roster = [{ name: 'w1', status: 'running', lastSeenAt: Date.now() }];
  radar.scan({ session: runtime.session });
  assert.deepEqual(radarLines(state), [], 'a staffed team is already delegating');
});

test('foreign alert lines survive the radar merge and the cap', () => {
  const state = leadState();
  state.alerts = ['⚠ job j1 卡住', '⚠ 单干连击 5 次：先分发再继续', 'x1', 'x2'];
  const ledger = fakeLedger(state);
  const members = [{ name: 'w1', status: 'idle', lastSeenAt: Date.now() }];
  const tasks = [{ id: 'task-7', subject: '', status: 'pending', owner: null, blockedBy: [] }];
  const runtime = fakeRuntime({ members, tasks });
  const radar = installLeadRadar(runtime.ctx, ledger, {});
  radar.scan({ session: runtime.session });
  assert.equal(state.alerts.length, 4, 'cap stays 4');
  assert.equal(state.alerts[0], '⚠ job j1 卡住', 'foreign lines keep their order in front');
  assert.equal(radarLines(state).length, 1);
});

test('the radar only watches lead deep-ptc agents on pre-step', async () => {
  for (const variant of [{ isLeadMember: false }, { preset: null }]) {
    const state = leadState();
    const ledger = fakeLedger(state);
    const runtime = fakeRuntime({ ...variant,
      members: [{ name: 'w1', status: 'inactive', lastSeenAt: Date.now() }],
      tasks: [{ id: 'task-7', subject: '', status: 'pending', owner: null, blockedBy: [] }] });
    installLeadRadar(runtime.ctx, ledger, {});
    assert.equal(await runtime.step(), 1, 'pre-step always proceeds');
    assert.equal(ledger.writes.count, 0, 'no scan for non-lead or non deep-ptc sessions');
  }
});

test('a throwing scan is logged and the step still proceeds', async () => {
  const runtime = fakeRuntime();
  const ledger = { view: () => { throw new Error('boom'); }, mutate() {} };
  installLeadRadar(runtime.ctx, ledger, {});
  assert.equal(await runtime.step(), 1);
  assert.equal(runtime.warnings.length, 1);
  assert.match(runtime.warnings[0][0], /lead radar skipped/u);
});

test('planning advice stops naming team_task_create where Team mode is off', () => {
  // The host registers team_task_* only while Agent Teams is enabled for the session,
  // so with it off the line would point at a tool the model cannot call — exactly the
  // "no team claim tool in this session" loop a live run got stuck in.
  const state = leadState();
  state.board = [
    { id: 'todo:0', subject: 'a', status: 'pending', owner: null, writeScopes: [], blockedBy: [] },
    { id: 'todo:1', subject: 'b', status: 'pending', owner: null, writeScopes: [], blockedBy: [] },
    { id: 'todo:2', subject: 'c', status: 'pending', owner: null, writeScopes: [], blockedBy: [] },
  ];
  const ledger = fakeLedger(state);
  const runtime = fakeRuntime({ members: [], tasks: [], teamEnabled: false });
  const radar = installLeadRadar(runtime.ctx, ledger, {});
  radar.scan({ session: runtime.session });
  assert.deepEqual(radarLines(state), [], 'no advice naming a tool that is not registered');
});

test('a todo row is never offered as a claimable task to an idle member', () => {
  const state = leadState();
  state.board = [{ id: 'todo:0', subject: 'a', status: 'pending', owner: null, writeScopes: [], blockedBy: [] }];
  const ledger = fakeLedger(state);
  const runtime = fakeRuntime({ members: [{ name: 'w1', status: 'inactive' }], tasks: [] });
  const radar = installLeadRadar(runtime.ctx, ledger, {});
  radar.scan({ session: runtime.session });
  assert.deepEqual(radarLines(state), [], 'a personal todo cannot be handed to a teammate');
});
