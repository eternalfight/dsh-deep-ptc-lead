// Night shift contract: the fold, the four budgets, the report, and the one gate that
// makes "only the conversation can start it" true.
import assert from 'node:assert/strict';
import test from 'node:test';

import {
  NIGHT_EVENT, blankNight, buildReport, evaluateBudget, foldNight, nightContext,
  parseNightState, remainingMinutes, userJustSpoke,
} from '../lib/lead/night.mjs';

const NOW = Date.UTC(2026, 11, 1, 20, 0, 0);
const userSpoke = (state, at = NOW) => foldNight(state, { type: 'user/message', at, data: { source: { kind: 'user' } } });

const running = () => ({
  ...blankNight(),
  phase: 'running',
  startedAt: NOW,
  endsAt: NOW + 8 * 3600000,
  maxHours: 8,
  maxRounds: 60,
  idleRounds: 3,
  repeatErrors: 3,
  progressAt: NOW,
  turnStartedAt: NOW,
  lastUserAt: NOW,
  goalRounds: 1,
  lastRoundStartAt: NOW,
  runs: 1,
});

test('blank state is off and a night state round-trips through parse', () => {
  const blank = blankNight();
  assert.equal(blank.phase, 'off');
  const state = running();
  state.checklist = [{ id: 'c1', text: '写测试', done: true }];
  state.decisions = [{ at: NOW, text: '选了 A 方案，因为改动小' }];
  const parsed = parseNightState(state);
  assert.deepEqual(parsed.checklist, state.checklist);
  assert.deepEqual(parsed.decisions, state.decisions);
  assert.equal(parsed.maxHours, 8);
  assert.throws(() => parseNightState({ ...state, v: 2 }), /version 1/u);
});

test('only a turn where the user spoke can start a shift', () => {
  const before = { ...blankNight(), turnStartedAt: NOW };
  assert.equal(userJustSpoke(before), false, 'no user message at all');
  // A goal round is the host talking: it must not count as permission.
  const goalTurn = foldNight(before, { type: 'user/message', at: NOW, data: { source: { kind: 'goal', round: 3 } } });
  assert.equal(userJustSpoke(goalTurn), false);
  const afterUser = userSpoke(before);
  assert.equal(userJustSpoke(afterUser), true);
  // A new turn starts and the earlier user message no longer covers it.
  const nextTurn = foldNight(afterUser, { type: 'turn/start', at: NOW + 1000, data: { turn: 9 } });
  assert.equal(userJustSpoke(nextTurn), false);
});

test('the wall-clock budget stops a shift and reports why', () => {
  const state = running();
  assert.equal(evaluateBudget(state, NOW + 1000), null);
  const hit = evaluateBudget(state, state.endsAt);
  assert.equal(hit.stop, 'hours');
  assert.match(hit.reason, /8 小时/u);
  assert.equal(remainingMinutes(state, state.endsAt - 120000), 2);
});

test('the round, idle and repeated-error budgets each stop the shift', () => {
  assert.equal(evaluateBudget({ ...running(), goalRounds: 60 }, NOW).stop, 'rounds');
  assert.equal(evaluateBudget({ ...running(), zeroStreak: 3 }, NOW).stop, 'idle');
  const errored = { ...running(), errors: [{ sig: 'TS2345 cannot assign', count: 3, at: NOW }] };
  const hit = evaluateBudget(errored, NOW);
  assert.equal(hit.stop, 'errors');
  assert.match(hit.reason, /TS2345/u);
});

test('a round with production resets the zero streak, a silent round adds one', () => {
  let state = running();
  // Round 1 produced nothing before round 2 started.
  state = foldNight(state, { type: 'turn/start', at: NOW + 60000, data: { turn: 2 } });
  assert.equal(state.zeroStreak, 1);
  assert.equal(state.goalRounds, 2);
  // Production lands, so the next round is clean again.
  state = foldNight(state, { type: 'tool/ptc-dispatch-start', at: NOW + 90000, data: { name: 'write' } });
  assert.equal(state.zeroStreak, 0);
  assert.equal(state.progressAt, NOW + 90000);
  assert.equal(state.produced, true);
  // A read-only round does not count as production: the flag stays clear and the
  // next round start books it as idle.
  state = foldNight(state, { type: 'turn/start', at: NOW + 120000, data: { turn: 3 } });
  assert.equal(state.zeroStreak, 0, 'the round that had a write was not idle');
  state = foldNight(state, { type: 'tool/ptc-dispatch-start', at: NOW + 150000, data: { name: 'ops_grep' } });
  assert.equal(state.produced, false, 'reading a file is not production');
  state = foldNight(state, { type: 'turn/start', at: NOW + 180000, data: { turn: 4 } });
  assert.equal(state.zeroStreak, 1);
});

test('the same failure twice is tracked, and errors are capped', () => {
  let state = running();
  for (let index = 0; index < 4; index += 1) {
    state = foldNight(state, { type: 'tool/result', at: NOW + index, data: { name: 'ops_bash', isError: true, error: { message: 'command not found: pnpm' } } });
  }
  assert.equal(state.errors.length, 1);
  assert.equal(state.errors[0].count, 4);
  assert.equal(evaluateBudget(state, NOW).stop, 'errors');
  // A successful result adds nothing.
  const clean = foldNight(state, { type: 'tool/result', at: NOW, data: { name: 'ops_bash', ok: true } });
  assert.equal(clean.errors[0].count, 4);
});

test('the closing report names what landed, what did not, and the decisions taken', () => {
  const state = running();
  state.goalRounds = 7;
  state.reportAt = state.startedAt + 95 * 60000;
  state.checklist = [
    { id: 'c1', text: '补三条测试', done: true },
    { id: 'c2', text: '跑通 check.mjs', done: false },
  ];
  state.decisions = [{ at: NOW, text: '把重试放到 pre-step，因为工具层拦不住跑偏的步骤' }];
  state.errors = [{ sig: 'ETIMEDOUT registry.npmjs.org', count: 2, at: NOW }];
  const report = buildReport(state, { now: state.reportAt, reason: '到了 8 小时的墙钟预算' });
  assert.match(report, /夜班收工报告/u);
  assert.match(report, /跑了 95 分钟、7 轮，因为到了 8 小时的墙钟预算收工/u);
  assert.match(report, /清单完成 1\/2/u);
  assert.match(report, /- 跑通 check\.mjs/u);
  assert.match(report, /把重试放到 pre-step/u);
  assert.match(report, /ETIMEDOUT/u);
});

test('the unattended contract is shown only while a shift runs', () => {
  assert.equal(nightContext(blankNight()), '');
  const text = nightContext(running());
  assert.match(text, /无人值守/u);
  assert.match(text, /不要提问/u);
  assert.match(text, /连续 3 轮无产出/u);
});

test('a night record replaces the folded state, so a replay reproduces the shift', () => {
  const state = running();
  state.decisions = [{ at: NOW, text: '决定一' }];
  const restored = foldNight(blankNight(), { type: NIGHT_EVENT, at: NOW, data: state });
  assert.deepEqual(restored.decisions, state.decisions);
  assert.equal(restored.phase, 'running');
  // A foreign record must never corrupt the cell.
  assert.equal(foldNight(blankNight(), { type: NIGHT_EVENT, data: { v: 99 } }).phase, 'off');
});
