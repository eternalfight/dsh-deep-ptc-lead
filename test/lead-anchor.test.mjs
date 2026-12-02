// Anchor render/mount + persona swap contract (docs/LEAD-CONTRACT.md §7).
import assert from 'node:assert/strict';
import test from 'node:test';

import { ANCHOR_MARK, IDENTITY_LINE, installLeadAnchor, renderLedger } from '../lib/lead/anchor.mjs';
import { LEAD_SOURCE_KIND, createLeadAnchorMessage, messageText } from '../lib/lead/anchor-message.mjs';
import { LEAD_HEADING, leadPersonaText, replaceDelegateSection } from '../lib/lead/persona.mjs';
import { blankLeadState } from '../lib/lead/ledger.mjs';

const leadState = () => blankLeadState({ agentPreset: 'deep-ptc' });
const NOW = Date.UTC(2026, 10, 18, 12, 0, 0);

test('renderLedger stays empty outside lead sessions', () => {
  assert.equal(renderLedger(null, { now: NOW }), '');
  assert.equal(renderLedger(blankLeadState(), { now: NOW }), '');
});

test('renderLedger renders identity, alerts, objective, roster, board, jobs and streak', () => {
  const state = leadState();
  state.alerts = ['job j1 stalled', 'direct-write streak 7'];
  state.objective = { text: 'ship lead mode', status: 'active' };
  state.roster = [{ name: 'w1', status: 'active', lastSeenAt: NOW - 2 * 60000 }];
  state.board = [
    { id: 'task-1', subject: 'impl', status: 'in_progress', owner: 'w1', writeScopes: [], blockedBy: [] },
    { id: 'task-2', subject: 'test', status: 'pending', owner: null, writeScopes: [], blockedBy: [] },
    { id: 'task-9', subject: 'blocked', status: 'pending', owner: null, writeScopes: [], blockedBy: ['task-1'] },
    { id: 'task-0', subject: 'done', status: 'completed', owner: 'w1', writeScopes: [], blockedBy: [] },
  ];
  state.jobs = [
    { id: 'j1', kind: 'shell', purpose: 'build', startedAt: NOW - 10 * 60000, status: 'running', lastActedAt: NOW - 6 * 60000 },
    { id: 'j2', kind: 'shell', purpose: 'old', startedAt: NOW - 30 * 60000, status: 'completed', lastActedAt: NOW - 20 * 60000 },
  ];
  state.directWork = { count: 5, overrides: 2, turn: 3, files: [] };
  const text = renderLedger(state, { now: NOW });
  const lines = text.split('\n');
  assert.equal(lines[0], IDENTITY_LINE);
  assert.equal(lines[1], '⚠ job j1 stalled');
  assert.equal(lines[2], '⚠ direct-write streak 7');
  assert.ok(text.includes('目标：ship lead mode〔active〕'));
  assert.ok(text.includes('w1:active（静默 2m）'));
  const boardLine = lines.find(line => line.startsWith('看板：'));
  assert.ok(boardLine.includes('task-2待认领'));
  assert.ok(boardLine.includes('task-1→w1'));
  assert.ok(!boardLine.includes('task-9'), 'blocked pending rows must stay off the anchor');
  assert.ok(!boardLine.includes('task-0'), 'completed rows must stay off the anchor');
  assert.ok(boardLine.indexOf('task-2') < boardLine.indexOf('task-1'), 'ready ids come first');
  const jobLine = lines.find(line => line.startsWith('在跑：'));
  assert.ok(jobLine.includes('j1 build（6m）⚠stall'));
  assert.ok(!jobLine.includes('j2'), 'settled jobs must stay off the anchor');
  assert.ok(text.includes('直写连击：5（本轮越权 2/3）'));
});

test('renderLedger says the night shift is on, before the streak line', () => {
  const state = leadState();
  const night = {
    phase: 'running', endsAt: NOW + 90 * 60000, maxRounds: 60, goalRounds: 12,
    checklist: [{ id: 'c1', text: 'a', done: true }, { id: 'c2', text: 'b', done: false }],
  };
  const lines = renderLedger(state, { now: NOW, night }).split('\n');
  const index = lines.findIndex(line => line.startsWith('夜班：'));
  assert.ok(index > 0, 'the shift line must be present while running');
  assert.equal(lines[index],
    '夜班：进行中，剩 90 分钟、第 12/60 轮，清单 1/2（无人值守：不提问、不问确认，做完用 deep_night check 打勾）');
  assert.equal(lines[lines.length - 1], '直写连击：0（本轮越权 0/3）', 'the streak stays the last line');
});

test('renderLedger keeps the shift line off unless a shift is running', () => {
  const state = leadState();
  // Absent, a finished shift and an idle one all render nothing: the anchor must not
  // imply unattended authority that the pre-step budget no longer stands behind.
  for (const night of [
    undefined,
    null,
    { phase: 'off' },
    { phase: 'wrapped', endsAt: NOW + 60000, maxRounds: 60, goalRounds: 4, checklist: [] },
  ]) {
    assert.ok(!renderLedger(state, { now: NOW, night }).includes('夜班：'), `no shift line for ${JSON.stringify(night)}`);
  }
});

test('renderLedger caps board rows with an overflow marker', () => {
  const state = leadState();
  state.board = Array.from({ length: 12 }, (_unused, index) => ({
    id: `task-${index}`, subject: '', status: 'pending', owner: null, writeScopes: [], blockedBy: [],
  }));
  const boardLine = renderLedger(state, { now: NOW }).split('\n').find(line => line.startsWith('看板：'));
  assert.equal(boardLine.split('、').length, 10);
  assert.ok(boardLine.endsWith('…等12项'));
});

test('renderLedger stays small under a full board', () => {
  const state = leadState();
  state.alerts = ['a1', 'a2', 'a3', 'a4'];
  state.roster = Array.from({ length: 16 }, (_unused, index) => ({ name: `worker-${index}`, status: 'active', lastSeenAt: NOW - index * 60000 }));
  state.board = Array.from({ length: 30 }, (_unused, index) => ({
    id: `task-${index}`, subject: 'subject text here', status: index % 2 ? 'in_progress' : 'pending',
    owner: index % 2 ? `owner-${index}` : null, writeScopes: [], blockedBy: [],
  }));
  state.jobs = Array.from({ length: 10 }, (_unused, index) => ({
    id: `j${index}`, kind: 'shell', purpose: 'long-running purpose label',
    startedAt: NOW - 40 * 60000, status: 'running', lastActedAt: NOW - 9 * 60000,
  }));
  const text = renderLedger(state, { now: NOW });
  assert.ok(text.includes('worker-7'));
  assert.ok(!text.includes('worker-8'), 'roster must cap at 8 rows');
  assert.ok(text.includes('…等30项'));
  assert.ok(text.includes('j5'));
  assert.ok(!text.includes('j6'), 'job rows must cap at 6');
  assert.ok(text.length < 1600, `rendered ${text.length} chars`);
});

function fakeRuntime({ isLeadMember = true, preset = 'deep-ptc', reject = false } = {}) {
  const handlers = new Map();
  const warnings = [];
  // Live host shape: Team has no membership API. A lead is the root of its own
  // subagent tree; a teammate carries parentSession (and origin 'subagent').
  const session = {
    id: 'session',
    header: {
      ...preset ? { agentPreset: preset } : {},
      ...isLeadMember ? {} : { parentSession: 'session-root', origin: 'subagent' },
    },
  };
  const agent = { id: session.id, session };
  const ctx = {
    logger: { warn: (...args) => warnings.push(args) },
    effect(register) { const dispose = register(); return () => dispose?.(); },
    on(event, handler) { handlers.set(event, handler); return () => handlers.delete(event); },
    get(name) {
      if (name === 'subagents') {
        return {
          rootOf: candidate => (candidate?.session?.header?.parentSession ? { id: 'session-root', session: { id: 'session-root', header: {} } } : candidate),
          namesOf: () => ({ self: 'lead' }),
        };
      }
      if (name === 'agents') return { list: () => [agent] };
      if (name === 'agentTeams') return { isEnabled: () => true };
      return undefined;
    },
  };
  const step = async payload => {
    let nextCalls = 0;
    // Real waterfall shape (dsh-agent-loop `preStep`): next() resolves an
    // 'enter' decision carrying the messages that actually enter the step.
    const entered = await handlers.get('agent/pre-step')(payload, () => {
      nextCalls += 1;
      return Promise.resolve(reject ? { kind: 'reject' } : { kind: 'enter', messages: [...payload.messages] });
    });
    return { nextCalls, decision: entered };
  };
  return { ctx, session, warnings, step };
}

// The host's own constructor mints the id and role and freezes the message; the
// fake keeps that contract so the assertions below test the real shape.
const fakeCreateUserMessage = input => Object.freeze({
  ...input, id: `msg-${(fakeCreateUserMessage.n = (fakeCreateUserMessage.n ?? 0) + 1)}`, role: 'user',
});

test('installLeadAnchor prepends one well-formed anchor to the step decision', async () => {
  const runtime = fakeRuntime();
  const dispose = installLeadAnchor(runtime.ctx, { view: () => leadState() }, { createAnchor: text => createLeadAnchorMessage(fakeCreateUserMessage, text) });
  const messages = [{ id: 'm0', role: 'user', content: [{ type: 'text', text: 'go' }], source: { kind: 'user' } }];
  const payload = { agent: { session: runtime.session }, messages };
  const first = await runtime.step(payload);
  assert.equal(first.nextCalls, 1);
  assert.equal(first.decision.kind, 'enter');
  assert.equal(first.decision.messages.length, 2, 'anchor + the claimed message');
  const [anchor] = first.decision.messages;
  assert.equal(anchor.role, 'user', 'the host reads content, so the anchor is a user-role message');
  assert.ok(typeof anchor.id === 'string' && anchor.id.length > 0, 'every message needs an identity');
  assert.ok(messageText(anchor).startsWith(ANCHOR_MARK));
  assert.equal(anchor.source.kind, LEAD_SOURCE_KIND);
  assert.equal(anchor.source.form, 'snapshot');
  assert.equal(anchor.source.sections[0].text, messageText(anchor));
  assert.equal(messageText(first.decision.messages[1]), 'go');
  assert.equal(payload.messages.length, 1, 'the payload itself stays untouched');
  // Second step: next() re-enters the same claimed message set, and the anchor is
  // refreshed rather than duplicated.
  const second = await runtime.step(payload);
  assert.equal(second.decision.messages.length, 2, 'the stale anchor must be replaced, never duplicated');
  assert.ok(messageText(second.decision.messages[0]).startsWith(ANCHOR_MARK));
  assert.notEqual(second.decision.messages[0].id, anchor.id, 'a fresh message carries a fresh identity');
  dispose();
});

test('installLeadAnchor reads the night shift through the injected reader', async () => {
  const runtime = fakeRuntime();
  // The install path has no injectable clock: it renders at Date.now(), so the
  // fixture budget is relative to the wall clock rather than to the fixed NOW.
  const shift = { phase: 'running', endsAt: Date.now() + 30 * 60000, maxRounds: 20, goalRounds: 3, checklist: [{ id: 'c1', text: 'a', done: true }] };
  const dispose = installLeadAnchor(runtime.ctx, { view: () => leadState() }, {
    createAnchor: text => createLeadAnchorMessage(fakeCreateUserMessage, text),
    readNight: () => shift,
  });
  const step = await runtime.step({ agent: { session: runtime.session }, messages: [{ id: 'm0', role: 'user', content: [{ type: 'text', text: 'go' }], source: { kind: 'user' } }] });
  const text = messageText(step.decision.messages[0]);
  assert.ok(text.includes('夜班：进行中，剩 30 分钟、第 3/20 轮，清单 1/1'), text);
  dispose();
});

test('installLeadAnchor still anchors when the night reader is missing or throws', async () => {
  for (const readNight of [undefined, () => { throw new Error('projection gone'); }]) {
    const runtime = fakeRuntime();
    const dispose = installLeadAnchor(runtime.ctx, { view: () => leadState() }, {
      createAnchor: text => createLeadAnchorMessage(fakeCreateUserMessage, text),
      readNight,
    });
    const step = await runtime.step({ agent: { session: runtime.session }, messages: [{ id: 'm0', role: 'user', content: [{ type: 'text', text: 'go' }], source: { kind: 'user' } }] });
    const text = messageText(step.decision.messages[0]);
    assert.ok(text.startsWith(ANCHOR_MARK), 'a broken shift must never cost the identity anchor');
    assert.ok(!text.includes('夜班：'), 'and it must not claim a shift is on');
    dispose();
  }
});

test('installLeadAnchor stays out when leadMode is off', async () => {
  const runtime = fakeRuntime();
  installLeadAnchor(runtime.ctx, { view: () => leadState() }, { leadMode: 'off', createAnchor: text => createLeadAnchorMessage(fakeCreateUserMessage, text) });
  const messages = [{ id: 'm0', role: 'user', content: [{ type: 'text', text: 'go' }], source: { kind: 'user' } }];
  const { decision } = await runtime.step({ agent: { session: runtime.session }, messages });
  assert.equal(decision.messages.length, 1);
});

test('installLeadAnchor stays out for teammate sessions', async () => {
  const runtime = fakeRuntime({ isLeadMember: false });
  installLeadAnchor(runtime.ctx, { view: () => leadState() }, { createAnchor: text => createLeadAnchorMessage(fakeCreateUserMessage, text) });
  const messages = [{ id: 'm0', role: 'user', content: [{ type: 'text', text: 'go' }], source: { kind: 'user' } }];
  const { decision } = await runtime.step({ agent: { session: runtime.session }, messages });
  assert.equal(decision.messages.length, 1);
});

test('installLeadAnchor stays out for non deep-ptc sessions', async () => {
  const runtime = fakeRuntime({ preset: null });
  installLeadAnchor(runtime.ctx, { view: () => leadState() }, { createAnchor: text => createLeadAnchorMessage(fakeCreateUserMessage, text) });
  const messages = [{ id: 'm0', role: 'user', content: [{ type: 'text', text: 'go' }], source: { kind: 'user' } }];
  const { decision } = await runtime.step({ agent: { session: runtime.session }, messages });
  assert.equal(decision.messages.length, 1);
});

test('installLeadAnchor passes the step through when rendering throws', async () => {
  const runtime = fakeRuntime();
  installLeadAnchor(runtime.ctx, { view: () => { throw new Error('boom'); } }, { createAnchor: text => createLeadAnchorMessage(fakeCreateUserMessage, text) });
  const messages = [{ id: 'm0', role: 'user', content: [{ type: 'text', text: 'go' }], source: { kind: 'user' } }];
  const { decision } = await runtime.step({ agent: { session: runtime.session }, messages });
  assert.equal(decision.messages.length, 1);
  assert.equal(runtime.warnings.length, 1);
  assert.match(runtime.warnings[0][0], /lead anchor skipped/u);
});

test('installLeadAnchor leaves a rejected step rejected', async () => {
  const runtime = fakeRuntime({ reject: true });
  installLeadAnchor(runtime.ctx, { view: () => leadState() }, { createAnchor: text => createLeadAnchorMessage(fakeCreateUserMessage, text) });
  const messages = [{ id: 'm0', role: 'user', content: [{ type: 'text', text: 'go' }], source: { kind: 'user' } }];
  const { decision } = await runtime.step({ agent: { session: runtime.session }, messages });
  assert.equal(decision.kind, 'reject');
  assert.equal(decision.messages, undefined, 'a rejected step carries no messages to prepend to');
});

test('the anchor falls back to the runtime constructor when none is injected', async () => {
  const runtime = fakeRuntime();
  // mount.mjs passes the runtime's own createUserMessage; this is that path.
  installLeadAnchor(runtime.ctx, { view: () => leadState() }, { createUserMessage: fakeCreateUserMessage });
  const messages = [{ id: 'm0', role: 'user', content: [{ type: 'text', text: 'go' }], source: { kind: 'user' } }];
  const { decision } = await runtime.step({ agent: { session: runtime.session }, messages });
  assert.equal(decision.messages.length, 2);
  assert.ok(messageText(decision.messages[0]).startsWith(ANCHOR_MARK));
});

test('a missing createUserMessage still yields a conforming anchor', async () => {
  const runtime = fakeRuntime();
  // The profile resolves only schemastery, so dsh-llm is usually absent. The anchor must
  // degrade to a locally minted message rather than silently switching itself off.
  installLeadAnchor(runtime.ctx, { view: () => leadState() }, {});
  const messages = [{ id: 'm0', role: 'user', content: [{ type: 'text', text: 'go' }], source: { kind: 'user' } }];
  const { decision } = await runtime.step({ agent: { session: runtime.session }, messages });
  assert.equal(decision.messages.length, 2);
  const [anchor] = decision.messages;
  assert.equal(anchor.role, 'user');
  assert.match(anchor.id, /^[0-9a-f-]{36}$/u, 'the fallback mints a real message id');
  assert.ok(Object.isFrozen(anchor), 'the constructor contract freezes messages');
  assert.equal(runtime.warnings.length, 0);
});

const suffixFixture = [
  '## Spend an unlimited budget on the work',
  '',
  '- rule one',
  '',
  '## Delegate deliberately',
  '',
  '- keep small sequential work with one agent.',
  '- give each worker a clear goal.',
  '',
  '## Honor the selected execution environment',
  '',
  '- follow the preset.',
  '',
].join('\n');

test('replaceDelegateSection swaps only the delegate section', () => {
  const replaced = replaceDelegateSection(suffixFixture);
  assert.ok(replaced.includes(LEAD_HEADING));
  assert.ok(!replaced.includes('Delegate deliberately'));
  assert.ok(!replaced.includes('keep small sequential work'));
  assert.ok(replaced.includes('## Spend an unlimited budget on the work'));
  assert.ok(replaced.includes('- rule one'));
  assert.ok(replaced.includes('## Honor the selected execution environment'));
  assert.ok(replaced.includes('- follow the preset.'));
});

test('leadPersonaText covers both languages with the decision tree', () => {
  const zh = leadPersonaText('zh');
  for (const needle of ['五职责', '整合', '验证', '衍生', 'next-action', 'team_task_create']) {
    assert.ok(zh.includes(needle), `missing ${needle}`);
  }
  assert.ok(zh.startsWith(LEAD_HEADING));
  assert.ok(leadPersonaText('en').includes('Delegation loop'));
});

// Without Agent Teams the host registers no team_task_* tool, so the persona must
// stop naming one. Live symptom this pins: a deep-ptc session spent turns hunting a
// way to "claim" a board row that was really its own todo_write list.
test('the no-team persona points at the subagent tree instead of team tools', () => {
  const zh = leadPersonaText('zh', { team: false });
  assert.ok(zh.includes('本会话没有 Team 模式'));
  assert.ok(zh.includes('subagent'));
  assert.ok(!zh.includes('**委派循环**：'));
  assert.ok(!zh.includes('team_task_create'), 'no team tool may be named when they are absent');
  assert.ok(zh.includes('3. **衍生活**：验收或盯梢时冒出账上没有的缺口？起一个 subagent'), 'branch 3 swaps too');
  // Branches 1/2 stay: integration is still the Lead's own work and verification is
  // still something to hand out, neither needs the team board.
  assert.ok(zh.includes('1. **整合活**'));
  assert.ok(zh.includes('2. **验证活**'));

  const en = leadPersonaText('en', { team: false });
  assert.ok(en.includes('Agent Teams is not enabled in this session'));
  assert.ok(!en.includes('team_task_create'));
  assert.ok(!en.includes('**Delegation loop**:'));
  assert.ok(en.includes('You are the Team Lead'), 'the heading survives the swap');

  // The default stays the team form so nothing else changes.
  assert.ok(leadPersonaText('zh').includes('team_task_create'));
});

test('replaceDelegateSection handles EOF, a missing heading and reruns', () => {
  const replacedEof = replaceDelegateSection('## A\n\nx\n\n## Delegate deliberately\n\n- old body\n');
  assert.ok(replacedEof.includes('## A'));
  assert.ok(!replacedEof.includes('- old body'));
  const untouched = '## Nothing here\n\nplain\n';
  assert.equal(replaceDelegateSection(untouched), untouched);
  const once = replaceDelegateSection(suffixFixture);
  assert.equal(replaceDelegateSection(once), once, 'the swap must be idempotent');
});

test('replaceDelegateSection honors a custom lead section', () => {
  const replaced = replaceDelegateSection(suffixFixture, '## You are the Team Lead\n\ncustom body line\n');
  assert.ok(replaced.includes('custom body line'));
  assert.equal((replaced.match(/## You are the Team Lead/g) ?? []).length, 1);
});

test('a todo_write plan never renders as a claimable board row', () => {
  const state = leadState();
  // Live failure this pins: the fold shares one array for team tasks and todo rows,
  // so the anchor printed "todo:1待认领" every step while every team_task_* tool was
  // absent from the session (Agent Teams off) — an instruction with no way to obey it.
  state.board = [
    { id: 'todo:0', subject: 'a', status: 'completed', owner: null, writeScopes: [], blockedBy: [] },
    { id: 'todo:1', subject: 'b', status: 'pending', owner: null, writeScopes: [], blockedBy: [] },
    { id: 'todo:2', subject: 'c', status: 'in_progress', owner: null, writeScopes: [], blockedBy: [] },
    { id: 'task-1', subject: 'real', status: 'pending', owner: null, writeScopes: [], blockedBy: [] },
  ];
  const lines = renderLedger(state, { now: NOW }).split('\n');
  const boardLine = lines.find(line => line.startsWith('看板：'));
  assert.equal(boardLine, '看板：task-1待认领', 'only the real task is claimable');
  assert.ok(!lines.join('\n').includes('todo:1待认领'));
  assert.equal(lines.find(line => line.startsWith('待办：')), '待办：1/3 已完成（个人清单，不是任务板，不能认领）');
});

test('a todo-only plan renders no board line at all', () => {
  const state = leadState();
  state.board = [{ id: 'todo:0', subject: 'a', status: 'pending', owner: null, writeScopes: [], blockedBy: [] }];
  const text = renderLedger(state, { now: NOW });
  assert.ok(!text.includes('看板：'), 'nothing in a personal list can be claimed');
  assert.ok(text.includes('待办：0/1 已完成'));
});
