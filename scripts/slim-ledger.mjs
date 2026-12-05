import { createHash } from 'node:crypto';
import { closeSync, copyFileSync, existsSync, mkdirSync, openSync, readFileSync, renameSync, statSync, unlinkSync, writeSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import zlib from 'node:zlib';

/**
 * Ledger row types this plugin has ever written into a session log. Both the
 * current name and the pre-rename one are matched, so a log written by either
 * build is slimmable.
 */
export const LEDGER_TYPES = new Set([
  'plugin:dsh-deep-ptc-lead/lead',
  'plugin:dsh-deep-ptc-mode/lead'
]);

const ZSTD_MAGIC = Buffer.from([0x28, 0xb5, 0x2f, 0xfd]);
const FRAME_TARGET_BYTES = 256 * 1024;
const TYPE_MARKERS = [...LEDGER_TYPES].map(type => `"${type}"`);
const SEQ_PREFIX = /^\{"type":"[^"]*","seq":(\d+),/u;

/** True when a raw record line is one of this plugin's ledger snapshots. */
export function looksLikeLedger(line) {
  for (const marker of TYPE_MARKERS) if (line.includes(marker)) return true;
  return false;
}

/** True when a parsed row is one of this plugin's ledger snapshots. */
export function isLedgerRow(row, types = LEDGER_TYPES) {
  return typeof row === 'object' && row !== null && types.has(row.type);
}

/**
 * The replacement for a ledger snapshot: the same envelope (type, seq, time,
 * ignorable) with a payload that parses as an empty ledger and folds as a
 * no-op, so replaying it changes nothing while costing about a hundred bytes.
 */
export function skeletonLine(row) {
  return JSON.stringify({
    type: row.type,
    seq: row.seq,
    time: row.time,
    data: { v: 1 },
    ignorable: true
  });
}

/** Split one decoded frame into its complete JSONL records. */
export function frameLines(text) {
  const lines = [];
  let start = 0;
  for (let index = text.indexOf('\n'); index !== -1; index = text.indexOf('\n', start)) {
    if (index > start) lines.push(text.slice(start, index));
    start = index + 1;
  }
  if (start < text.length) lines.push(text.slice(start));
  return lines;
}

/** Byte offsets of every Zstandard frame in a buffer. */
export function frameOffsets(raw) {
  const offsets = [];
  for (let at = raw.indexOf(ZSTD_MAGIC, 0); at !== -1; at = raw.indexOf(ZSTD_MAGIC, at + 4)) offsets.push(at);
  return offsets;
}

/**
 * Yield one record at a time out of a whole multi-frame Zstandard log, so a
 * gigabyte of plaintext is never held as one string.
 */
export function* frameLineIterator(raw) {
  const offsets = frameOffsets(raw);
  if (offsets.length === 0) throw new Error('not a Zstandard session log: no frame magic found');
  const bounds = [...offsets, raw.length];
  const decoder = new TextDecoder();
  let carry = '';
  for (let index = 0; index < offsets.length; index += 1) {
    const text = carry + decoder.decode(zlib.zstdDecompressSync(raw.subarray(bounds[index], bounds[index + 1])), { stream: true });
    carry = '';
    let start = 0;
    for (let newline = text.indexOf('\n'); newline !== -1; newline = text.indexOf('\n', start)) {
      if (newline > start) yield text.slice(start, newline);
      start = newline + 1;
    }
    carry = text.slice(start);
  }
  carry += decoder.decode();
  if (carry.length > 0) yield carry;
}

/** Decode a whole multi-frame Zstandard file into one string. Small logs only. */
export function decodeFrames(raw) {
  const parts = [];
  for (const line of frameLineIterator(raw)) parts.push(line);
  return parts.join('\n') + '\n';
}

/**
 * Rewrite the records of a decoded log: every ledger snapshot except the last
 * becomes a skeleton, because only the final snapshot decides the projected
 * state. Every other record is passed through byte for byte, and no record is
 * dropped or reordered, so `seq` stays equal to the record index and every
 * `sourceEventSeqs` reference keeps pointing at the same event.
 *
 * @param rows - decoded JSONL records in file order.
 * @param options - `ledgerTypes` overrides the matched types.
 * @returns the rewritten records and what changed.
 */
export function slimRows(rows, options = {}) {
  const types = options.ledgerTypes ?? LEDGER_TYPES;
  const ledgerIndexes = [];
  rows.forEach((row, index) => {
    if (!looksLikeLedger(row)) return;
    if (isLedgerRow(safeParse(row), types)) ledgerIndexes.push(index);
  });
  const keep = ledgerIndexes.length === 0 ? -1 : ledgerIndexes[ledgerIndexes.length - 1];
  const rewritable = new Set(ledgerIndexes);
  let replaced = 0;
  let saved = 0;
  const out = rows.map((row, index) => {
    if (!rewritable.has(index) || index === keep) return row;
    const skeleton = skeletonLine(safeParse(row));
    replaced += 1;
    saved += Buffer.byteLength(row) - Buffer.byteLength(skeleton);
    return skeleton;
  });
  return { rows: out, replaced, saved, kept: keep, ledgerRows: ledgerIndexes.length };
}

/** Parse a record, returning undefined when it is not a JSON object. */
export function safeParse(text) {
  try {
    const value = JSON.parse(text);
    return typeof value === 'object' && value !== null ? value : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Check the rewritten records the way the host's reader needs them: a header
 * first, then one numbered record per event, numbered from zero in order. The
 * host indexes events after the header, so the event at file row `i` carries
 * `seq = i - 1`; nothing here renumbers, it only proves the numbering is intact.
 */
export function verifyRows(rows) {
  const problems = [];
  if (rows.length === 0) problems.push('no records');
  const header = safeParse(rows[0] ?? '');
  if (header?.type !== 'session') problems.push(`first record is not a session header (${header?.type ?? 'unparsable'})`);
  rows.forEach((row, index) => {
    const parsed = safeParse(row);
    if (parsed === undefined) { problems.push(`record ${index} is not a JSON object`); return; }
    if (parsed.type === 'session') return;
    if (parsed.seq !== index - 1) problems.push(`record ${index} carries seq ${String(parsed.seq)} instead of ${index - 1}`);
  });
  return problems;
}

/** Write records back as a multi-frame Zstandard log, one header-only frame first. */
export function encodeFrames(rows) {
  return [...encodeLineStream(rows)];
}

/** Compress records into frames as they arrive, holding at most one frame of text. */
export function* encodeLineStream(lines, target = FRAME_TARGET_BYTES) {
  let parts = [];
  let bytes = 0;
  let first = true;
  for (const line of lines) {
    const text = `${line}\n`;
    parts.push(text);
    bytes += Buffer.byteLength(text);
    if (first || bytes >= target) {
      yield zlib.zstdCompressSync(Buffer.from(parts.join(''), 'utf8'));
      parts = [];
      bytes = 0;
      first = false;
    }
  }
  if (parts.length > 0) yield zlib.zstdCompressSync(Buffer.from(parts.join(''), 'utf8'));
}

/** sha256 over a list of records, used to prove untouched records stayed untouched. */
export function digestRows(rows) {
  const hash = createHash('sha256');
  for (const row of rows) hash.update(row).update('\n');
  return hash.digest('hex');
}

function stamp(date = new Date()) {
  const pad = value => String(value).padStart(2, '0');
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`;
}

/** Is another process holding this session's write lock right now? */
export function lockedNow(sessionDir) {
  return existsSync(join(sessionDir, 'session.lock'));
}

function ledgerVerdict(line, types) {
  if (!looksLikeLedger(line)) return undefined;
  const row = safeParse(line);
  return isLedgerRow(row, types) ? row : undefined;
}

/**
 * First pass: find the ledger rows, keep the digest of everything else, and
 * measure what the rewrite would save. Records are visited one at a time.
 */
function survey(raw, types) {
  const hash = createHash('sha256');
  let index = 0;
  let ledgerRows = 0;
  let saved = 0;
  let lastLedger = -1;
  let lastRow;
  let headerId;
  let badSeq;
  for (const line of frameLineIterator(raw)) {
    const row = ledgerVerdict(line, types);
    if (index === 0) headerId = safeParse(line)?.id;
    if (row === undefined) {
      hash.update(line).update('\n');
      if (index > 0) {
        const match = SEQ_PREFIX.exec(line);
        if (match === null || Number(match[1]) !== index - 1) badSeq ??= index;
      }
    } else {
      ledgerRows += 1;
      saved += Buffer.byteLength(line) - Buffer.byteLength(skeletonLine(row));
      lastLedger = index;
      lastRow = row;
    }
    index += 1;
  }
  return { rows: index, ledgerRows, saved, lastLedger, lastRow, headerId, untouched: hash.digest('hex'), badSeq };
}

/**
 * Slim one stored session log in place.
 *
 * The rewrite is staged: the new file is written beside the original under a
 * `.slim.tmp` name, verified by reading it back, the original is copied into
 * the backup root, and only then does a rename replace it. The rename fails on
 * Windows while another process holds the file open, which aborts the run with
 * the original still in place.
 *
 * @param source - path of the `session.v4.jsonl.zstd` to slim.
 * @param options - `backupRoot`, `dryRun`, `checkOnly`, `force`.
 * @returns a report of what changed.
 */
export async function slimSessionLog(source, options = {}) {
  const backupRoot = options.backupRoot ?? join(dirname(dirname(source)), 'session-backups');
  const types = options.ledgerTypes ?? LEDGER_TYPES;
  const before = statSync(source);
  const raw = readFileSync(source);
  const first = survey(raw, types);
  if (first.badSeq !== undefined) throw new Error(`refusing to rewrite ${source}: record ${first.badSeq} does not carry its own position as seq`);
  if (first.rows === 0) throw new Error(`refusing to rewrite ${source}: the log holds no records`);
  if (first.ledgerRows === 0) return { skipped: 'no ledger rows', source, bytes: before.size };
  const replaced = first.ledgerRows - 1;
  const rewritten = function* () {
    let index = 0;
    for (const line of frameLineIterator(raw)) {
      const row = index === first.lastLedger ? undefined : ledgerVerdict(line, types);
      index += 1;
      yield row === undefined ? line : skeletonLine(row);
    }
  };
  const report = {
    source,
    ledgerRows: first.ledgerRows,
    replaced,
    keptSeq: first.lastRow?.seq ?? null,
    beforeBytes: before.size,
    beforeEvents: first.rows,
    afterEvents: first.rows,
    savedPlaintextBytes: first.saved,
    sessionId: first.headerId
  };
  if (options.dryRun === true || options.checkOnly === true) {
    let planned = 0;
    for (const frame of encodeLineStream(rewritten())) planned += frame.length;
    return { ...report, afterBytes: planned, dryRun: true };
  }
  const sessionDir = dirname(source);
  if (lockedNow(sessionDir) && options.force !== true) throw new Error(`${source} is locked by a running process (session.lock present); close that Session or pass --force`);

  const target = `${source}.slim.tmp`;
  const handle = openSync(target, 'w');
  let written = 0;
  try {
    for (const frame of encodeLineStream(rewritten())) {
      writeSync(handle, frame);
      written += frame.length;
    }
  } finally {
    closeSync(handle);
  }

  const staged = readFileSync(target);
  const check = survey(staged, types);
  if (check.badSeq !== undefined || check.rows !== first.rows || check.ledgerRows !== first.ledgerRows) {
    unlinkSync(target);
    throw new Error(`staged rewrite failed its own check (rows ${check.rows} vs ${first.rows}, ledger ${check.ledgerRows} vs ${first.ledgerRows}${check.badSeq === undefined ? '' : `, seq broken at ${check.badSeq}`})`);
  }
  if (check.untouched !== first.untouched) {
    unlinkSync(target);
    throw new Error('staged rewrite changed records it was not meant to touch');
  }

  const folder = join(backupRoot, stamp(), first.headerId ?? 'session');
  mkdirSync(folder, { recursive: true });
  const backup = join(folder, 'session.v4.jsonl.zstd');
  copyFileSync(source, backup);
  try {
    renameSync(target, source);
  } catch (error) {
    unlinkSync(target);
    throw new Error(`could not replace ${source} (${error?.code ?? error}); the original is untouched and a copy is at ${backup}`);
  }
  return { ...report, backup, afterBytes: statSync(source).size, writtenBytes: written };
}


function parseArgs(argv) {
  const args = { paths: [], backupRoot: undefined, dryRun: false, checkOnly: false, force: false, json: false };
  for (let index = 0; index < argv.length; index += 1) {
    const value = argv[index];
    if (value === '--dry-run') args.dryRun = true;
    else if (value === '--check') args.checkOnly = true;
    else if (value === '--force') args.force = true;
    else if (value === '--json') args.json = true;
    else if (value === '--backup-root') { index += 1; args.backupRoot = argv[index]; }
    else if (!value.startsWith('--')) args.paths.push(value);
  }
  return args;
}

const USAGE = `Usage: node scripts/slim-ledger.mjs <session.v4.jsonl.zstd | session directory> [...]

Replaces every Lead ledger snapshot in a stored Session log except the last
one with a payload that replays as a no-op, so the Session still loads with
the same state while the file shrinks to the conversation it actually holds.
Records are never dropped, so seq stays equal to the record index and every
sourceEventSeqs reference keeps naming the same event.

  --dry-run            report what would change, write nothing
  --check               measure only; same report, no plan
  --force              rewrite even when session.lock is present
  --backup-root <dir>  where the untouched copy goes (default: <sessions>/session-backups)
  --json               print one JSON report per log`;

function resolveTargets(paths) {
  const files = [];
  for (const path of paths) {
    let info;
    try { info = statSync(path); } catch { throw new Error(`no such file or directory: ${path}`); }
    files.push(info.isDirectory() ? join(path, 'session.v4.jsonl.zstd') : path);
  }
  return files;
}

function human(bytes) {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} kB`;
  return `${bytes} B`;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.paths.length === 0) { console.log(USAGE); process.exitCode = 1; return; }
  for (const file of resolveTargets(args.paths)) {
    let report;
    try {
      report = await slimSessionLog(file, { backupRoot: args.backupRoot, dryRun: args.dryRun, checkOnly: args.checkOnly, force: args.force });
    } catch (error) {
      console.log(`failed  ${file}\n        ${error instanceof Error ? error.message : String(error)}`);
      process.exitCode = 1;
      continue;
    }
    if (report.skipped !== undefined) { console.log(`skipped ${file} (${report.skipped})`); continue; }
    if (args.json) { console.log(JSON.stringify(report)); continue; }
    const verb = report.dryRun === true ? 'would shrink' : 'shrunk';
    console.log(`${verb} ${file}`);
    console.log(`        ${human(report.beforeBytes)} -> ${human(report.afterBytes)} (${report.replaced} of ${report.ledgerRows} ledger rows replaced, last kept at seq ${String(report.keptSeq)}; ${report.beforeEvents} records unchanged)`);
    if (report.backup !== undefined) console.log(`        original kept at ${report.backup}`);
  }
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
