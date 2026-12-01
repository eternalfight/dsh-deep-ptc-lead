// Compaction preservation - measured conclusion, kept as an explicit no-op layer
// (docs/HOST-PROBE.md §5, task-5).
//
// The plan originally wanted the Lead ledger wrapped into the compaction summary
// so the role survives compression. Measured against the live host: there is NO
// compaction-completion event to hook (the events catalog only carries
// `compaction/summary-error`, and the compaction service exposes
// compactIfNeeded/compactNow/compactRegion with no post-pass), and the
// compaction service is not a waterfall slot a plugin can wrap. So a
// "wrap the summary" module is impossible as designed.
//
// The requirement itself is already satisfied by construction: the identity
// anchor (lib/lead/anchor.mjs) re-injects the full 【LEAD LEDGER】 block into
// EVERY agent/pre-step, and the ledger state is folded from the durable session
// event log, not from the model context. Compaction can therefore never remove
// the lead's identity, objective, roster, board or job tracking - the step that
// follows a compaction is just another step with a fresh anchor.
//
// This module exists so the mount table in lib/lead/mount.mjs documents the
// decision instead of silently omitting a planned layer, and so
// scripts/check.mjs or docs can cite describeCompactionFinding().
export function installLeadCompaction() {
  return { dispose() {} };
}

export function describeCompactionFinding() {
  return '宿主无 compaction 完成事件、compaction 服务非包装位——保留条款改由 anchor 每步重注入 + 台账从会话日志折叠天然满足（docs/HOST-PROBE.md §5）。';
}
