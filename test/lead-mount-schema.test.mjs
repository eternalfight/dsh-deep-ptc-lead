// The lead row is mounted by the host from `dsh-deep-ptc-lead/lead` (package.json exports).
// Nothing else imports lib/lead/mount.mjs, so a bad Config helper — `z.enum()` and `.int()`
// do not exist in schemastery — throws during module evaluation, the row fails to mount, and
// the whole Lead layer silently never runs on a real host (that is exactly how v1.10.0 shipped).
// This test imports the module and drives its schema so that class of failure cannot ship again.
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, '..');
const MOUNT = pathToFileURL(path.join(root, 'lib', 'lead', 'mount.mjs')).href;

test('the lead sub-plugin module imports and declares its Config', async () => {
  const mod = await import(MOUNT);
  assert.equal(mod.name, 'deep-ptc-lead');
  assert.deepEqual(mod.inject, ['tools', 'sessionProjections', 'jobs']);
  assert.ok(mod.Config, 'Config schema must be exported');
});

test('the lead Config accepts the defaults the settings page and guards rely on', async () => {
  const { Config } = await import(MOUNT);
  const value = Config({});
  assert.equal(value.leadMode, 'advise');
  assert.equal(value.maxDirectWrites, 5);
  assert.equal(value.maxDirectFiles, 3);
  assert.equal(value.maxOverridesPerTurn, 3);
  assert.equal(value.maxConcurrentTeammates, 2);
  assert.equal(value.idleNudgeMinutes, 2);
  assert.equal(value.stallMinutes, 5);
  assert.equal(value.falseCompletionGuard, true);
  assert.equal(value.idleWake, true);
});

test('the lead Config keeps the three lead modes and rejects an unknown one', async () => {
  const { Config } = await import(MOUNT);
  for (const mode of ['off', 'advise', 'strict']) {
    assert.equal(Config({ leadMode: mode }).leadMode, mode);
  }
  assert.throws(() => Config({ leadMode: 'aggressive' }));
});

test('the lead Config agrees with the settings surface in lib/index.mjs', async () => {
  // Two schemas describe the same settings: lib/index.mjs holds the surface the client
  // panel writes, and lib/lead/mount.mjs holds the row the host mounts. A bound that
  // differs between them turns a saved value into a rejected one.
  const index = readFileSync(path.join(root, 'lib', 'index.mjs'), 'utf8');
  const surface = index.slice(index.indexOf('lead: z.object({'), index.indexOf('}).default({}).volatile()'));
  const { Config } = await import(MOUNT);
  const defaults = Config({});
  for (const [key, value] of Object.entries(defaults)) {
    assert.ok(surface.includes(`${key}:`), `lib/index.mjs must declare lead.${key}`);
    if (typeof value === 'number') {
      const declared = surface.slice(surface.indexOf(`${key}:`));
      const min = /min\((\d+)\)/.exec(declared);
      const max = /max\((\d+)\)/.exec(declared);
      assert.ok(min && max, `lead.${key} must declare a min and a max on the settings surface`);
      assert.ok(value >= Number(min[1]) && value <= Number(max[1]),
        `lead.${key} default ${value} must sit inside the surface range ${min[1]}..${max[1]}`);
    }
  }
});
