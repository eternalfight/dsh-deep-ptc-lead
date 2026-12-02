import assert from 'node:assert/strict';
import test from 'node:test';

import { LEAD_NAME, countBusy, isTeamRoot, liveRoster, makeIsLead, teamOn } from '../lib/lead/team.mjs';

// A host shim with only the services team.mjs reads. `presets` decides whether
// isDeepPtcSession sees a deep-ptc session.
function host({ root, members = [], preset = 'deep-ptc', teamEnabled } = {}) {
  return {
    get: key => ({
      subagents: {
        rootOf: agent => {
          let cursor = agent;
          for (let hops = 0; cursor?.session?.header?.parentSession && hops < 32; hops += 1) {
            const parentId = cursor.session.header.parentSession;
            cursor = members.find(m => (m.session?.id ?? m.id) === parentId) ?? root;
          }
          return cursor;
        },
        namesOf: agent => ({ self: agent === root ? LEAD_NAME : (agent.name ?? agent.id) }),
      },
      agents: { list: () => [root, ...members] },
      agentPresets: { presetForSession: () => preset },
      agentTeams: { isEnabled: () => teamEnabled },
    })[key],
  };
}

const member = (name, status, parentSession) => ({
  id: name,
  name,
  status,
  session: { id: name, header: parentSession ? { parentSession, origin: 'subagent' } : {}, preset: 'deep-ptc' },
});

test('isTeamRoot accepts only sessions with no parent and no subagent origin', () => {
  assert.equal(isTeamRoot({ session: { header: {} } }), true);
  assert.equal(isTeamRoot({ session: { header: { parentSession: 'p' } } }), false);
  assert.equal(isTeamRoot({ session: { header: { origin: 'subagent' } } }), false);
  assert.equal(isTeamRoot({}), false);
});

test('makeIsLead requires deep-ptc and a tree root, and ignores the Team tool switch', () => {
  const root = member('s-root', 'running');
  const worker = member('worker-1', 'running', 's-root');
  const ctx = host({ root, members: [worker] });
  const isLead = makeIsLead(ctx);
  assert.equal(isLead(root), true);
  assert.equal(isLead(worker), false, 'a teammate runs the same preset and must not be the lead');

  assert.equal(makeIsLead(host({ root, members: [worker], preset: 'standard' }))(root), false);
  // The Team task-board switch answers "are team tools on", not "am I the lead".
  // A lead that never called setEnabled still leads; treating its default false
  // as "not a lead" silently disabled the anchor and both guards.
  assert.equal(
    makeIsLead(host({ root, members: [worker], teamEnabled: false }))(root),
    true,
    'a disabled Team tool switch must not strip lead identity',
  );
});

test('makeIsLead degrades to false when the host APIs throw', () => {
  const root = member('s-root', 'running');
  const broken = { get: () => { throw new Error('service unavailable'); } };
  assert.equal(makeIsLead(broken)(root), false);
});

test('liveRoster lists the live tree below the same root, with live status', () => {
  const root = member('s-root', 'running');
  const ctx = host({
    root,
    members: [member('worker-1', 'running', 's-root'), member('worker-2', 'idle', 's-root')],
  });
  const roster = liveRoster(ctx, root, []);
  assert.deepEqual(roster.map(row => row.name).sort(), ['worker-1', 'worker-2']);
  assert.equal(countBusy(roster), 1);
});

test('liveRoster excludes the lead itself even when agents.list returns another object', () => {
  const rootSession = { id: 's-root', header: {}, preset: 'deep-ptc' };
  const lead = { id: 's-root', session: rootSession, status: 'running' };
  const twin = { id: 's-root', session: rootSession, status: 'running' }; // different reference
  const ctx = {
    get: key => ({
      subagents: {
        rootOf: agent => (agent.session?.header?.parentSession ? lead : agent),
        namesOf: agent => ({ self: agent.id }),
      },
      agents: { list: () => [twin, member('worker-1', 'running', 's-root'), member('worker-2', 'running', 's-root')] },
    })[key],
  };
  const roster = liveRoster(ctx, lead, []);
  assert.deepEqual(roster.map(row => row.name).sort(), ['worker-1', 'worker-2']);
  assert.equal(countBusy(roster), 2, 'the lead must not spend one of the concurrency slots');
});

test('liveRoster falls back to the ledger roster when the tree is unavailable', () => {
  const root = member('s-root', 'running');
  const broken = { get: () => { throw new Error('no tree'); } };
  const roster = liveRoster(broken, root, [{ name: 'worker-9', status: 'running' }]);
  assert.deepEqual(roster.map(row => row.name), ['worker-9']);
});

test('countBusy tolerates junk input', () => {
  assert.equal(countBusy(undefined), 0);
  assert.equal(countBusy([{ status: 'idle' }, { status: 'running' }, null]), 1);
});

// The live tree reports AgentStatus (idle|running); the ledger roster carries the
// host's TeamMemberPhase (provisioning|active|failed). Merging matters: a teammate
// still provisioning has no running turn yet but already occupies a slot.
test('liveRoster merges provisioning members the live tree cannot report', () => {
  const root = member('s-root', 'running');
  const ctx = host({ root, members: [member('worker-1', 'running', 's-root')] });
  const roster = liveRoster(ctx, root, [
    { name: 'worker-1', status: 'provisioning' },
    { name: 'worker-2', status: 'provisioning' },
    { name: 'worker-3', status: 'active' },
  ]);
  assert.deepEqual(roster.map(row => row.name).sort(), ['worker-1', 'worker-2']);
  assert.equal(roster.find(row => row.name === 'worker-1').status, 'running', 'live status wins');
  assert.equal(roster.find(row => row.name === 'worker-2').status, 'provisioning');
  assert.equal(countBusy(roster), 2, 'both the running and the provisioning member hold a slot');
});

// teamOn is the single source of truth for "do team_task_* exist right now?". A
// service that is missing or throws must read as off: the persona and the radar
// both key off this, and telling a team-less session to use a team tool is the
// failure mode 1.12.2 fixes.
test('teamOn treats a missing or throwing service as no team', () => {
  const root = member('s-root', 'running');
  assert.equal(teamOn(host({ root, teamEnabled: true }), root), true);
  assert.equal(teamOn(host({ root, teamEnabled: false }), root), false);
  assert.equal(teamOn(host({ root }), root), false, 'undefined isEnabled is off');
  assert.equal(teamOn({ get: () => undefined }, root), false, 'no service is off');
  assert.equal(
    teamOn({ get: () => ({ isEnabled: () => { throw new Error('UNAUTHORIZED'); } }) }, root),
    false,
    'a throwing isEnabled is off, never a crash',
  );
});
