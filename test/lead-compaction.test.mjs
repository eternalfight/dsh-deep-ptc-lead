// The compaction layer is a measured no-op; this test pins that contract so a
// future host event cannot silently leave the documented placeholder un-wired.
import assert from 'node:assert/strict';
import test from 'node:test';

import { describeCompactionFinding, installLeadCompaction } from '../lib/lead/compaction.mjs';

test('installLeadCompaction installs a harmless no-op layer', () => {
  const layer = installLeadCompaction({}, {}, {});
  assert.equal(typeof layer.dispose, 'function');
  layer.dispose();
});

test('the finding explains why no wrapping module exists', () => {
  const text = describeCompactionFinding();
  assert.equal(typeof text, 'string');
  assert.match(text, /compaction/u);
  assert.match(text, /anchor/u, 'points at the anchor re-injection as the satisfied path');
});
