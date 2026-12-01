// task-3 watchdog tests: state-machine driven through the exported tick().
// Fake ledger mimics registerLeadLedger's handle: view returns the stored
// state; mutate clones (like cloneState) and stores, so watchdog bookkeeping
// behaves exactly as against the real projection.
import test from 'node:test';
import assert from 'node:assert/strict';
import { installLeadWatchdog } from '../lib/lead/watchdog.mjs';

let clock = 1_000_000; // arbitrary fixed epoch; every test moves it manually

function makeLedger(state) {
  const clone = value => structuredClone(value);
  return {
    state,
    view: () => state,
    mutate(_session, updater) {
      const next = clone(state);
      updater(next);
      Object.assign(state, next);
      return state;
    },
  };
}

function makeCtx(ledger, { isLead = true, agents = 1, schedule } = {}) {
  // Live host shape: identity comes from the subagent tree, not from a Team
  // membership API (which no longer exists). A lead is a root session; a
  // teammate is a descendant carrying parentSession + origin 'subagent'.
  const leadSession = {
    id: 'session-lead',
    header: isLead ? { agentPreset: 'deep-ptc' } : { agentPreset: 'deep-ptc', parentSession: 'session-root', origin: 'subagent' },
  };
  const session = leadSession;
  const leadAgent = { id: 'agent-lead', session: leadSession, status: 'running' };
  const peerAgent = {
    id: 'agent-peer',
    session: { id: 'session-peer', header: { agentPreset: 'deep-ptc', parentSession: 'session-root', origin: 'subagent' } },
    status: 'running',
  };
  const list = [peerAgent, leadAgent].slice(0, agents + 1);
  return {
    session,
    leadAgent,
    get: key => {
      if (key === 'agents') return { list: () => list };
      if (key === 'subagents') {
        return {
          rootOf: candidate => (candidate?.session?.header?.parentSession
            ? { id: 'session-root', session: { id: 'session-root', header: {} } }
            : candidate),
          namesOf: candidate => ({ self: candidate?.id === 'agent-lead' ? 'lead' : 'peer' }),
        };
      }
      if (key === 'agentTeams') return { isEnabled: () => true };
      if (key === 'schedule') return schedule;
      return undefined;
    },
    on: () => () => {},
    effect: () => {},
    logger: { warn: () => {} },
  };
}

// Fake host ScheduleService: records create/edit calls, resolves with a
// sequential task id, mirroring the non-Remote create(request, actorSessionId).
function makeSchedule() {
  return {
    created: [],
    edits: [],
    create(request, actorSessionId) {
      this.created.push({ request, actor: actorSessionId });
      return Promise.resolve({ id: `sch-${this.created.length}` });
    },
    edit(request) {
      this.edits.push(request);
      return Promise.resolve({ deleted: true });
    },
  };
}

function baseState(overrides = {}) {
  return {
    v: 1, leadSession: true, turn: 1,
    objective: { text: '把 Lead 模式做完并测试全绿', status: 'active' },
    roster: [], board: [], jobs: [],
    directWork: { count: 0, overrides: 0, turn: 1, files: [] },
    nudges: {}, alerts: [], seen: [], lastTaskGetAt: null,
    ...overrides,
  };
}

function setup(stateOverrides, ctxOpts) {
  // NOTE: overrides in the caller are evaluated BEFORE this runs - every test
  // must pin `clock` itself before building them. No reset here.
  const state = baseState(stateOverrides);
  const ledger = makeLedger(state);
  const ctx = makeCtx(ledger, ctxOpts);
  const wd = installLeadWatchdog(ctx, ledger, {
    leadMode: 'advise', stallMinutes: 5, idleNudgeMinutes: 2,
    checkIntervalMs: 0, // never actually fires inside a test tick budget
    now: () => clock,
  });
  return { state, ledger, ctx, wd };
}

test('stall: running job silent past stallMinutes warns once', () => {
  clock = 1_000_000;
  const { state, wd } = setup({
    jobs: [{ id: 'bash-1', kind: 'bash', purpose: 'npm install', startedAt: clock - 10 * 60_000, status: 'running', lastActedAt: clock - 10 * 60_000 }],
  });
  clock += 1; // keep lastActivityAt fresh so idle never fires here
  state.turn += 1;
  wd.tick();
  const stallLines = state.alerts.filter(line => line.startsWith('⚠ job bash-1'));
  assert.equal(stallLines.length, 1);
  assert.match(stallLines[0], /npm install.*10 分钟.*readAt/s);
  assert.ok(state.nudges.stalls['bash-1']);
  // second tick: not duplicated
  state.turn += 1; clock += 1;
  wd.tick();
  assert.equal(state.alerts.filter(line => line.startsWith('⚠ job bash-1')).length, 1);
});

test('stall: output growth (lastActedAt refresh) suppresses warn', () => {
  const { state, wd } = setup({
    jobs: [{ id: 'bash-1', kind: 'bash', purpose: 'build', startedAt: clock - 30 * 60_000, status: 'running', lastActedAt: clock - 1 * 60_000 }],
  });
  wd.tick();
  assert.equal(state.alerts.filter(line => line.includes('job ')).length, 0);
  assert.equal(state.nudges.stalls, undefined);
});

test('settled failed: nags until two turns pass, then clears', () => {
  const { state, wd } = setup({
    jobs: [{ id: 'bash-2', kind: 'bash', purpose: 'test', startedAt: clock - 60_000, status: 'failed', lastActedAt: clock - 60_000 }],
  });
  clock += 1; state.turn += 1;
  wd.tick();
  assert.equal(state.alerts.filter(line => /bash-2.*failed 未处置/.test(line)).length, 1);
  assert.ok(state.nudges.settled['bash-2']);
  // lead takes two turns -> cleared
  clock += 1; state.turn += 1;
  wd.tick();
  assert.equal(state.alerts.filter(line => /bash-2.*未处置/.test(line)).length, 1); // only +1: still nagging
  clock += 1; state.turn += 1;
  wd.tick();
  assert.equal(state.alerts.filter(line => /bash-2.*未处置/.test(line)).length, 0);
  assert.equal(state.nudges.settled['bash-2'], undefined);
});

test('idle roll-call: fires after idle window, re-nudges on cadence, escalates at 3rd, resets on turn', () => {
  const { state, wd } = setup(); // objective active, everything else empty
  wd.tick(); // t0: entry created, idle clock starts
  assert.equal(state.alerts.filter(line => line.includes('空闲点名')).length, 0);
  clock += 3 * 60_000; // idle beyond window; turn unchanged
  wd.tick();
  const round1 = state.alerts.find(line => line.includes('空闲点名'));
  assert.ok(round1 && round1.startsWith('⚠ 空闲点名（第 1/3）'));
  // no re-nudge inside the cadence
  clock += 60_000;
  wd.tick();
  assert.equal(state.alerts.filter(line => line.includes('空闲点名')).length, 1);
  assert.equal(state.alerts.find(line => line.includes('空闲点名')).includes('第 1/3'), true);
  // second nudge
  clock += 3 * 60_000;
  wd.tick();
  assert.equal(state.alerts.find(line => line.includes('空闲点名')).includes('第 2/3'), true);
  // third: escalation with double mark
  clock += 3 * 60_000;
  wd.tick();
  assert.equal(state.alerts.find(line => line.includes('空闲点名')).startsWith('⚠⚠ 空闲点名'), true);
  assert.equal(state.nudges.escalated, true);
  // lead finally moves -> counter resets, alert gone
  clock += 1; state.turn += 1;
  wd.tick();
  assert.equal(state.alerts.filter(line => line.includes('空闲点名')).length, 0);
  assert.equal(state.nudges.idleWarnedAt, undefined);
});

test('idle suppressed by each wake source: running job / in-progress task / fresh teammate / pending ask / closed objective', () => {
  // Builders (not literals): each iteration's overrides must be relative to
  // the clock at that iteration - the loop advances clock per variant.
  const variants = [
    () => ({ jobs: [{ id: 'j', kind: 'bash', purpose: 'x', startedAt: clock, status: 'running', lastActedAt: clock }] }),
    () => ({ board: [{ id: 'task-9', subject: 'w', status: 'in_progress', owner: 'core-builder', writeScopes: [], blockedBy: [] }] }),
    () => ({ roster: [{ name: 'core-builder', status: 'inactive', lastSeenAt: clock - 30_000 }] }), // fresh (<2*idle)
    () => ({ roster: [{ name: 'core-builder', status: 'asking', lastSeenAt: clock - 60 * 60_000 }] }), // pending ask (stale ok)
    () => ({ objective: { text: 'done', status: 'complete' } }),
  ];
  for (const [i, build] of variants.entries()) {
    const { state, wd } = setup(build());
    wd.tick();
    clock += 3 * 60_000;
    wd.tick();
    assert.equal(state.alerts.filter(line => line.includes('空闲点名')).length, 0, `variant ${i} should suppress idle nudge`);
  }
});

test('leadMode off is inert', () => {
  clock = 1_000_000;
  const state = baseState();
  const ledger = makeLedger(state);
  const ctx = makeCtx(ledger);
  const wd = installLeadWatchdog(ctx, ledger, { leadMode: 'off', now: () => clock });
  clock += 60 * 60_000;
  wd.tick();
  assert.deepEqual(state.alerts, []);
  assert.deepEqual(state.nudges, {});
});

test('non-lead / teamless agents never nagged', () => {
  for (const opts of [{ isLead: false }, { agents: 0 }]) {
    const { state, wd } = setup({}, opts);
    clock += 60 * 60_000;
    wd.tick();
    assert.deepEqual(state.alerts, [], JSON.stringify(opts));
  }
});

test('alert merge keeps foreign guard lines and caps at 4', () => {
  const { state, wd } = setup({
    alerts: ['⚠ 单干连击 6 次：先分发再继续'],
    jobs: [
      { id: 'b1', kind: 'bash', purpose: 'p1', startedAt: clock - 40 * 60_000, status: 'failed', lastActedAt: clock - 40 * 60_000 },
      { id: 'b2', kind: 'bash', purpose: 'p2', startedAt: clock - 30 * 60_000, status: 'killed', lastActedAt: clock - 30 * 60_000 },
      { id: 'b3', kind: 'bash', purpose: 'p3', startedAt: clock - 20 * 60_000, status: 'failed', lastActedAt: clock - 20 * 60_000 },
      { id: 'b4', kind: 'bash', purpose: 'p4', startedAt: clock - 15 * 60_000, status: 'killed', lastActedAt: clock - 15 * 60_000 },
      { id: 'b5', kind: 'bash', purpose: 'p5', startedAt: clock - 10 * 60_000, status: 'failed', lastActedAt: clock - 10 * 60_000 },
    ],
  });
  clock += 1; state.turn += 1;
  wd.tick();
  assert.ok(state.alerts.length <= 4);
  assert.ok(state.alerts.includes('⚠ 单干连击 6 次：先分发再继续'), 'foreign guard line survives');
  // re-run: watchdog lines not duplicated
  clock += 1; state.turn += 1;
  const before = state.alerts.filter(line => line.includes('未处置')).length;
  wd.tick();
  assert.equal(state.alerts.filter(line => line.includes('未处置')).length, before);
});

test('idle wake: due roll-call files a one-shot schedule delivery to the lead session', async () => {
  clock = 1_000_000;
  const schedule = makeSchedule();
  const { state, wd } = setup({}, { schedule });
  wd.tick(); // t0: entry created, idle clock starts
  clock += 3 * 60_000;
  wd.tick(); // due: nudge round 1 + wake filed
  await new Promise(resolve => setImmediate(resolve)); // create runs as a microtask
  assert.equal(schedule.created.length, 1);
  const { request, actor } = schedule.created[0];
  assert.equal(request.timing.kind, 'after');
  assert.equal(request.timing.after_seconds, 120); // idleNudgeMinutes 2 -> seconds
  assert.deepEqual(request.target, { kind: 'session', sessionId: 'session-lead' });
  assert.match(request.prompt, /【LEAD-WAKE】/);
  assert.equal(actor, 'session-lead');
  await new Promise(resolve => setImmediate(resolve)); // taskId backfill
  assert.equal(state.nudges.wake.taskId, 'sch-1');
  // not re-filed inside the cadence
  clock += 60_000;
  wd.tick();
  assert.equal(schedule.created.length, 1);
  // next due round re-arms a fresh one-shot
  clock += 3 * 60_000;
  wd.tick();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(schedule.created.length, 2);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(state.nudges.wake.taskId, 'sch-2');
});

test('idleWake off degrades to nudges only', () => {
  clock = 1_000_000;
  const schedule = makeSchedule();
  const state = baseState();
  const ledger = makeLedger(state);
  const ctx = makeCtx(ledger, { schedule });
  const wd = installLeadWatchdog(ctx, ledger, {
    leadMode: 'advise', idleNudgeMinutes: 2, idleWake: false, checkIntervalMs: 0, now: () => clock,
  });
  wd.tick();
  clock += 3 * 60_000;
  wd.tick();
  assert.equal(schedule.created.length, 0);
  assert.ok(state.alerts.some(line => line.includes('空闲点名')));
  assert.equal(state.nudges.wake, undefined);
});

test('idle wake attribution: a self-delivery turn does not reset the idle clock', async () => {
  clock = 1_000_000;
  const schedule = makeSchedule();
  const { state, wd } = setup({}, { schedule });
  wd.tick(); // t0
  clock += 180_000;
  wd.tick(); // round 1 due; wake requestedAt=1_180_000, predicted=1_300_000
  await new Promise(resolve => setImmediate(resolve));
  // the delivered prompt answers with a bare turn inside the window, no state
  // change; stay inside the nudge cadence (else the same tick re-arms wake and
  // overwrites the stamp - idle-clock non-reset is what matters there).
  state.turn += 1;
  clock = 1_270_000; // window [1_240_000, 1_420_000]
  wd.tick();
  assert.ok(state.nudges.wake.attributedAt, 'bare in-window turn attributed to the wake');
  // idle clock untouched: the roll-call keeps escalating on cadence
  clock = 1_490_000;
  wd.tick();
  assert.ok(state.alerts.some(line => line.startsWith('⚠ 空闲点名（第 2/3）')));
  clock = 1_670_000;
  wd.tick();
  assert.ok(state.alerts.some(line => line.startsWith('⚠⚠ 空闲点名（第 3/3）')));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(state.nudges.wake.taskId, 'sch-3');
  // now real work: board changes and the turn advances -> productive -> reset + delete
  state.board = [{ id: 'task-5', subject: 'w', status: 'in_progress', owner: 'core-builder', writeScopes: [], blockedBy: [] }];
  state.turn += 1;
  clock += 1;
  wd.tick();
  assert.equal(state.nudges.idleWarnedAt, undefined);
  assert.equal(state.nudges.wake, undefined);
  await new Promise(resolve => setImmediate(resolve));
  assert.ok(schedule.edits.some(entry => entry.id === 'sch-3' && entry.action === 'delete'),
    JSON.stringify(schedule.edits));
});

test('wake scheduling failure degrades to nudges with one warning', async () => {
  clock = 1_000_000;
  const warns = [];
  const schedule = {
    created: [],
    edits: [],
    create() { return Promise.reject(new Error('target session belongs to a delegated child')); },
    edit() { return Promise.resolve(); },
  };
  const state = baseState();
  const ledger = makeLedger(state);
  const ctx = makeCtx(ledger, { schedule });
  ctx.logger = { warn: (...args) => warns.push(args.join(' ')) };
  const wd = installLeadWatchdog(ctx, ledger, {
    leadMode: 'advise', idleNudgeMinutes: 2, checkIntervalMs: 0, now: () => clock,
  });
  wd.tick();
  clock += 3 * 60_000;
  wd.tick();
  await new Promise(resolve => setImmediate(resolve));
  assert.ok(state.alerts.some(line => line.includes('空闲点名')), 'nudge still lands without the wake');
  assert.equal(state.nudges.wake.taskId, undefined);
  assert.equal(warns.filter(line => line.includes('idle-wake')).length, 1);
});
