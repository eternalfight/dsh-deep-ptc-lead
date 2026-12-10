// Live teammate presence, kept independent of Agent residency.
//
// Why this file exists: `liveRoster` used to read the roster only from
// `agents.list()` plus the ledger. The host disposes a continuable child as soon
// as it settles (that is normal, not an error), so between turns - and, fatally,
// in the window between a spawn being accepted and the child registering - the
// live tree is EMPTY and the roster collapsed to the ledger fallback, where every
// row is written `status: 'unknown'`. `countBusy` only counts
// running|provisioning, so the count was 0 on every call while the cap was 4 and
// six children were actually mid-turn: every spawn passed. Observed 27 spawns
// issued while running >= cap in a single session, zero denials.
//
// The status of a teammate is not a property of its current residency; it is the
// last thing the host told us about it. So we listen to the host's own lifecycle
// events (agent/created, agent/status, agent/disposed), which carry the exact
// live Agent, resolve its tree root and model-facing name once, and keep the last
// observation. A settled child that the host unloaded still reports `inactive`
// here (it is not working right now) instead of `unknown` (nobody knows), which is
// the distinction the guard needs.
//
// Everything is defensive: a broken host API degrades to "no presence", never to
// a throw inside a tool call or an event listener.

import { rootOf } from './team.mjs';

const REGISTRY = new Map(); // rootSessionId -> Map<name, {status, at, id}>

// A child whose last observation is older than this and which holds no open turn
// is treated as settled rather than as occupying a slot forever. It is a cap on
// memory, not a guess about work: the host re-reports `running` when a turn opens,
// so a live worker can never age out of the count.
const PRESENCE_STALE_MS = 6 * 60 * 60 * 1000;

function bucket(rootId) {
  let map = REGISTRY.get(rootId);
  if (map === undefined) {
    map = new Map();
    REGISTRY.set(rootId, map);
  }
  return map;
}

function identityOf(agent) {
  const session = agent?.session;
  if (!session) return undefined;
  return session.id ?? agent?.id ?? session.header?.id;
}

// Resolve {rootId, name} for one live agent without throwing.
export function describeMember(ctx, agent) {
  try {
    const id = identityOf(agent);
    if (id === undefined) return undefined;
    const root = rootOf(ctx, agent);
    const rootId = identityOf(root);
    if (rootId === undefined) return undefined;
    const names = ctx.get?.('subagents')?.namesOf?.(agent);
    const name = names?.self ?? agent?.session?.header?.id ?? id;
    if (typeof name !== 'string' || name === '') return undefined;
    return { rootId, name, id };
  } catch {
    return undefined;
  }
}

// Record the host's latest statement about one teammate. `status` is the host's
// own vocabulary (running|inactive) or a TeamMemberPhase (provisioning|failed).
export function notePresence(ctx, agent, status) {
  try {
    const slot = describeMember(ctx, agent);
    if (slot === undefined) return;
    // The root is never one of its own teammates.
    if (slot.name === 'lead') return;
    bucket(slot.rootId).set(slot.name, {
      status: typeof status === 'string' && status !== '' ? status : 'unknown',
      at: Date.now(),
      id: slot.id,
    });
  } catch { /* never break an event listener */ }
}

// The host unloaded the child. That says nothing about whether work is pending, so
// the row is kept (with its name) and downgraded to inactive: it is not executing,
// and it still must be visible to the guard as a known teammate.
export function noteDisposed(ctx, agent) {
  notePresence(ctx, agent, 'inactive');
}

export function forgetRoot(rootId) {
  if (rootId !== undefined) REGISTRY.delete(rootId);
}

// Teammates last seen under this root, newest first. Rows older than
// PRESENCE_STALE_MS are dropped rather than reported.
export function presenceOf(rootId) {
  const map = REGISTRY.get(rootId);
  if (map === undefined) return [];
  const now = Date.now();
  const out = [];
  for (const [name, row] of map) {
    if (now - row.at > PRESENCE_STALE_MS) {
      map.delete(name);
      continue;
    }
    out.push({ name, status: row.status, id: row.id, at: row.at });
  }
  return out;
}

// Test seam: drop all recorded presence.
export function resetPresence() {
  REGISTRY.clear();
}
