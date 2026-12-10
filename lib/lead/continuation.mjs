// Automatic continuation after an output-token cut (issue: a subagent stops dead
// at the model's output limit and waits for a human to type "继续").
//
// The host records the cut as `turn/end` with `reason.kind === 'max-tokens'`
// (dsh-session TurnEndReasonMap) and shows a hint in the chat UI, but nothing
// continues the turn: the agent goes idle with its answer truncated. The host
// does expose the primitive the manual path uses - `agent.followup(message)`
// splices a message into the next turn and wakes the driver, exactly what the
// composer does - so a plugin can continue the turn without touching the loop.
//
// Two deliveries exist on purpose:
//   followup(...)   wakes the agent (what a human's "继续" does)
//   inject(...)     appends context the next request sees, no wake
// We use followup because the whole point is to resume a stopped turn.
//
// Scope: only sessions of this plugin's preset (deep-ptc), and only agents that
// still exist in the registry - a disposed agent throws at admission and must be
// skipped, never patched around. Every continuation is counted on the session so
// a model that keeps hitting the cap cannot loop forever: after
// `maxAutoContinues` the layer stops and says so once.
//
// Fault isolation: this runs inside a session event listener, so every path is
// wrapped - a continuation must never break the session that triggered it.
import { isDeepPtcSession } from '../session-preset.mjs';

export const CONTINUE_MARK = '【自动续写】';

// Cap per turn: a long answer may legitimately need a few rounds (measured:
// session 755710b4 ended turns 1-5 all at max-tokens), but an unbounded loop
// would burn tokens forever on a model that cannot finish.
const DEFAULT_MAX = 8;

export function continuationText(lang, attempt, max) {
  const zh = `${CONTINUE_MARK}上一条回答在输出长度上限处被截断（已有输出保留）。请直接从中断处接着写，不要重复已经写过的内容，不要重新开头、不要复述任务。这是第 ${attempt}/${max} 次自动续写。`;
  const en = `${CONTINUE_MARK}The previous answer was cut at the output-token limit (its text is preserved). Continue exactly where it stopped: do not repeat what you already wrote, do not restart, do not restate the task. Auto-continuation ${attempt}/${max}.`;
  return String(lang ?? '').toLowerCase().startsWith('en') ? en : zh;
}

/**
 * Should this turn end trigger a continuation?
 * Pure so the rule is testable without a host.
 */
export function shouldContinue(event, { isEligible, countFor, max }) {
  if (event?.type !== 'turn/end') return false;
  if (event.data?.reason?.kind !== 'max-tokens') return false;
  if (!isEligible()) return false;
  return countFor() < max;
}

export function installLeadContinuation(ctx, ledger, config = {}) {
  void ledger;
  const configured = config.maxAutoContinues ?? DEFAULT_MAX;
  if (configured <= 0) return { dispose() {} };
  const max = Math.max(1, Math.min(50, configured));
  const lang = typeof config.lang === 'function' ? config.lang : () => undefined;
  // Per-session counter keyed by session id: no ledger write (this must work on
  // any deep-ptc session, including ones the lead layer never touched).
  const counts = new Map();

  const agentOf = id => {
    try {
      return ctx.get?.('agents')?.get?.(id);
    } catch {
      return undefined;
    }
  };

  const onTurnEnd = (session, event) => {
    try {
      if (event?.type !== 'turn/end') return;
      if (event.data?.reason?.kind !== 'max-tokens') return;
      const id = session?.id ?? session?.header?.id;
      if (!id) return;
      if (!isDeepPtcSession(ctx, session)) return;

      const used = counts.get(id) ?? 0;
      if (used >= max) {
        // Say it once per session so the truncation is not silently accepted.
        if (used === max) {
          counts.set(id, max + 1);
          try {
            ctx.logger?.info?.(
              'Deep PTC: auto-continuation stopped for %s after %s rounds (output limit keeps being hit)',
              id, max,
            );
          } catch {}
        }
        return;
      }

      const agent = agentOf(id);
      if (!agent || typeof agent.followup !== 'function') return;

      counts.set(id, used + 1);
      const text = continuationText(lang(), used + 1, max);
      // The host's own constructor when resolvable; otherwise the local mirror
      // (same shape dsh-llm documents), so this never degrades to "no continuation".
      const message = (config.createUserMessage ?? fallbackMessage)({
        content: [{ type: 'text', text }],
        source: { kind: 'deep-ptc-continue' },
      });
      try {
        agent.followup(message);
      } catch (error) {
        // A disposed agent, or admission refused the source kind: restore the
        // count so a transient failure does not consume the budget.
        counts.set(id, used);
        try {
          ctx.logger?.warn?.('Deep PTC: auto-continuation failed for %s (%s)', id, error?.message ?? error);
        } catch {}
      }
    } catch {
      // never break the session event bus
    }
  };

  const stop = typeof ctx.on === 'function' ? ctx.on('session/event', onTurnEnd) : undefined;
  if (typeof ctx.effect === 'function' && typeof stop === 'function') ctx.effect(() => stop);
  return { dispose: () => { try { stop?.(); } catch {} counts.clear(); } };
}

// Local mirror of dsh-llm createUserMessage for runtimes where the module is not
// resolvable from this plugin (the profile links only declared peers).
function fallbackMessage({ content, source }) {
  return Object.freeze({
    id: globalThis.crypto?.randomUUID?.() ?? `cont-${Date.now()}-${Math.random().toString(16).slice(2)}`,
    role: 'user',
    content,
    source,
  });
}
