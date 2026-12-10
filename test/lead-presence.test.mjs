import assert from 'node:assert/strict';
import test from 'node:test';

import { countBusy, liveRoster } from '../lib/lead/team.mjs';
import { noteDisposed, notePresence, resetPresence } from '../lib/lead/presence.mjs';

// The failure this file pins: the host disposes a continuable child as soon as it
// settles, so between turns agents.list() holds nothing below the root. liveRoster
// then collapsed to the ledger fallback, whose rows are all `unknown`, countBusy
// counted 0, and the concurrency cap never fired. Observed in one real session: 27
// spawns issued while six children were mid-turn under a cap of four, zero denials.

function host({ root, members = [] }) {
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
        namesOf: agent => ({ self: agent === root ? 'lead' : (agent.name ?? agent.id) }),
      },
      agents: { list: () => [root, ...members] },
    })[key],
  };
}

const member = (name, status = 'running') => ({
  id: name,
  name,
  status,
  session: { id: name, header: { parentSession: 's-root', origin: 'subagent' } },
});
const rootAgent = () => ({ id: 's-root', name: 'lead', status: 'running', session: { id: 's-root', header: {} } });

test('presence keeps a teammate visible after the host disposes it', () => {
  resetPresence();
  const root = rootAgent();
  const worker = member('w1');
  const ctx = host({ root, members: [worker] });

  notePresence(ctx, worker, 'running');
  // The child settles and leaves the registry: agents.list() no longer has it.
  const afterDispose = host({ root, members: [] });
  noteDisposed(afterDispose, worker);

  const roster = liveRoster(afterDispose, root, [{ name: 'w1', status: 'unknown' }]);
  assert.equal(roster.length, 1);
  assert.equal(roster[0].name, 'w1');
  assert.equal(roster[0].status, 'inactive', 'a settled child is inactive, never unknown and never gone');
  assert.equal(countBusy(roster), 0, 'a settled child must not hold a slot forever');
});

test('presence counts every teammate that is still mid-turn', () => {
  resetPresence();
  const root = rootAgent();
  const workers = [member('w1'), member('w2'), member('w3'), member('w4')];
  const live = host({ root, members: workers });
  for (const worker of workers) notePresence(live, worker, 'running');

  // The lead's next step begins with no child residency at all.
  const empty = host({ root, members: [] });
  const roster = liveRoster(empty, root, []);
  assert.equal(roster.length, 4);
  assert.equal(countBusy(roster), 4, 'the cap must see all four running teammates');
});

test('a teammate that finishes while another starts is counted by its last known status', () => {
  resetPresence();
  const root = rootAgent();
  const first = member('w1');
  const second = member('w2');
  const live = host({ root, members: [first, second] });

  notePresence(live, first, 'running');
  notePresence(live, second, 'running');
  notePresence(live, first, 'inactive');

  const roster = liveRoster(host({ root, members: [] }), root, []);
  assert.equal(countBusy(roster), 1);
  assert.equal(roster.find(row => row.name === 'w1').status, 'inactive');
});

test('the root never appears as one of its own teammates', () => {
  resetPresence();
  const root = rootAgent();
  const ctx = host({ root, members: [] });
  notePresence(ctx, root, 'running');
  assert.deepEqual(liveRoster(ctx, root, []), []);
});

test('the live tree refreshes presence, so a stale inactive row cannot hide a running child', () => {
  resetPresence();
  const root = rootAgent();
  const worker = member('w1');
  notePresence(host({ root, members: [] }), worker, 'inactive');

  // The child was resumed by send_message and is running again.
  const live = host({ root, members: [worker] });
  const roster = liveRoster(live, root, []);
  assert.equal(countBusy(roster), 1);
});

// The ledger roster is a memory of names, and most of its rows carry `unknown`
// because a `subagent` call records only that a name was used. Those rows must not
// invent a busy teammate - but when nothing else was observed at all they are the
// only witness there is.
test('ledger rows marked unknown do not fabricate a busy teammate next to live truth', () => {
  resetPresence();
  const root = rootAgent();
  const live = host({ root, members: [member('w1')] });
  notePresence(live, member('w1'), 'running');

  const roster = liveRoster(live, root, [
    { name: 'w1', status: 'unknown' },
    { name: 'never-seen', status: 'unknown' },
  ]);
  assert.equal(countBusy(roster), 1);
  assert.equal(roster.some(row => row.name === 'never-seen'), false);
});

test('with no presence and no live tree the ledger roster is still the roster', () => {
  resetPresence();
  const root = rootAgent();
  const broken = { get: key => { if (key === 'agents' || key === 'subagents') throw new Error('gone'); return undefined; } };
  const roster = liveRoster(broken, root, [{ name: 'w9', status: 'provisioning' }]);
  assert.deepEqual(roster.map(row => [row.name, row.status]), [['w9', 'provisioning']]);
});
