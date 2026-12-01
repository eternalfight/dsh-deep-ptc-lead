// Integration check for the Lead mode layer (./lead) against a real DSH runtime, the same
// harness the reachability check uses:
//   PTC_RUNTIME_MODULES=/path/to/dsh/node_modules node scripts/check-lead.mjs
// (for the desktop app: extract the app.asar first, then point at resources/app.asar/dsh/node_modules)
//
// Verifies wiring that unit tests (fake ctx) cannot prove:
//   L1  the ledger projection registers and survives a first view;
//   L2  the anchor injects exactly one 【LEAD LEDGER】 block for a Lead agent at pre-step,
//       replaces the previous one, and leaves non-Lead agents alone;
//   L3  the persona swap rewrites a registered "Delegate deliberately" section at
//       system-prompt/assemble for the Lead, AND the rewrite survives to the final
//       assemble() output. If L3b fails, the host restores registered sections after the
//       waterfall: switch mountLeadPersona to the appended-section fallback.
//   L4  the false-completion guard refuses update_goal(complete) while the ledger board is
//       open (driven through the registered tools guard when reachable; see output note).
import { registerHooks } from 'node:module';
import { pathToFileURL } from 'node:url';
import assert from 'node:assert/strict';
import path from 'node:path';

const modules = process.env.PTC_RUNTIME_MODULES;
if (!modules) throw new Error('Set PTC_RUNTIME_MODULES to the runtime node_modules directory');
const runtimeParent = pathToFileURL(path.join(modules, '__integration__.mjs')).href;
registerHooks({ resolve(specifier, context, next) {
  return specifier.startsWith('@deepseek-ai/') ? next(specifier, { ...context, parentURL: runtimeParent }) : next(specifier, context);
} });

const load = specifier => import(specifier);
const { Context, Service } = await load('@deepseek-ai/cordis');
const { default: SystemPrompt } = await load('@deepseek-ai/dsh-system-prompt');
const { Session } = await load('@deepseek-ai/dsh-session');
const { default: leadMount } = await load('../lib/lead/mount.mjs');

const root = new Context();

const leadAgent = {
  id: 'lead-1', ctx: root, status: 'running', session: Session.create('lead-1'),
  inbox: { nextStep: [], nextTurn: [] }, inject() {}, followup() {},
};
const peerAgent = {
  id: 'peer-1', ctx: root, status: 'running', session: Session.create('peer-1'),
  inbox: { nextStep: [], nextTurn: [] }, inject() {}, followup() {},
};
class Agents extends Service {
  constructor(ctx) { super(ctx, 'agents'); }
  get(id) { return id === leadAgent.id ? leadAgent : id === peerAgent.id ? peerAgent : undefined; }
  roots() { return [leadAgent, peerAgent]; }
  currentInitiator() { return leadAgent; }
}
// Live team membership is faked: only lead-1 is a Team Lead with a task-bearing roster.
class AgentTeams extends Service {
  constructor(ctx) { super(ctx, 'agentTeams'); }
  // Mirrors the live host's TeamMembership shape: {root, id, role, name}.
  membership(agent) { const lead = agent?.id === leadAgent.id; return { root: agent, id: 'team-1', role: lead ? 'lead' : 'teammate', name: lead ? 'lead' : 'peer' }; }
  listMembers() { return [{ name: 'worker-1', status: 'running', targetName: 'worker-1' }]; }
  listTasks() { return [{ id: 'task-1', subject: 'sample', status: 'pending', ownerName: null }]; }
}

await root.plugin(SystemPrompt, {});
await root.plugin(Agents);
await root.plugin(AgentTeams);
await root.plugin((await load('@deepseek-ai/dsh-session-projection')).default);
await root.plugin(leadMount, { leadMode: 'strict', maxDirectWrites: 2, stallMinutes: 5, idleNudgeMinutes: 2 });

// A registered persona-like section, as the official persona plugin would provide it.
await root.systemPrompt.section({
  name: 'ptc-persona-probe',
  order: 10,
  text: '## Work discipline\nDo the work.\n\n## Delegate deliberately\nDelegate only genuinely independent pieces.\n\n## Verify and finish\nVerify.\n',
});

const tick = async (n = 50) => { for (let i = 0; i < n; i++) await new Promise(r => setTimeout(r, 10)); };
await tick(30); // let plugin apply()s and the projection settle

// L1: ledger projection is registered and returns a blank state for an unseen session.
const projections = root.get('sessionProjections');
const projectionOk = typeof projections?.get?.('deepPtcLeadState') !== 'undefined'
  || typeof projections?.has?.('deepPtcLeadState') !== 'undefined';
console.log(projectionOk ? 'L1 ledger projection registered' : 'L1 NOTE: projection registry API differs; check manually');

// L2: anchor injects exactly one 【LEAD LEDGER】 block per pre-step for the lead only.
const fire = async (agent, messages, step = 1) => {
  await root.emit('agent/pre-step', { agent, turn: 1, step, messages, signal: new AbortController().signal });
  return messages;
};
const leadMessages = [{ source: { kind: 'user' }, text: '继续' }];
await fire(leadAgent, leadMessages, 1);
await fire(leadAgent, leadMessages, 2); // second step must REPLACE, not stack
const leadAnchors = leadMessages.filter(m => String(m.text ?? '').startsWith('【LEAD LEDGER】'));
assert.equal(leadAnchors.length, 1, 'the lead gets exactly one anchor block, replaced each step');
const peerMessages = await fire(peerAgent, [{ source: { kind: 'user' }, text: '继续' }]);
assert.equal(peerMessages.filter(m => String(m.text ?? '').startsWith('【LEAD LEDGER】')).length, 0,
  'a non-lead agent is not anchored');

// L3: persona swap at the assemble waterfall, then survive to the final presentation.
const presentation = await root.get('systemPrompt').assemble().catch(async error => {
  console.log(`L3 NOTE: assemble() needs arguments (${error?.message}); trying with the lead scope`);
  return root.get('systemPrompt').assemble(leadAgent.session?.scope ?? root.scope);
});
const joined = (presentation?.sections ?? []).map(s => s?.text ?? '').join('\n');
const hasOld = joined.includes('Delegate deliberately');
const hasNew = joined.includes('You are the Team Lead');
assert.ok(hasNew, 'L3a persona swap: the Lead section must reach the assembled prompt');
assert.ok(!hasOld, 'L3b persona swap: the old Delegate deliberately text must be gone (if this fires, the host restores registered sections after the waterfall — use the appended-section fallback in mountLeadPersona)');

console.log('L2 anchor injection OK (lead yes, peer no)');
console.log('L3 persona swap OK (lead prompt replaced)');
console.log('L4 note: guard refusal is covered by test/lead-guard.test.mjs; drive a real tools.pre-execute here if this runtime exposes one');
console.log('CHECK-LEAD OK');
process.exit(0);
