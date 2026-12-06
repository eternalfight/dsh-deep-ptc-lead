import test from 'node:test';
import assert from 'node:assert/strict';
import template from '../lib/preset.json' with { type: 'json' };
import { applyTeammateRoute, deriveDeepPtc, teammateRoute } from '../lib/model.mjs';

// tool-subagent lives inside the official "delegation" group, so the lookup has to walk nested rows.
function findRow(list, id) {
  for (const row of list) {
    if (row.id === id) return row;
    if (Array.isArray(row.config)) {
      const hit = findRow(row.config, id);
      if (hit !== undefined) return hit;
    }
  }
  return undefined;
}

const subagentRow = preset => findRow(preset.plugins, 'tool-subagent');
const forkRow = preset => findRow(preset.plugins, 'tool-subagent-fork');

test('an empty route follows the Lead instead of pinning anything', () => {
  assert.equal(teammateRoute({}), undefined);
  assert.equal(teammateRoute({ teammateProvider: '', teammateModel: '' }), undefined);
  // Half a route is not a route: a provider without a model cannot be resolved.
  assert.equal(teammateRoute({ teammateProvider: 'basalt' }), undefined);
  assert.equal(teammateRoute({ teammateModel: 'x' }), undefined);
  assert.deepEqual(teammateRoute({ teammateProvider: ' basalt ', teammateModel: ' qwen3 ' }),
    { provider: 'basalt', model: 'qwen3' });
  assert.deepEqual(
    teammateRoute({ teammateProvider: 'basalt', teammateModel: 'qwen3', teammateReasoningEffort: 'high' }),
    { provider: 'basalt', model: 'qwen3', reasoningEffort: 'high' });
});

test('the configured route lands on the subagent row and nowhere else', () => {
  const before = JSON.parse(JSON.stringify(template));
  const { preset, report } = deriveDeepPtc(template, {
    environment: 'powershell', teammateProvider: 'basalt', teammateModel: 'Qwen3-Max', teammateReasoningEffort: 'high',
  }, 'win32');
  assert.equal(report.teammateRoute, 'basalt/Qwen3-Max (high)');
  assert.deepEqual(subagentRow(preset).config.agentOptions,
    { provider: 'basalt', model: 'Qwen3-Max', reasoningEffort: 'high' });
  // The tool keeps the options the official row already declared.
  assert.equal(subagentRow(preset).config.provider, 'spawn');
  assert.equal(subagentRow(preset).config.toolName, 'subagent');
  assert.equal(subagentRow(preset).config.modelSelection, true);
  // Fork shares the parent's context, so routing it elsewhere would throw that cache away.
  assert.equal(forkRow(preset).config.agentOptions, undefined);
  // The bundled template is never mutated in place.
  assert.deepEqual(template, before);
});

test('a later route replaces the earlier one instead of merging into it', () => {
  const once = deriveDeepPtc(template, { environment: 'powershell', teammateProvider: 'a', teammateModel: 'b' }, 'win32').preset;
  const twice = deriveDeepPtc(once, { environment: 'powershell', teammateProvider: 'c', teammateModel: 'd' }, 'win32').preset;
  assert.deepEqual(subagentRow(twice).config.agentOptions, { provider: 'c', model: 'd' });
});

test('no route means the row is published exactly as the Harness declared it', () => {
  const { preset, report } = deriveDeepPtc(template, { environment: 'powershell' }, 'win32');
  assert.equal(report.teammateRoute, undefined);
  assert.equal(subagentRow(preset).config.agentOptions, undefined);
});

test('a route survives safe mode, where the rest of the composition is dropped', () => {
  const { preset, report } = deriveDeepPtc(template, {
    environment: 'powershell', safeMode: true, teammateProvider: 'basalt', teammateModel: 'Qwen3-Max',
  }, 'win32');
  assert.equal(report.skipped.length > 0, true, 'safe mode really is the reduced composition');
  assert.equal(report.teammateRoute, 'basalt/Qwen3-Max');
  assert.deepEqual(subagentRow(preset).config.agentOptions, { provider: 'basalt', model: 'Qwen3-Max' });
});

test('a preset without the subagent row reports it instead of inventing one', () => {
  const plugins = structuredClone(template.plugins);
  const group = plugins.find(row => row.id === 'delegation');
  group.config = group.config.filter(row => row.id !== 'tool-subagent');
  assert.equal(applyTeammateRoute(plugins, { teammateProvider: 'a', teammateModel: 'b' }), 'no subagent row');
  assert.equal(findRow(plugins, 'tool-subagent'), undefined);
});
