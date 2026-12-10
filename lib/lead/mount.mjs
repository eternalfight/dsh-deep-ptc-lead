// Deep PTC Lead mode mount (docs/LEAD-CONTRACT.md §4, docs/GUARD-SPEC.md).
// Mounted as the preset row `dsh-deep-ptc-lead/lead` (lib/model.mjs deriveDeepPtc).
// Fault isolation: every layer below is individually best-effort - a layer that
// throws logs and disables only itself (same philosophy as the reachability guard).
import z from '@deepseek-ai/schemastery';
import { importHost } from '../host.mjs';
import { failOpen } from '../tool-policy.mjs';
import { isDeepPtcSession } from '../session-preset.mjs';
import { registerLeadLedger } from './ledger.mjs';
import { installLeadAnchor } from './anchor.mjs';
import { concurrencyGuard, delegationGuard, leadFalseCompletionGuard } from './guard.mjs';
import { DELEGATE_HEADING, leadPersonaText, replaceDelegateSection } from './persona.mjs';
import { liveRoster, makeIsLead, teamOn } from './team.mjs';
import { noteDisposed, notePresence } from './presence.mjs';

export const name = 'deep-ptc-lead';
export const inject = ['tools', 'sessionProjections', 'jobs'];
// schemastery has no `enum()` and no `int()`: a literal union is `z.union([z.const(...)])`
// and an integer is `.step(1)`. Both are load-bearing — an unknown helper throws while the
// module is being imported, so the whole lead row fails to mount and the layer silently
// never runs (lib/lead/schema.test.mjs pins that this module still imports).
export const Config = z.object({
  // off: no anchor, no delegation guard, no persona swap (the false-completion
  // guard is separately owned by falseCompletionGuard and stays on by default).
  leadMode: z.union([z.const('off'), z.const('advise'), z.const('strict')]).default('advise'),
  maxDirectWrites: z.number().step(1).min(1).max(50).default(5),
  maxDirectFiles: z.number().step(1).min(1).max(20).default(3),
  maxOverridesPerTurn: z.number().step(1).min(1).max(10).default(3),
  // Hard cap on teammates WORKING at once (status running|provisioning): spawn
  // beyond it is denied in strict, flagged in advise. 0 disables the cap.
  maxConcurrentTeammates: z.number().step(1).min(0).max(16).default(2),
  idleNudgeMinutes: z.number().step(1).min(1).max(60).default(2),
  stallMinutes: z.number().step(1).min(1).max(120).default(5),
  falseCompletionGuard: z.boolean().default(true),
  // idle roll-calls also file one-shot schedule self-wakes so the ⚠ lands even
  // while the lead generates no steps; off degrades to next-pre-step nudges.
  idleWake: z.boolean().default(true),
  // Auto-continuation (lib/lead/continuation.mjs): a turn that ends at the model's
  // output limit is resumed with one message instead of waiting for a human to
  // type "继续". 0 disables it. Kept small on purpose - a model that cannot finish
  // would otherwise loop forever on the user's tokens.
  maxAutoContinues: z.number().step(1).min(0).max(50).default(8),
  // Night shift (lib/lead/night.mjs): an unattended run the lead starts from the
  // conversation, and that four hard budgets stop on its own. No schedule and no
  // card: only a turn in which the user spoke may start one.
  night: z.object({
    enabled: z.boolean().default(true),
    maxHours: z.number().step(1).min(1).max(24).default(8),
    maxRounds: z.number().step(1).min(1).max(200).default(60),
    idleRounds: z.number().step(1).min(1).max(10).default(3),
    repeatErrors: z.number().step(1).min(1).max(10).default(3),
  }).default({}),
});

export async function apply(ctx, config) {
  const langOf = () => ctx.get('ptcRuntime')?.language;
  // The guards ask teamsOf(agent) for {tasks, self, members}: tasks come from the
  // Team service, members from the live subagent tree (listMembers was removed).
  const teamsOf = agent => {
    const teams = ctx.get('agentTeams');
    return {
      listTasks: caller => teams?.listTasks?.(caller),
      selfName: agent?.session?.id,
      members: rosterOf(agent),
    };
  };
  // Lead identity comes from the subagent tree, not from Team membership:
  // `agentTeams.tryMembership/membership` were removed when Team moved onto
  // ordinary subagents, and reading them made every guard silently stand down.
  // lib/lead/team.mjs owns the live predicates (docs/LEAD-CONTRACT.md §2).
  const isLeadAgent = makeIsLead(ctx);
  // Live roster for guards that need "who is on my team right now".
  //
  // The roster cannot come from the live tree alone: the host disposes a
  // continuable child as soon as it settles, so between turns the tree is empty -
  // exactly when a spawn burst begins. The tree was empty, the roster collapsed to
  // the ledger fallback (every row `unknown`), countBusy counted 0, and the cap was
  // never reached: 27 spawns were issued while 6 children were mid-turn under a cap
  // of 4, with zero denials. lib/lead/presence.mjs keeps the host's last statement
  // about each teammate from the agent lifecycle events below, so `inactive` (not
  // working) stays distinct from `unknown` (nobody knows), and the guard can count.
  const rosterOf = (agent, fallback) => liveRoster(ctx, agent, fallback);
  try {
    ctx.on('agent/created', ({ agent }) => notePresence(ctx, agent, agent?.status));
    ctx.on('agent/status', ({ agent, status }) => notePresence(ctx, agent, status));
    ctx.on('agent/disposed', ({ agent }) => noteDisposed(ctx, agent));
  } catch (error) {
    ctx.logger?.warn?.('Deep PTC: teammate presence listeners failed (%s); the roster falls back to the live tree only', error?.message ?? error);
  }

  let ledger;
  try {
    ledger = await registerLeadLedger(ctx, config);
  } catch (error) {
    ctx.logger?.warn?.('Deep PTC: lead ledger failed to mount (%s); lead layer disabled for this host', error?.message ?? error);
    return;
  }

  // The night shift lives in its own projection (lib/lead/night.mjs), installed below
  // with the other optional layers, while the anchor is mounted above them. The anchor
  // therefore reads it through this late-bound reader: it answers blankNight() until the
  // layer is up, which renders as "no shift", and keeps answering that if it never mounts.
  let readNight = () => null;
  try {
    const night = await import('./night.mjs');
    if (typeof night?.nightRuntime?.read === 'function') {
      readNight = session => night.nightRuntime.read(session);
    }
  } catch { /* the anchor simply has no shift line */ }

  // Say out loud that the layer is up, and with which policy. A silent mount is
  // indistinguishable from a dead one from the outside: the layer shipped broken
  // for several releases while every log line stayed empty, because a module
  // that throws at Config evaluation never reaches a warn() of its own.
  ctx.logger?.info?.('Deep PTC: lead layer mounted (leadMode=%s, maxConcurrentTeammates=%s)',
    config.leadMode ?? 'advise', config.maxConcurrentTeammates ?? 2);

  // Guards read the ledger only for actual leads; everyone else sees undefined
  // and the guard falls through (fault-isolated by failOpen as well).
  const ledgerOf = agent => (isLeadAgent(agent) ? ledger.of(agent) : undefined);

  ctx.tools.guard(failOpen(ctx, 'lead false-completion guard',
    leadFalseCompletionGuard(config, ledgerOf, teamsOf, langOf)));

  if (config.leadMode !== 'off') {
    try {
      // The anchor message must be built by the runtime's own constructor when it has
      // one: it mints the message id and role and freezes the result (dsh-llm
      // message.ts). Resolution is best-effort - a linked profile only routes
      // peer-declared names, so this is usually undefined - and anchor-message.mjs
      // then mints the same shape locally. Never switch the anchor off over it: that
      // is how the anchor silently disappeared before.
      const createUserMessage = await importHost('@deepseek-ai/dsh-llm')
        .then(module => module.createUserMessage).catch(() => undefined);
      installLeadAnchor(ctx, ledger, {
        ...config, isLead: isLeadAgent, createUserMessage,
        readNight: session => readNight(session),
      });
    } catch (error) {
      ctx.logger?.warn?.('Deep PTC: lead anchor failed to mount (%s)', error?.message ?? error);
    }
    ctx.tools.guard(failOpen(ctx, 'lead delegation guard',
      delegationGuard(config, ledgerOf, teamsOf, langOf, durableAlert)));
    ctx.tools.guard(failOpen(ctx, 'lead concurrency guard', concurrencyGuard(
      { ...config, maxConcurrentTeammates: config.maxConcurrentTeammates ?? 2 },
      // Busy count must come from the live subagent tree: listMembers is gone,
      // and an unknown roster must not block a spawn (guard returns early).
      // Gated on lead identity like every other lead behaviour: a teammate
      // session gets undefined, so it is never capped by someone else's budget.
      agent => (isLeadAgent(agent) ? rosterOf(agent) : undefined),
      langOf,
      durableAlert,
      // Names the ledger has seen the lead use for a teammate. The live tree
      // disposes an idle continuable child, so a wake aimed at one resolves to
      // nothing there; without this list every such wake looked like a send to
      // a stranger and was allowed for free (observed: 53 wakes, zero denials,
      // four children running at once under a cap of two).
      agent => {
        const state = ledgerOf(agent);
        const rows = Array.isArray(state?.roster) ? state.roster : [];
        return rows.map(row => row?.name).filter(name => typeof name === 'string' && name !== '');
      },
    )));
    mountLeadPersona(ctx, config, isLeadAgent, langOf);
  }

  // Advise lines: the guard also mutates the live projection view, but that
  // mutation is not appended and dies on the next fold; this channel persists it.
  function durableAlert(agent, line) {
    const session = agent?.session;
    if (!session) return;
    ledger.mutate(session, state => {
      if (!Array.isArray(state.alerts)) state.alerts = [];
      if (!state.alerts.includes(line) && state.alerts.length < 4) state.alerts.push(line);
    });
  }

  // Watchdog / radar / compaction are separate optional layers: each is imported
  // dynamically so a missing or broken one never takes the rest of the lead layer down.
  for (const [file, install] of [
    ['./watchdog.mjs', 'installLeadWatchdog'],
    ['./radar.mjs', 'installLeadRadar'],
    ['./compaction.mjs', 'installLeadCompaction'],
    ['./night.mjs', 'installLeadNight'],
    ['./continuation.mjs', 'installLeadContinuation'],
  ]) {
    try {
      const mod = await import(file);
      // Awaited: several installers (night, continuation) are async and register their
      // own projection. Fire-and-forget made the second registration land at an
      // arbitrary microtask, so a caller could not tell a mounted layer from a dead
      // one, and a rejection inside an async installer escaped this catch entirely.
      if (typeof mod[install] === 'function') await mod[install](ctx, ledger, config);
    } catch (error) {
      if (error?.code !== 'ERR_MODULE_NOT_FOUND') {
        ctx.logger?.warn?.('Deep PTC: lead layer %s failed to mount (%s)', file, error?.message ?? error);
      }
    }
  }
}

// The official persona's "## Delegate deliberately" section is rewritten into
// "## You are the Team Lead" for lead agents only. composedPreset only returns a
// preset id (docs/HOST-PROBE.md), so the swap rides the system-prompt waterfall:
// the assembly being built for the current initiator's session is the one we edit.
function mountLeadPersona(ctx, config, isLeadAgent, langOf) {
  let warned = false;
  const warnOnce = error => {
    if (warned) return;
    warned = true;
    ctx.logger?.warn?.('Deep PTC: lead persona swap failed (%s); continuing with the standard persona', error?.message ?? error);
  };
  ctx.on('system-prompt/assemble', (assembly, context, next) => {
    void context;
    try {
      const agent = ctx.get('agents')?.currentInitiator?.();
      if (agent && isLeadAgent(agent) && isDeepPtcSession(ctx, agent.session)) {
        const leadText = leadPersonaText(langOf(), { team: teamOn(ctx, agent) });
        for (const section of assembly?.sections ?? []) {
          if (typeof section?.text === 'string' && section.text.includes(DELEGATE_HEADING)) {
            const replaced = replaceDelegateSection(section.text, leadText);
            if (replaced !== section.text) section.text = replaced;
          }
        }
      }
    } catch (error) {
      warnOnce(error);
    }
    return next();
  });
}
