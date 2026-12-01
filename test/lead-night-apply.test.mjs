// Applies the night shift layer against a fake host context.
//
// The contract tests (test/lead-night.test.mjs) pin the fold and the budgets. This one pins
// that install() completes against the documented host surfaces and that the tool actually
// refuses the two things that would make "unattended" a lie: starting without the user's
// words in this turn, and starting without a checklist anyone could check.
import test from 'node:test';
import assert from 'node:assert/strict';

import { install, NIGHT_KEY, NIGHT_TOOL } from '../lib/lead/night.mjs';

function fakeContext({ state } = {}) {
  const tools = [];
  const listeners = new Map();
  const warnings = [];
  const effects = [];
  let current = state;
  const ctx = {
    logger: { warn: (...args) => warnings.push(String(args[0])), info: () => {} },
    get(key) {
      if (key === 'agentPresets') return { presetForSession: () => 'deep-ptc' };
      if (key === 'systemPrompt') return { context: () => {} };
      if (key === 'commands') return { register: () => {} };
      if (key === 'goals') return undefined;
      return undefined;
    },
    effect(fn) { const dispose = fn(); effects.push(dispose); return () => {}; },
    on(event, listener) {
      if (!listeners.has(event)) listeners.set(event, []);
      listeners.get(event).push(listener);
      return () => {};
    },
    tools: { register: definition => { tools.push(definition); return () => {}; } },
    sessionProjections: {
      register: async definition => ({
        key: definition.key,
        stateOf: () => current ?? definition.init({ agentPreset: 'deep-ptc' }),
        dispose: () => {},
      }),
    },
  };
  return { ctx, tools, listeners, warnings, effects };
}

const appended = [];
const records = async () => async (session_, event, record) => { appended.push({ event, record }); };
const session = () => ({ header: { agentPreset: 'deep-ptc' }, id: 's1' });
const agent = () => ({ id: 'lead', session: session() });

test('the layer installs a projection, a tool, the contract and the budget check', async () => {
  const f = fakeContext();
  await install(f.ctx, records, { config: { night: {} }, isLead: () => true });
  assert.equal(f.tools.length, 1, 'the deep_night tool is registered');
  assert.equal(f.tools[0].name, NIGHT_TOOL);
  assert.ok(f.listeners.get('agent/pre-step')?.length === 1, 'the budget check sits in front of every step');
  assert.deepEqual(f.warnings, [], 'nothing failed while mounting');
});

test('a shift cannot start in a turn where the user did not speak', async () => {
  // turnStartedAt is later than lastUserAt: this turn was opened by the goal driver, not the user.
  const f = fakeContext({ state: { v: 1, phase: 'off', lastUserAt: 1000, turnStartedAt: 2000 } });
  await install(f.ctx, records, { config: { night: {} }, isLead: () => true });
  const tool = f.tools[0];
  await assert.rejects(
    () => tool.execute({ action: 'start', objective: '把测试补齐', checklist: [{ text: 'x 能跑通' }] }, { agent: agent() }),
    /夜班只能由用户这句话触发/u,
  );
});

test('a shift cannot start without a checklist, and a disabled shift refuses outright', async () => {
  const state = { v: 1, phase: 'off', lastUserAt: 2000, turnStartedAt: 2000 };
  const f = fakeContext({ state });
  await install(f.ctx, records, { config: { night: {} }, isLead: () => true });
  await assert.rejects(
    () => f.tools[0].execute({ action: 'start', objective: '把测试补齐', checklist: [] }, { agent: agent() }),
    /checklist/u,
  );

  const off = fakeContext({ state });
  await install(off.ctx, records, { config: { night: { enabled: false } }, isLead: () => true });
  await assert.rejects(
    () => off.tools[0].execute({ action: 'start', objective: 'x', checklist: [{ text: 'y' }] }, { agent: agent() }),
    /设置里关掉/u,
  );
});

test('the tool is refused outside a lead session', async () => {
  const f = fakeContext({ state: { v: 1, phase: 'off', lastUserAt: 2000, turnStartedAt: 2000 } });
  await install(f.ctx, records, { config: { night: {} }, isLead: () => false });
  await assert.rejects(
    () => f.tools[0].execute({ action: 'status' }, { agent: agent() }),
    /主控/u,
  );
});

test('the pre-step check closes an over-budget shift and tells the model why', async () => {
  const over = {
    v: 1, phase: 'running', startedAt: 1000, endsAt: 2000, maxHours: 8, maxRounds: 60,
    idleRounds: 3, repeatErrors: 3, progressAt: 1000, turnStartedAt: 1000, lastUserAt: 1000,
    goalRounds: 1, lastRoundStartAt: 1000, zeroStreak: 0, runs: 1,
    checklist: [{ id: 'c1', text: '把测试补齐', done: false }], decisions: [], errors: [],
  };
  const f = fakeContext({ state: over });
  await install(f.ctx, records, { config: { night: {} }, isLead: () => true });
  const listener = f.listeners.get('agent/pre-step')[0];
  const decision = await listener({ agent: agent() }, async () => ({ kind: 'enter', messages: [{ role: 'user', content: [{ type: 'text', text: '继续' }] }] }));
  assert.equal(decision.kind, 'enter');
  assert.match(String(decision.messages[0].content[0].text), /守夜替你收工了/u, 'the shift closes itself before the step runs');
});

test('the projection is keyed so a refold reproduces the shift', async () => {
  const f = fakeContext();
  let definition;
  f.ctx.sessionProjections.register = async registered => {
    definition = registered;
    return { key: registered.key, stateOf: () => registered.init({}), dispose: () => {} };
  };
  await install(f.ctx, records, { config: { night: {} }, isLead: () => true });
  assert.equal(definition.key, NIGHT_KEY);
  assert.equal(definition.stateVersion, 1);
  assert.equal(definition.init({}).phase, 'off');
});
