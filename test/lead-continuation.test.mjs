// Auto-continuation after an output-token cut (lib/lead/continuation.mjs).
// The rule is pure (shouldContinue) and the installer is driven through a fake
// ctx that records followup() calls, so no host is needed.
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  CONTINUE_MARK, continuationText, shouldContinue, installLeadContinuation,
} from '../lib/lead/continuation.mjs';

function fakeCtx({ preset = 'deep-ptc', agent } = {}) {
  const listeners = [];
  const followed = [];
  const theAgent = agent ?? {
    id: 'agent-1',
    followup(message) { followed.push(message); },
  };
  const ctx = {
    listeners,
    followed,
    agent: theAgent,
    get: key => {
      if (key === 'agentPresets') return { presetForSession: () => preset };
      if (key === 'agents') return { get: id => (id === 'session-1' ? theAgent : undefined) };
      return undefined;
    },
    on: (name, fn) => {
      if (name === 'session/event') listeners.push(fn);
      return () => {
        const i = listeners.indexOf(fn);
        if (i >= 0) listeners.splice(i, 1);
      };
    },
    effect: fn => fn(),
    logger: { info() {}, warn() {} },
  };
  return ctx;
}

const session = { id: 'session-1', header: { agentPreset: 'deep-ptc' } };
const cut = turn => ({ type: 'turn/end', data: { turn, reason: { kind: 'max-tokens' } } });
const finished = turn => ({ type: 'turn/end', data: { turn, reason: { kind: 'completed' } } });

test('shouldContinue only fires on a max-tokens turn end below the cap', () => {
  const ok = { isEligible: () => true, countFor: () => 0, max: 3 };
  assert.equal(shouldContinue(cut(1), ok), true);
  assert.equal(shouldContinue(finished(1), ok), false);
  assert.equal(shouldContinue({ type: 'turn/start', data: { turn: 1 } }, ok), false);
  assert.equal(shouldContinue(undefined, ok), false);
  // ineligible session, exhausted budget
  assert.equal(shouldContinue(cut(1), { ...ok, isEligible: () => false }), false);
  assert.equal(shouldContinue(cut(1), { ...ok, countFor: () => 3 }), false);
});

test('a max-tokens turn end resumes the agent with one continuation message', () => {
  const ctx = fakeCtx();
  installLeadContinuation(ctx, undefined, { maxAutoContinues: 3, lang: () => 'zh' });
  ctx.listeners.forEach(fn => fn(session, cut(1)));

  assert.equal(ctx.followed.length, 1, 'exactly one continuation per cut');
  const message = ctx.followed[0];
  assert.equal(message.role, 'user');
  assert.equal(message.source.kind, 'deep-ptc-continue');
  assert.equal(message.content[0].type, 'text');
  assert.ok(message.content[0].text.includes('第 1/3 次'));
  assert.ok(Object.isFrozen(message), 'minted message is frozen like the host constructor');
});

test('a normally completed turn is left alone', () => {
  const ctx = fakeCtx();
  installLeadContinuation(ctx, undefined, {});
  ctx.listeners.forEach(fn => fn(session, finished(7)));
  assert.equal(ctx.followed.length, 0);
});

test('sessions outside this preset are never continued', () => {
  const ctx = fakeCtx({ preset: 'standard' });
  installLeadContinuation(ctx, undefined, {});
  ctx.listeners.forEach(fn => fn(session, cut(1)));
  assert.equal(ctx.followed.length, 0);
});

test('the cap stops the loop instead of spending tokens forever', () => {
  const ctx = fakeCtx();
  installLeadContinuation(ctx, undefined, { maxAutoContinues: 2 });
  for (const turn of [1, 2, 3, 4]) ctx.listeners.forEach(fn => fn(session, cut(turn)));
  assert.equal(ctx.followed.length, 2, 'capped at maxAutoContinues');
});

test('a disposed agent (followup throws) does not consume the budget', () => {
  let calls = 0;
  const flaky = {
    id: 'agent-1',
    followup() {
      calls += 1;
      if (calls === 1) throw new Error('agent was disposed');
    },
  };
  const ctx = fakeCtx({ agent: flaky });
  installLeadContinuation(ctx, undefined, { maxAutoContinues: 2 });
  ctx.listeners.forEach(fn => fn(session, cut(1))); // throws, budget restored
  ctx.listeners.forEach(fn => fn(session, cut(2))); // retried
  assert.equal(ctx.followed.length, 0, 'the fake agent records nothing itself');
  assert.equal(calls, 2, 'one failed attempt, one retry');
});

test('maxAutoContinues = 0 disables the layer', () => {
  const ctx = fakeCtx();
  installLeadContinuation(ctx, undefined, { maxAutoContinues: 0 });
  ctx.listeners.forEach(fn => fn(session, cut(1)));
  assert.equal(ctx.followed.length, 0);
});

test('continuation text carries the resume instruction in both languages', () => {
  const zh = continuationText('zh', 2, 5);
  const en = continuationText('en', 2, 5);
  assert.ok(zh.includes('接着写') && zh.includes('2/5'));
  assert.ok(en.includes('Continue') && en.includes('2/5'));
  assert.ok(!en.includes('接着写'), 'no mixed-language text');
});

test('the marker constant stays a stable prefix for logs and tests', () => {
  assert.equal(typeof CONTINUE_MARK, 'string');
  assert.ok(CONTINUE_MARK.length > 0);
});

test('installing twice does not double-send', () => {
  const ctx = fakeCtx();
  const first = installLeadContinuation(ctx, undefined, { maxAutoContinues: 3 });
  first.dispose();
  installLeadContinuation(ctx, undefined, { maxAutoContinues: 3 });
  ctx.listeners.forEach(fn => fn(session, cut(1)));
  assert.equal(ctx.followed.length, 1);
});
