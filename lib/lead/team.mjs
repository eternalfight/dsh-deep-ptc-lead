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

const LEAD_NAME = 'lead';

const rootOf = (ctx, agent) => {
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
// Source order: live subagent tree (authoritative), then the ledger's roster
// (names learned from list_agents rows), so a guard still sees something when
// the tree service is briefly unavailable.
export function liveRoster(ctx, agent, fallback = []) {
  const out = [];
  const seen = new Set();
  const push = (name, status, id) => {
    const label = typeof name === 'string' && name !== '' ? name : undefined;
    if (label === undefined || seen.has(label)) return;
    seen.add(label);
    out.push({ name: label, status: status ?? 'unknown', id });
  };

  try {
    const subagents = ctx.get?.('subagents');
    const root = rootOf(ctx, agent);
    const rootId = root?.session?.id ?? root?.id;
    const agents = ctx.get?.('agents');
    const live = typeof agents?.list === 'function' ? agents.list() : [];
    // Every live agent below the same root, with its live run status.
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
        push(names?.self ?? member?.session?.header?.id ?? member?.id, member?.status, member?.session?.id ?? member?.id);
      } catch { /* one bad member must not empty the roster */ }
    }
  } catch { /* tree unavailable: fall back below */ }

  if (out.length === 0 && Array.isArray(fallback)) {
    for (const row of fallback) push(row?.name, row?.status, row?.id);
  } else if (Array.isArray(fallback)) {
    // Merge instead of replacing: the live tree reports AgentStatus (idle|running)
    // while the ledger roster carries the host's TeamMemberPhase (provisioning|
    // active|failed). A teammate still provisioning has no running turn yet but
    // absolutely occupies a concurrency slot, so it must not be dropped here.
    for (const row of fallback) {
      const name = row?.name;
      if (typeof name !== 'string' || name === '' || seen.has(name)) continue;
      if (row.status === 'provisioning' || row.status === 'failed') push(name, row.status, row.id);
    }
  }
  return out;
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
