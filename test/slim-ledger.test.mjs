import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import {
  LEDGER_TYPES,
  decodeFrames,
  digestRows,
  encodeFrames,
  frameLines,
  isLedgerRow,
  skeletonLine,
  slimRows,
  slimSessionLog,
  verifyRows
} from '../scripts/slim-ledger.mjs';

const HEADER = { type: 'session', version: 4, id: 'session-slim-test', createdAt: 1796000000000, cwd: 'C:\\work', isSeeded: false };

function ledger(seq, size, type = 'plugin:dsh-deep-ptc-lead/lead') {
  return JSON.stringify({
    type,
    seq,
    time: 1796000000000 + seq,
    data: { v: 1, leadSession: true, turn: seq, board: [], roster: [], jobs: [], seen: 'x'.repeat(size) },
    ignorable: true
  });
}

function event(seq, type, data = {}) {
  return JSON.stringify({ type, seq, time: 1796000000000 + seq, data });
}

// The header is file row 0 and is not numbered, so a record at file row `i`
// carries `seq = i - 1`, exactly as the host indexes its event array.
function numbered(type, index, data = {}) {
  return event(index - 1, type, data);
}

function makeLog() {
  const rows = [JSON.stringify(HEADER)];
  rows.push(numbered('turn/start', 1, { turn: 1 }));
  rows.push(ledger(1, 200));
  rows.push(numbered('step/start', 3, { turn: 1, step: 1 }));
  rows.push(ledger(3, 200));
  rows.push(numbered('user/message', 5, { message: { role: 'user', content: [{ type: 'text', text: 'go' }] }, source: { kind: 'user' } }));
  rows.push(ledger(5, 400));
  rows.push(ledger(6, 120, 'plugin:dsh-deep-ptc-mode/lead'));
  rows.push(numbered('turn/end', 8, { turn: 1 }));
  return rows;
}

test('the header, ordinary events and the last ledger row survive as they were', () => {
  const rows = makeLog();
  const { rows: out, replaced, ledgerRows, kept } = slimRows(rows);
  assert.equal(ledgerRows, 4);
  assert.equal(replaced, 3);
  assert.equal(kept, 7);
  assert.equal(out.length, rows.length);
  assert.equal(out[0], rows[0]);
  assert.equal(out[7], rows[7], 'the last ledger row decides the state and must stay whole');
  assert.equal(out[1], rows[1]);
  assert.equal(out[8], rows[8]);
});

test('a replaced row keeps its type, seq and time so the envelope still reads', () => {
  const rows = makeLog();
  const { rows: out } = slimRows(rows);
  for (const index of [2, 4, 6]) {
    const before = JSON.parse(rows[index]);
    const after = JSON.parse(out[index]);
    assert.equal(after.type, before.type);
    assert.equal(after.seq, before.seq);
    assert.equal(after.time, before.time);
    assert.equal(after.ignorable, true);
    assert.deepEqual(after.data, { v: 1 }, 'the skeleton payload replays as an empty ledger');
    assert.ok(out[index].length < rows[index].length);
  }
});

test('a skeleton keeps the pre-rename type of the row it replaces', () => {
  const rows = makeLog();
  const { rows: out } = slimRows(rows);
  assert.equal(JSON.parse(out[7]).type, 'plugin:dsh-deep-ptc-mode/lead');
  const older = JSON.parse(skeletonLine(JSON.parse(ledger(9, 10, 'plugin:dsh-deep-ptc-mode/lead'))));
  assert.equal(older.type, 'plugin:dsh-deep-ptc-mode/lead');
});

test('nothing is dropped, so seq still equals the record index', () => {
  const rows = makeLog();
  const { rows: out } = slimRows(rows);
  assert.deepEqual(verifyRows(out), []);
  assert.equal(digestRows(out.filter((row, index) => row === rows[index])), digestRows(rows.filter((row, index) => [0, 1, 3, 5, 7, 8].includes(index))));
});

test('a log without ledger rows is left alone', () => {
  const rows = [JSON.stringify(HEADER), numbered('turn/start', 1, { turn: 1 })];
  const result = slimRows(rows);
  assert.equal(result.ledgerRows, 0);
  assert.equal(result.replaced, 0);
  assert.deepEqual(result.rows, rows);
});

test('a run of one ledger row keeps that one row', () => {
  const rows = [JSON.stringify(HEADER), ledger(0, 300)];
  const result = slimRows(rows);
  assert.equal(result.replaced, 0);
  assert.deepEqual(result.rows, rows);
});

test('verifyRows names the record whose seq drifted', () => {
  const rows = makeLog();
  const broken = [...rows];
  const moved = JSON.parse(broken[5]);
  broken[5] = JSON.stringify({ ...moved, seq: 99 });
  assert.deepEqual(verifyRows(broken), ['record 5 carries seq 99 instead of 4']);
});

test('verifyRows rejects a log whose first record is not a header', () => {
  assert.deepEqual(verifyRows([numbered('turn/start', 1, { turn: 1 })]), ['first record is not a session header (turn/start)', 'record 0 carries seq 0 instead of -1']);
  assert.deepEqual(verifyRows([JSON.stringify(HEADER), event(3, 'turn/start', { turn: 1 })]), ['record 1 carries seq 3 instead of 0']);
});

test('encoding and decoding round-trips the records byte for byte', () => {
  const rows = makeLog();
  const encoded = encodeFrames(rows);
  assert.ok(encoded.length > 1, 'records are spread over several frames');
  const decoded = frameLines(decodeFrames(Buffer.concat(encoded)));
  assert.deepEqual(decoded, rows);
});

test('isLedgerRow only matches this plugin, under either name', () => {
  assert.equal(isLedgerRow(JSON.parse(ledger(1, 1))), true);
  assert.equal(isLedgerRow(JSON.parse(ledger(1, 1, 'plugin:dsh-deep-ptc-mode/lead'))), true);
  assert.equal(isLedgerRow(JSON.parse(event(1, 'user/message'))), false);
  assert.equal(isLedgerRow(undefined), false);
  assert.equal(LEDGER_TYPES.size, 2);
});

test('slimSessionLog rewrites the stored log and keeps an untouched copy', async () => {
  const root = mkdtempSync(join(tmpdir(), 'slim-ledger-'));
  try {
    const sessionDir = join(root, 'project', 'session-slim-test');
    const source = join(sessionDir, 'session.v4.jsonl.zstd');
    const rows = makeLog();
    const { mkdirSync, writeFileSync } = await import('node:fs');
    mkdirSync(sessionDir, { recursive: true });
    writeFileSync(source, Buffer.concat(encodeFrames(rows)));
    const before = statSync(source).size;

    const report = await slimSessionLog(source, { backupRoot: join(root, 'backups') });
    assert.equal(report.replaced, 3);
    assert.equal(report.beforeEvents, rows.length);
    assert.equal(report.afterEvents, rows.length);
    assert.ok(report.afterBytes < before, 'the stored log got smaller');
    assert.equal(statSync(report.backup).size, before, 'the backup is the original bytes');

    const after = frameLines(decodeFrames(readFileSync(source)));
    assert.deepEqual(verifyRows(after), []);
    assert.equal(after[0], rows[0]);
    assert.equal(after[7], rows[7]);
    assert.equal(after[8], rows[8]);
    assert.deepEqual(JSON.parse(after[2]).data, { v: 1 });

    const backupRows = frameLines(decodeFrames(readFileSync(report.backup)));
    assert.deepEqual(backupRows, rows);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('a dry run reports the shrink and writes nothing', async () => {
  const root = mkdtempSync(join(tmpdir(), 'slim-ledger-dry-'));
  try {
    const sessionDir = join(root, 'project', 'session-slim-test');
    const source = join(sessionDir, 'session.v4.jsonl.zstd');
    const rows = makeLog();
    const { mkdirSync, writeFileSync } = await import('node:fs');
    mkdirSync(sessionDir, { recursive: true });
    writeFileSync(source, Buffer.concat(encodeFrames(rows)));
    const before = statSync(source).size;
    const report = await slimSessionLog(source, { backupRoot: join(root, 'backups'), dryRun: true });
    assert.equal(report.dryRun, true);
    assert.equal(report.replaced, 3);
    assert.ok(report.afterBytes < before);
    assert.equal(statSync(source).size, before, 'the stored log is untouched');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('a log with no ledger rows is reported as skipped, not rewritten', async () => {
  const root = mkdtempSync(join(tmpdir(), 'slim-ledger-none-'));
  try {
    const sessionDir = join(root, 'project', 'session-slim-test');
    const source = join(sessionDir, 'session.v4.jsonl.zstd');
    const rows = [JSON.stringify(HEADER), numbered('turn/start', 1, { turn: 1 })];
    const { mkdirSync, writeFileSync } = await import('node:fs');
    mkdirSync(sessionDir, { recursive: true });
    writeFileSync(source, Buffer.concat(encodeFrames(rows)));
    const before = statSync(source).size;
    const report = await slimSessionLog(source);
    assert.equal(report.skipped, 'no ledger rows');
    assert.equal(statSync(source).size, before);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('a held write lock stops the rewrite unless it is forced', async () => {
  const root = mkdtempSync(join(tmpdir(), 'slim-ledger-lock-'));
  try {
    const sessionDir = join(root, 'project', 'session-slim-test');
    const source = join(sessionDir, 'session.v4.jsonl.zstd');
    const rows = makeLog();
    const { mkdirSync, writeFileSync } = await import('node:fs');
    mkdirSync(sessionDir, { recursive: true });
    writeFileSync(source, Buffer.concat(encodeFrames(rows)));
    writeFileSync(join(sessionDir, 'session.lock'), '');
    const before = statSync(source).size;
    await assert.rejects(() => slimSessionLog(source), /session\.lock/);
    assert.equal(statSync(source).size, before, 'the stored log is untouched');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
