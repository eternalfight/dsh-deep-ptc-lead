// Applies the mounted lead plugin against a fake host context.
//
// The Config-schema test pins that the module IMPORTS. This one pins that
// apply() actually completes against the documented host surfaces, because a
// throw inside apply() leaves the row mounted-but-dead with nothing in the UI
// to show for it. It needs no PTC_RUNTIME_MODULES, so it runs on Windows too -
// the only other apply-level check (scripts/check-lead.mjs) does not.
import test from 'node:test';
import assert from 'node:assert/strict';
import { apply, name } from '../lib/lead/mount.mjs';

function fakeContext() {
  const guards = [];
  const listeners = new Map();
  const warnings = [];
  const infos = [];
  const registrations = [];
  const effects = [];
  // The host logger formats %s placeholders; keep that so assertions read the
  // line the user would actually see in dsh-web.log.
  const format = args => {
    let text = String(args[0] ?? '');
    for (const arg of args.slice(1)) text = text.replace('%s', String(arg));
    return text;
  };
  const ctx = {
    logger: {
      warn: (...args) => warnings.push(format(args)),
      info: (...args) => infos.push(format(args)),
    },
    get(key) {
      if (key === 'agentTeams') return {
        tryMembership: () => ({ role: 'lead', name: 'lead' }),
        listMembers: () => [{ name: 'a', status: 'running' }],
        listTasks: () => [],
      };
      if (key === 'agents') return { list: () => [], currentInitiator: () => undefined };
      if (key === 'jobs') return { list: () => [], readAt: () => ({ chunks: [], next: 0 }) };
      if (key === 'ptcRuntime') return { language: 'zh' };
      return undefined;
    },
    effect(fn) { const dispose = fn(); effects.push(dispose); return () => {}; },
    on(event, listener) {
      if (!listeners.has(event)) listeners.set(event, []);
      listeners.get(event).push(listener);
      return () => {};
    },
    tools: { guard: guard => { guards.push(guard); return () => {}; } },
    sessionProjections: {
      register: async definition => {
        registrations.push(definition);
        return {
          key: definition.key,
          stateOf: () => definition.init({ agentPreset: 'deep-ptc' }),
          dispose: () => {},
        };
      },
    },
  };
  return { ctx, guards, listeners, warnings, infos, registrations, effects };
}

test('apply() mounts the whole lead layer on a plain host context', async () => {
  const fake = fakeContext();
  const config = {
    leadMode: 'strict',
    maxDirectWrites: 5,
    maxDirectFiles: 3,
    maxOverridesPerTurn: 3,
    maxConcurrentTeammates: 2,
    idleNudgeMinutes: 2,
    stallMinutes: 5,
    falseCompletionGuard: true,
    idleWake: true,
  };

  await apply(fake.ctx, config);

  // Two projections: the ledger (the layer's spine) and the night shift. Asserted by
  // key rather than by count, so adding an optional layer that owns its own
  // projection does not read as a regression.
  const keys = fake.registrations.map(definition => definition.key);
  assert.equal(keys.filter(key => key === 'deepPtcLeadState').length, 1,
    'the lead ledger projection must be registered exactly once');
  assert.deepEqual(keys, ['deepPtcLeadState', 'deepPtcNight'],
    'every layer registers its own projection exactly once, in mount order');

  // Two guards: false-completion (always) + delegation + concurrency (leadMode on).
  assert.equal(fake.guards.length, 3, 'false-completion, delegation and concurrency guards must all mount');

  // Anchor and radar ride agent/pre-step; the persona swap rides system-prompt/assemble.
  assert.ok(fake.listeners.has('agent/pre-step'), 'the identity anchor must listen on agent/pre-step');
  assert.ok(fake.listeners.has('system-prompt/assemble'), 'the persona swap must listen on system-prompt/assemble');

  assert.deepEqual(fake.warnings.filter(line => line.includes('failed to mount')), [],
    'nothing in the layer may fail to mount on a healthy host');

  // A mount that leaves no trace is indistinguishable from no mount at all.
  assert.ok(fake.infos.some(line => line.includes('lead layer mounted') && line.includes('leadMode=strict')),
    'the mount must announce itself with the active policy');
});

test('leadMode off keeps the ledger and false-completion guard, drops the rest', async () => {
  const fake = fakeContext();
  await apply(fake.ctx, {
    leadMode: 'off',
    maxDirectWrites: 5,
    maxDirectFiles: 3,
    maxOverridesPerTurn: 3,
    maxConcurrentTeammates: 2,
    idleNudgeMinutes: 2,
    stallMinutes: 5,
    falseCompletionGuard: true,
    idleWake: true,
  });

  assert.equal(fake.registrations.filter(definition => definition.key === 'deepPtcLeadState').length, 1);
  assert.equal(fake.guards.length, 1, 'only the false-completion guard survives leadMode off');
  // The identity anchor, the radar and the night budget check all ride agent/pre-step,
  // and they are owned by three different switches: leadMode owns the first two, the
  // night shift is separately owned (like the false-completion guard) and stays on.
  // Counting the listeners is therefore exact here: one left means only the night
  // check survived. (This used to read `has(...) === false`, which passed only because
  // the night layer registered a microtask late - not because nothing was listening.)
  assert.equal(fake.listeners.get('agent/pre-step')?.length ?? 0, 1,
    'leadMode off drops the anchor and the radar; the night budget check is its own layer');
  assert.equal(fake.listeners.has('system-prompt/assemble'), false, 'no persona swap when the lead layer is off');
});

test('the mounted plugin keeps its documented identity', () => {
  assert.equal(name, 'deep-ptc-lead');
});
