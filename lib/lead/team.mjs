// Lead identity and roster, read from the LIVE host APIs.
//
// Why this file exists: the lead layer used to decide "am I the lead?" and
// "who is on my team?" from `agentTeams.tryMembership/membership/listMembers`.
// Those APIs no longer exist - the host moved Team onto the ordinary subagent
// tree (`rootOf`, `namesOf`, `listDescendants`) and `agentTeams` kept only
// `isEnabled/setEnabled/createTask/getTask/listTasks/updateTask`. Every guard
// therefore read `undefined`, concluded "not a lead", and silently stood down:
// the anchor was never injected, the delegation guard never fired, the persona
// was never swapped. The projection row still appeared (it registers
// unconditionally), which is why the layer looked mounted while doing nothing.
//
// Everything here is synchronous and defensive: a broken host API must degrade
// to "not a lead" / "roster unknown", never throw into a tool call.
import { isDeepPtcSession } from '../session-preset.mjs';
import { presenceOf } from './presence.mjs';

const LEAD_NAME = 'lead';

export const rootOf = (ctx, agent) => {
  try {
    return ctx.get?.('subagents')?.rootOf?.(agent) ?? agent;
  } catch {
    return agent;
  }
};

// A session is a lead session when it is the root of its own subagent tree:
// a root has no parentSession and was not started as a subagent. Team no longer
// carries a separate membership authority, so the tree is the only truth.
export function isTeamRoot(agent) {
  const session = agent?.session;
  if (!session) return false;
  const header = session.header ?? {};
  if (header.parentSession !== undefined) return false;
  if (header.origin === 'subagent') return false;
  return true;
}

// Deep-ptc sessions get the lead layer; a teammate runs the same preset, so the
// preset alone is not enough - the tree root test above separates them.
//
// DO NOT gate identity on `agentTeams.isEnabled()`. That method answers a
// different question: "did this Session switch the Team task-board tools on?"
// It is backed by a projection defaulting to `undefined`, and the host's own
// `defaultEnabled` is false, so it is false for almost every session that never
// called `setEnabled` - including sessions that spawn teammates through the
// ordinary `subagent` tool. Reading it as "not a lead" is what kept the whole
// layer dark while the projection row still appeared and made the mount look
// healthy: the anchor was never injected, the guards stood down, and the lead
// wrote everything itself (observed: 479 direct writes over 60 turns with an
// empty alert list).
//
// Identity is therefore structural only - deep-ptc preset plus the root of a
// subagent tree. Team enablement governs which tools the host offers, never
// whether this Agent leads.
export function makeIsLead(ctx) {
  return agent => {
    try {
      if (!agent?.session) return false;
      if (!isDeepPtcSession(ctx, agent.session)) return false;
      return isTeamRoot(agent);
    } catch {
      return false;
    }
  };
}

// Live roster in the shape the guards already consume: {name, status, id}.
//
// Source order, and why it is not "whatever is live right now":
//   1. the presence registry - the last thing the host told us about each
//      teammate through agent/created, agent/status and agent/disposed. A child
//      the host unloaded between turns is still a known teammate reporting
//      `inactive`; it must not vanish from the roster, and it must not degrade to
//      `unknown`, which the guard cannot count.
//   2. the live tree - authoritative when it has rows, and it refreshes presence
//      as a side effect. It is EMPTY whenever every child is settled, which is
//      precisely the moment a spawn burst starts, so it cannot be the only source.
//   3. the ledger roster - names learned from list_agents rows.
export function liveRoster(ctx, agent, fallback = []) {
  const rows = new Map(); // name -> {name, status, id}
  const put = (name, status, id) => {
    const label = typeof name === 'string' && name !== '' ? name : undefined;
    if (label === undefined) return;
    rows.set(label, { name: label, status: status ?? 'unknown', id });
  };

  const root = rootOf(ctx, agent);
  const rootId = root?.session?.id ?? root?.id;

  // 1. Presence first: it survives the host disposing a settled child.
  if (rootId !== undefined) {
    for (const row of presenceOf(rootId)) put(row.name, row.status, row.id);
  }

  // 2. The live tree is authoritative and overwrites presence when it has rows:
  // a child woken by send_message is running again, and a stale `inactive` must
  // not keep it out of the count. Ourside every other source.
  try {
    const subagents = ctx.get?.('subagents');
    const agents = ctx.get?.('agents');
    const live = typeof agents?.list === 'function' ? agents.list() : [];
    for (const member of live) {
      try {
        if (!member) continue;
        // Exclude the root by ID, not by reference: agents.list() and rootOf()
        // need not hand back the same object, and a root that slipped through
        // would spend a concurrency slot on the lead itself.
        const memberId = member?.session?.id ?? member?.id;
        if (member === root || (rootId !== undefined && memberId === rootId)) continue;
        const memberRoot = rootOf(ctx, member);
        const memberRootId = memberRoot?.session?.id ?? memberRoot?.id;
        if (memberRootId !== rootId) continue;
        const names = subagents?.namesOf?.(member);
        put(names?.self ?? member?.session?.header?.id ?? member?.id,
          member?.status, member?.session?.id ?? member?.id);
      } catch { /* one bad member must not empty the roster */ }
    }
  } catch { /* tree unavailable: presence above still stands */ }

  // 3. The ledger roster adds names the process has not seen live yet - most
  // importantly a teammate still provisioning, which holds a slot but has no
  // running turn. Its rows carry TeamMemberPhase, not AgentStatus, so only the
  // phases that really occupy a slot are merged; a row it learned from a bare
  // `subagent` call carries `unknown` and must not invent a busy teammate.
  // When nothing at all was observed (presence and tree both empty), the ledger
  // roster is the only witness there is, so it is taken as-is.
  if (Array.isArray(fallback)) {
    const only = rows.size === 0;
    for (const row of fallback) {
      const name = row?.name;
      if (typeof name !== 'string' || name === '' || rows.has(name)) continue;
      if (only || row.status === 'provisioning' || row.status === 'failed') put(name, row.status, row.id);
    }
  }
  return [...rows.values()];
}

// Busy = the teammate occupies a slot right now: a running turn, or still being
// provisioned. The host's AgentStatus only has idle|running, so 'provisioning'
// can only arrive from the TeamMemberPhase in team/member events; counting it
// keeps the cap honest during startup instead of letting a burst of spawns slip
// through while every new teammate is still coming up.
export function countBusy(members) {
  if (!Array.isArray(members)) return 0;
  return members.filter(member => member?.status === 'running' || member?.status === 'provisioning').length;
}

export { LEAD_NAME };

// Whether the host registered the team_task_* tools for this agent. The host gates
// them on `ctx.agentTeams.isEnabled(agent)`, so a session with Agent Teams off has
// no board tool at all - the prompt must not send the Lead looking for one. Any
// failure reads as "no team": advice is only ever wrong in one direction.
export function teamOn(ctx, agent) {
  try {
    return ctx?.get?.('agentTeams')?.isEnabled?.(agent) === true;
  } catch {
    return false;
  }
}
