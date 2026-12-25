import type { Area } from "@intentic/sandbox-contract/schemas/areas";
import type { Capability } from "@intentic/sandbox-contract/schemas/capabilities";
import type { AccessProfile } from "@intentic/sandbox-contract/schemas/access-profiles";
import type { CredentialGate } from "@intentic/sandbox-contract/schemas/secrets";
import type { ResolvedReasoning } from "@intentic/sandbox-contract/schemas/endpoint-reasoning";
import type { Role } from "@intentic/sandbox-contract/schemas/roles";
import type { Rule, SandboxSettings } from "@intentic/sandbox-contract/schemas/settings";
import type { TurnNote } from "@intentic/sandbox-contract/events/transcript";
import type { Services } from "../../../composition.js";
import { readRolePrompt } from "../../../roles/role-kit.js";
import type { ShortMemory } from "@intentic/constants/memory-room";
import type { ServiceabilityDeps } from "../../../usage/serviceability/serviceability.js";
import { declaredChecks, repoCheckRules } from "../../../rules/repo-checks.js";
import { standing } from "../../../rules/rules.js";
import { createCredentialGrants, type CredentialGrants } from "../../../secrets/credential-grants.js";
import type { AccountReach, ConversationReach } from "../../../secrets/credential-reach.js";
import type { ToolCeiling } from "@intentic/sandbox-contract/schemas/tool-ceiling";
import { LANDING_CHECKS_NOTE } from "../../prompt/checks-note.js";
import { resolveWithin } from "../../../workspace/files/workspace-files-paths.js";
import type { ProjectSetupStatus } from "../../../workspace/layout/workspace-setup.js";
import { contextNoteIfDue } from "../../context/conversation-context.js";
import { type FreshFacts, freshFactsIfAny } from "../../context/fresh-session.js";
import { homeNoteIfDue } from "../../../conversations/home/home-policy.js";
import type { AccountRoute } from "../../providers/accounts/blocked-account.js";
import { cacheCold, placeCold } from "../../providers/accounts/account-placement.js";
import { offUnservable } from "../placement/remembered-account.js";
import { type ReachedRoute, routeWithinReach } from "./account-reach.js";
import { handPicked } from "../turn/holds/spent-door.js";
import { endpointIdOf } from "@intentic/sandbox-contract/models/agent-catalog";
import { type NoTurn, noTurnOf } from "../../../endpoints/endpoint-catalog.js";
import { endpointConfigOf } from "../../../endpoints/local-model.js";
import { routingFor } from "../../../conversations/registry/routing.js";
import { type DeclaredWindow, servedEndpointModel, windowOf } from "../../prompt/window/context-budget.js";
import { workspaceMapNote } from "@intentic/agent-context/workspace-map";
import { workspaceMemoryFiles, workspaceMemoryNote } from "../../prompt/workspace-memory.js";
import { pinnedAccount } from "../../../conversations/registry/agents-store.js";
import type { ConversationTurn, RoutedTurn } from "../../../seams/turn-starter.js";
import type { TurnContext } from "../../providers/adapter.js";
import type { PrivacyRefusal } from "@intentic/sandbox-contract/schemas/privacy-egress";
import { liveRunOf } from "../../../conversations/actor/conversation-holdings.js";
import { opt } from "../../../opt.js";
import { armKeyOf, type ConversationEntry, notesDue, type TurnPremise, type TurnRuntime, premiseOf, turnRuntime } from "./turn-premise.js";
import type { HarnessProfileFacts } from "@intentic/sandbox-contract/models/harness/harness-profile";
import { harnessFactsOf } from "./harness-profile.js";
import { skillsUnseen, type TurnSkillCatalog, turnSkillCatalog } from "./turn-skills.js";
import { runtimeRoute } from "../../../privacy/privacy-trust.js";
import { proceedsWithoutAsking } from "./proceed.js";
import { resolveGuardrail } from "@intentic/sandbox-contract/policy/guardrails/resolve";
import type { GuardrailPosture, GuardrailRule } from "@intentic/sandbox-contract/schemas/guardrails";
import { childNoteFor } from "../../subagents/starting/child-preamble.js";
import { speakerNoteIfDue } from "../../context/speaker-note.js";

// Every read a turn is planned on, each timed under the `turn.plan.*` span diagnostics read and run beside the others
// wherever nothing orders them, so the decision after it is pure. A read that hinges on a decision waits for the premise.

// The resource budget held the turn (a person once per spell, background work once it waited out its deadline):
// nothing else is read.
export interface HeldTurnFacts {
    readonly held: { readonly message: string; readonly memory?: ShortMemory };
}

export interface AdmittedTurnFacts {
    // The workspace root as the daemon reaches it; a turn whose tree is anywhere else is isolated.
    readonly root: string;
    readonly entry: ConversationEntry | undefined;
    // The owner's own, before the checks the repositories declare join their rules.
    readonly settings: SandboxSettings;
    readonly repoChecks: readonly Rule[];
    // What the model publishes as its window; undefined for every native provider and an unknown endpoint model.
    readonly declared: DeclaredWindow | undefined;
    // Set where the endpoint's catalog marks the model as able to run one-shot jobs only, never a turn, or as writing no
    // text; absent for every native provider and every model nothing has said that of.
    readonly helperOnly?: { readonly label: string; readonly reason: NoTurn };
    // The reasoning profile the endpoint's Reasoning field declares for the model the turn resolves to (its default
    // where the turn names none), with that model's label for the refusal that names it. Absent for every native
    // provider and every model the field does not profile, whose effort the turn's runtime judges alone.
    readonly reasoning?: { readonly model: string; readonly profile: ResolvedReasoning };
    // The endpoint the turn would run on, by id, where nothing installed serves it any more: its capability was removed
    // since the conversation last ran there. Absent for every native provider and an endpoint still held.
    readonly endpointGone?: string;
    // Why the privacy shield refuses this turn: it is on, the provider is untrusted, and the runtime is one the gateway
    // cannot stand in front of. Absent: it may run.
    readonly privacyRefusal?: PrivacyRefusal;
    // Everything the owner installed, before any role or gate narrows it.
    readonly installed: readonly Capability[];
    // Dependency readiness of the main checkout; empty where the probe was skipped.
    readonly setup: readonly ProjectSetupStatus[];
    readonly roles: readonly Role[];
    readonly areas: readonly Area[];
    // The access profiles, for the areas a role's own fence it to (turn-premise.ts).
    readonly profiles: readonly AccessProfile[];
    // The conversation its prompt experiments' arms are drawn for: a spawned child's root (turn-premise.ts armKeyOf).
    readonly armKey?: string;
    // What the turn's harness profile is resolved from (decide/harness-profile.ts harnessFactsOf): the endpoint that
    // serves it, the served model's window and tool-call verdict, and the owner's overrides on its card.
    readonly harness: HarnessProfileFacts;
    // The skills the runtime's loader does not read, on a turn whose session holds no note of them; rendered once the
    // role is known, so a skill this turn may not use is never offered (honoured.ts).
    readonly skillCatalog: TurnSkillCatalog | undefined;
    readonly contextNote: TurnNote | undefined;
    // A fresh session's account of the work it started from (context/fresh-session.ts); absent for any other conversation.
    readonly fresh?: FreshFacts;
    // A home conversation's policy (conversations/home/home-policy.ts), on the turns that owe it; absent for any other.
    readonly homeNote?: TurnNote;
    // Whose words this is, in a sandbox several people write in (context/speaker-note.ts); absent everywhere else.
    readonly speakerNote?: TurnNote;
    // The other live conversations changing files this one changed and has not landed, those it was not told of yet
    // (conversations/files-in-flight.ts); absent when there are none.
    readonly inFlightNote?: TurnNote;
    // What the sandbox tells a spawned child with its brief (subagents/starting/child-preamble.ts); absent on every other turn.
    readonly childNote?: TurnNote;
    readonly gates: readonly CredentialGate[];
    // The releases this conversation held for those gates when they were read.
    readonly releases: CredentialGrants;
    // What everything this conversation acts for may spend, the role it wears included; outside it, nothing is
    // mounted and nothing is released.
    readonly reach: ConversationReach;
    // The same without the role: what the people and services it acts for allow whatever it wears. What lies between
    // the two is what switching it to another role could open (needs/kinds/grant-need.ts).
    readonly accessReach: ConversationReach;
    // The most its tools may be, from the same chain; the premise caps the role with it (turn-premise.ts).
    readonly ceiling: ToolCeiling | undefined;
    // The same without the role.
    readonly accessCeiling: ToolCeiling | undefined;
    // The card's own PROMPT.md, read only for a card whose prompt mode is `custom`.
    readonly rolePrompt: string | undefined;
    // The owner's standing instructions, from the root down to the start folder.
    readonly memoryNote: string | undefined;
    // Read only when the map is due, so present only on a turn that sends it.
    readonly mapNote: string | undefined;
    // What checks the work (nothing here, CI after a push); present only on a turn that owes it.
    readonly landingChecksNote: TurnNote | undefined;
    readonly sessionStore: string;
    // Whether its turns proceed without asking (decide/proceed.ts): its own answer, an ancestor's, or the guardrails'.
    readonly proceed?: boolean;
    // The owner's guardrail posture as the turn was planned, which its guidance says.
    readonly posture?: GuardrailPosture;
    // What the guardrails answer for a question asked while the owner is away (`agents.nightQuestions`).
    readonly awayRule?: GuardrailRule;
    // Where a turn goes when the account its conversation remembers is blocked, or when the people it works for may not
    // run it where it was routed (account-reach.ts); absent is `keep`.
    readonly accountRoute?: ReachedRoute;
}

export type TurnFacts = HeldTurnFacts | AdmittedTurnFacts;

// What the manifests hold, read together: nothing in here waits on another, and a read skipped is skipped for a fact
// the turn already carries.
const manifests = (
    services: TurnFactsDeps,
    input: ConversationTurn,
    context: TurnContext,
    entry: ConversationEntry | undefined,
    runtime: TurnRuntime,
) => {
    const { conversationId } = input;
    const { capabilities, conversationTurns } = runtime;
    // A session opened fresh, a home's (home-rollover.ts) or one the message asked for (`startFresh`), seeded from the
    // record rather than resumed: the notes its old session carried are not in this one, so they ride again.
    const openedFresh = context.base.spec.sessionId === undefined && (entry?.identity.home === true || input.startFresh === true);
    return Promise.all([
        // What the owner installed, not the role-filtered record, which answers what a runtime can do instead.
        services.perf.track("turn.plan.capabilities", {}, () => services.capabilities.list()),
        // Of the main checkout, which an isolated worktree only mounts; not for a runtime with its own deps server or a resumed session.
        capabilities.mcp === "full" || context.base.spec.sessionId !== undefined
            ? Promise.resolve([])
            : services.perf.track("turn.plan.deps", {}, () => services.dependencies.status()),
        // Unconditionally: an unattended wake naming nobody must still resolve to "no accounts".
        services.perf.track("turn.plan.roles", {}, () => services.roles.list()),
        // Both halves of the turn's fence, the conversation's and its role's, resolve through this.
        services.perf.track("turn.plan.areas", {}, () => services.areas.list()),
        // The skills the runtime's loader does not read (turn-skills.ts), with paths as the agent sees them, whenever its
        // session holds no earlier note of them.
        skillsUnseen(capabilities.skillDiscovery) && notesDue(conversationTurns, context.base.spec.sessionId, entry)
            ? services.perf.track("turn.plan.skills", {}, async () =>
                  turnSkillCatalog(
                      capabilities.skillDiscovery,
                      { localCwd: context.localCwd, effectiveCwd: context.effectiveCwd, builtIn: services.config.builtInSkillsDir },
                      await services.roles.list(),
                  ),
              )
            : Promise.resolve(undefined),
        services.perf.track("turn.plan.context", {}, () => contextNoteIfDue(services, input, entry, conversationTurns, openedFresh)),
        // Every turn, never cached: a check the owner switched off this morning must not keep running.
        services.perf.track("turn.plan.repo-checks", {}, () => repoCheckRules(services)),
        // After the checkout is composed, which is what says whether a fresh session was cut from its origin's work.
        entry?.identity.fresh === undefined
            ? Promise.resolve(undefined)
            : services.perf.track("turn.plan.fresh", {}, () => freshFactsIfAny(services, input.conversationId, entry, conversationTurns, openedFresh)),
        entry?.identity.home === true
            ? services.perf.track("turn.plan.home", {}, () => homeNoteIfDue(services, entry, conversationTurns, openedFresh, input.actsAs))
            : Promise.resolve(undefined),
        input.speaker?.kind === "person"
            ? services.perf.track("turn.plan.speaker", {}, () =>
                  speakerNoteIfDue(services, { conversationId, speaker: input.speaker }, notesDue(conversationTurns, context.base.spec.sessionId, entry)),
              )
            : Promise.resolve(undefined),
    ]);
};

// An unreadable policy withholds nothing here: anything that actually spends a credential refuses on its own read.
const gatesOf = (deps: Pick<Services, "credentialGates" | "logger">): Promise<readonly CredentialGate[]> =>
    deps.credentialGates.list().catch((error: unknown) => {
        deps.logger.warn({ err: error }, "credential gates: the approval policy could not be read, no capability is withheld this turn");
        return [];
    });

// A copy of the releases this conversation holds for the gated subjects, so the decision reads a value.
const releasesOf = (grants: CredentialGrants, gates: readonly CredentialGate[], conversationId: string): CredentialGrants => {
    const held = createCredentialGrants();
    for (const { subject } of gates) {
        const grant = grants.has(conversationId, subject);
        if (grant !== undefined) {
            held.grant(conversationId, subject, grant);
        }
    }
    return held;
};

// The start folder as the daemon reaches it; undefined for one the escape guard refuses.
const startOf = (context: TurnContext, premise: TurnPremise): string | undefined =>
    premise.startIn === undefined || premise.startIn === "" ? context.localCwd : resolveWithin(context.localCwd, premise.startIn);

// A refused start folder maps nothing and reads rules from the root.
const treeReads = (context: TurnContext, premise: TurnPremise): Pick<AdmittedTurnFacts, "memoryNote" | "mapNote"> => {
    const root = context.localCwd;
    const start = startOf(context, premise);
    return {
        memoryNote: workspaceMemoryNote({ root, cwd: start ?? root }),
        mapNote: premise.send.map && start !== undefined ? workspaceMapNote({ root, cwd: start }) : undefined,
    };
};

// A spawned child's opening note, read off the same tree its instructions are, on the turns that carry its brief. Not a
// span of its own: every other turn answers from one in-memory lookup, and a child's reads a folder or two.
const childNoteOf = (services: TurnFactsDeps, input: RoutedTurn, context: TurnContext, premise: TurnPremise, facts: { readonly runtime: TurnRuntime; readonly settings: SandboxSettings }): Promise<TurnNote | undefined> =>
    childNoteFor({ conversations: services.conversations, agents: services.agents, inFlight: services.inFlight, memoryFiles: workspaceMemoryFiles }, {
        conversationId: input.conversationId,
        prompt: input.prompt,
        sessionId: context.base.spec.sessionId,
        root: context.localCwd,
        start: startOf(context, premise) ?? context.localCwd,
        runtime: facts.runtime.capabilities.runtime,
        outputCleaners: facts.settings.outputCleaners,
    });

// Whether the cache the conversation's next turn would read has expired (account-placement.ts cacheCold), as its actor
// last heard: undefined state (a conversation this daemon has not run since it started) counts as cold.
const conversationCold = (services: Pick<TurnFactsDeps, "conversations">, conversationId: string): boolean => {
    const turn = services.conversations.state(conversationId)?.turn;
    return cacheCold(turn?.promptCache, turn?.lastAt, Date.now());
};

// Asked only for a turn on a conversation remembering an account, naming none or that one, so every other turn pays no
// read. An unreadable verdict routes as before: the credential then refuses on its own read if the account cannot serve.
// First off an account that cannot serve, pinned or not: one its organisation switched off (blocked-account.ts), then
// one the records call spent (account-placement.ts offSpentAccount); then, where the cache is cold and nobody pinned
// the account, onto one with clearly more room (account-placement.ts placeCold).
//
// A turn naming the account its conversation already runs on names nothing new (a re-run of a held turn, a Continue, a
// composer still holding the pick it made), so it is moved off that account where another can serve, as the remembered
// one is. Treated as a fresh attempt, a Continue after a refusal went back to the refused account and was refused again
// (2026-10-28). With nowhere else to go it is still the attempt it was, made with the one-token re-test rather than a
// whole turn (claude-seat-check.ts, forced): an answer lifts the mark and the turn runs there; the refusal again holds it
// before anything spawns, in the provider's own words. Only a turn naming ANOTHER account skips this.
//
// Except a person's own pick (`accountPicked`): the records are not always right (a limit reset claimed, a plan
// upgraded, a reading gone stale), and a turn moved off before anything was sent can never prove them wrong. A pick is
// pinned to the conversation first (switch-account.ts), so the turn it sends names the account the conversation already
// runs on: read as "nothing new", every press after a limit reset was moved to another account and nothing let the
// person run on the one they knew had room (2026-11-12). Such a turn goes where it was picked, and the provider's own
// answer decides. A turn the sandbox started by itself never forces (spent-door.ts sandboxStarted).
const accountRouteOf = async (services: TurnFactsDeps, input: RoutedTurn, entry: ConversationEntry | undefined): Promise<AccountRoute> => {
    const remembered = routingFor(entry?.profile, { agent: input.agent, harness: input.harness }).account;
    if ((input.account !== undefined && input.account !== remembered) || remembered === undefined || handPicked(input)) {
        return { kind: "keep" };
    }
    try {
        return await services.perf.track("turn.plan.account", { provider: input.agent }, async () => {
            // Off one that cannot serve, switched off or spent, by the one rule a window's question asks too (remembered-account.ts).
            const off = await offUnservable(services, { provider: input.agent, harness: input.harness, named: undefined, remembered, model: input.model });
            if (off.kind === "held" && input.account === remembered && (await services.claudeSeatCheck.recheck(remembered, { force: true }))) {
                return { kind: "keep" };
            }
            if (off.kind !== "keep") {
                return off;
            }
            const pinned = entry !== undefined && pinnedAccount(entry.profile) === remembered;
            return placeCold(services, {
                provider: input.agent,
                harness: input.harness,
                named: undefined,
                remembered,
                pinned,
                cold: pinned ? false : conversationCold(services, input.conversationId),
                model: input.model,
            });
        });
    } catch (error) {
        services.logger.warn({ err: error, account: remembered }, "account route: the account's state could not be read, the turn runs where it was routed");
        return { kind: "keep" };
    }
};

// Who a turn acts for before its conversation has recorded it: the person asking, the service it runs as. Begin records
// both, and planning must not lean on its order.
// `withRole` false asks what the people and services alone allow, whatever role the turn wears.
const principalsOfTurn = (
    input: RoutedTurn,
    withRole = true,
): [string | undefined, readonly string[], readonly string[], { readonly id: string | undefined }] => [
    input.conversationId,
    input.owner === undefined ? [] : [input.owner.email],
    input.runAs === undefined ? [] : [input.runAs],
    { id: withRole ? input.actsAs : undefined },
];

/** The AI accounts a turn may run on, its conversation's own list and its starters' read off the turn that opens it. */
export const accountReachOfTurn = async (services: Pick<Services, "accountReach">, input: RoutedTurn): Promise<AccountReach> => {
    const reach = await services.accountReach(...principalsOfTurn(input), { startedBy: input.actor, avoid: input.postures?.avoidAccounts });
    // A person's own pick for this turn is their newer word than an account they kept the conversation off.
    if (reach.kind === "all" || reach.avoided === undefined || !handPicked(input)) {
        return reach;
    }
    const { avoided: _overruled, ...granted } = reach;
    return granted;
};

// The route a turn takes once the people it works for have their say over the account (account-reach.ts): asked after
// the blocked-account route, which it can only narrow. Unreadable verdicts route as before, as above: the account the
// turn runs on is still one the reach was asked about, since the reach refuses rather than guesses when it cannot read.
const reachedRouteOf = async (
    services: TurnFactsDeps,
    input: RoutedTurn,
    entry: ConversationEntry | undefined,
    installed: readonly Capability[],
): Promise<ReachedRoute> => {
    const [route, reach] = await Promise.all([
        accountRouteOf(services, input, entry),
        accountReachOfTurn(services, input),
    ]);
    if (reach.kind === "all") {
        return route;
    }
    const turn = {
        provider: input.agent,
        named: input.account,
        remembered: routingFor(entry?.profile, input).account,
        model: input.model,
        // A local model rides the endpoint kind (`endpoint/<capability id>`); its weights spend nobody's allowance.
        free: installed.some((capability) => capability.kind === "localmodel" && capability.id === endpointIdOf(input.agent)),
    };
    return services.perf.track("turn.plan.account-reach", { provider: input.agent }, () => routeWithinReach(services, reach, turn, route));
};

/**
 * The account route alone, for a turn this sandbox sends to a runner (runner-account.ts): the runner plans the rest of it
 * there, where none of this sandbox's accounts are, so the very route gatherTurnFacts reads for a local turn is read here
 * on its own, over the same conversation record and the same installs.
 */
export const accountRouteFor = async (services: TurnFactsDeps, input: RoutedTurn): Promise<ReachedRoute> =>
    reachedRouteOf(
        services,
        input,
        services.agents.entry(input.conversationId),
        await services.perf.track("turn.plan.capabilities", {}, () => services.capabilities.list()),
    );

// Every seam the reads above reach.
export type TurnFactsDeps = ServiceabilityDeps &
    Pick<
    Services,
    | "agents"
    | "agentWorktrees"
    | "claudeSeatCheck"
    | "areas"
    | "capabilities"
    | "config"
    | "conversationGrants"
    | "credentialGates"
    | "credentialGrants"
    | "credentialReach"
    | "accountReach"
    | "conversations"
    | "toolCeiling"
    | "cursorStore"
    | "dependencies"
    | "endpointModels"
    | "logger"
    | "members"
    | "ownerEmail"
    | "resources"
    | "perf"
    | "roles"
    | "accessProfiles"
    | "privacyShield"
    | "sandboxSettings"
    | "workspace"
    | "guardrails"
> &
    Partial<Pick<Services, "inFlight">>;

/* AN ENDPOINT REMOVED UNDER A CONVERSATION (2026-11-09). Three conversations last ran on an endpoint whose capability was
   then removed. A Continue booked on each went out at the next boot, was accepted, set up, and three seconds later failed
   in the credential resolver with "Unknown model endpoint": an uncoded failure, so each stood in Attention as a crash
   with a Continue that could only fail the same way. Read here instead, off the same manifest the resolver reads, the
   turn is turned away at the door (turn-decision.ts, `endpoint-gone`): nothing is set up, it is kept whole, and every
   window offers another model as the way on. */
const goneEndpoint = (provider: TurnRuntime["provider"], installed: readonly Capability[]): string | undefined => {
    const id = endpointIdOf(provider);
    if (id === undefined) {
        return undefined;
    }
    const capability = installed.find((held) => held.id === id);
    return capability !== undefined && endpointConfigOf(capability) !== undefined ? undefined : id;
};

// Asked of every turn, since a policy can change between two of them: the shield's verdict on the route the turn's runtime
// reaches its provider by (privacy-trust.ts runtimeRoute).
const privacyRefusalOf = (services: Pick<Services, "privacyShield" | "perf">, runtime: TurnRuntime, conversationId: string): Promise<PrivacyRefusal | undefined> =>
    services.perf.track("turn.plan.privacy", { provider: runtime.provider }, () =>
        services.privacyShield.refusal({ provider: runtime.provider, conversationId, route: runtimeRoute(runtime.provider, runtime.harness) }),
    );

// The owner's guardrails as a turn reads them: the posture its guidance names, and what
// `agents.questions` and `agents.nightQuestions` answer, from one read of the document. A read that fails leaves the
// posture unsaid and answers from the service's snapshot, which until it has read anything is the stricter reading.
interface TurnGuardrails {
    readonly posture?: GuardrailPosture;
    readonly questions: GuardrailRule;
    readonly awayRule: GuardrailRule;
}
const guardrailsOf = async (services: Pick<TurnFactsDeps, "guardrails">): Promise<TurnGuardrails> => {
    // allow(silent-catch): the snapshot below answers, and the guidance names no posture it could not read.
    const state = await services.guardrails.read().catch(() => undefined);
    return state === undefined
        ? { questions: services.guardrails.rule("agents.questions").rule, awayRule: services.guardrails.rule("agents.nightQuestions").rule }
        : {
              posture: state.guardrails.posture,
              questions: resolveGuardrail(state.guardrails, "agents.questions").rule,
              awayRule: resolveGuardrail(state.guardrails, "agents.nightQuestions").rule,
          };
};

// The status line a turn waiting at the door for memory shows, up to ten minutes that read as a turn doing nothing before.
const ROOM_WAIT_STATUS = "memory-wait";

// Work nobody is waiting on is held here until there is room, its chat saying so; a child the budget already admitted is
// not judged again. A turn due at a moment (an automation's fire) waits until its own latest moment rather than the
// door's ten minutes. One a person pressed to send goes now, with what room there is: they read what it risks on the press.
const admitTurn = async (
    services: Pick<TurnFactsDeps, "conversations" | "resources">,
    input: RoutedTurn,
    context: TurnContext,
): ReturnType<TurnFactsDeps["resources"]["admit"]> => {
    const asked = { workload: "agentRuntime", owner: input.conversationId, actor: input.actor, ...opt("dueAt", input.due?.at) } as const;
    if (input.unattended !== true) {
        return services.resources.admit({ ...asked, attended: true });
    }
    if (input.pressed === true) {
        const admission = await services.resources.admit({ ...asked, attended: false, wait: { deadlineMs: 0, startsShort: () => true } });
        return admission.verdict === "refuse" && admission.startedShort === true ? { verdict: "run", waitedMs: admission.waitedMs } : admission;
    }
    const deadlineMs = input.due === undefined ? undefined : Math.max(0, input.due.latestAt - Date.now());
    const say = (text: string | null): void => liveRunOf(services.conversations, input.conversationId)?.push({ kind: "agent_status", key: ROOM_WAIT_STATUS, text });
    let waited = false;
    const onShort = (diagnosis: string): void => {
        waited = true;
        say(`Waiting for memory: ${diagnosis}. It starts by itself as soon as there is room.`);
    };
    try {
        return await services.resources.admit({ ...asked, attended: false, wait: { signal: context.base.signal, onShort, ...opt("deadlineMs", deadlineMs) } });
    } finally {
        if (waited) {
            say(null);
        }
    }
};

export const gatherTurnFacts = async (services: TurnFactsDeps, input: RoutedTurn, context: TurnContext): Promise<TurnFacts> => {
    // First, so a held turn costs no settings read, capability list, dependency probe or role load.
    const admission = await admitTurn(services, input, context);
    if (admission.verdict !== "run") {
        return { held: { message: admission.message, ...(admission.verdict === "refuse" && admission.memory !== undefined ? { memory: admission.memory } : {}) } };
    }
    const entry = services.agents.entry(input.conversationId);
    const runtime = turnRuntime(input, entry);
    // One read of the served model answers what the turn may compose, whether what it composed fits, and whether the
    // model may run a turn at all.
    const [settings, served, privacyRefusal, guardrails] = await Promise.all([
        context.settings ?? services.perf.track("turn.plan.settings", {}, () => services.sandboxSettings.get()),
        services.perf.track("turn.plan.window", { provider: runtime.provider }, () => servedEndpointModel(services, runtime.provider, input.model)),
        privacyRefusalOf(services, runtime, input.conversationId),
        services.perf.track("turn.plan.guardrails", {}, () => guardrailsOf(services)),
    ]);
    const declared = windowOf(served);
    const helperOnly = served === undefined ? undefined : noTurnOf(served.row);
    const [installed, setup, roles, areas, skillCatalog, contextNote, repoChecks, fresh, homeNote, speakerNote] = await manifests(
        services,
        input,
        context,
        entry,
        runtime,
    );
    // The stored releases are in before they are copied, so a yes from before a restart reaches this turn. The reach
    // names this turn's person beside the conversation's own: begin records them, and this must not lean on its order.
    const [gates, accountRoute, reach, accessReach, ceiling, accessCeiling, profiles] = await Promise.all([
        gatesOf(services),
        reachedRouteOf(services, input, entry, installed),
        services.credentialReach(...principalsOfTurn(input)),
        services.credentialReach(...principalsOfTurn(input, false)),
        services.toolCeiling(...principalsOfTurn(input)),
        services.toolCeiling(...principalsOfTurn(input, false)),
        services.accessProfiles.list(),
        services.credentialGrants.ready,
    ]);
    // Read once, so the decision re-deriving the premise from these facts draws the same arms.
    const armKey = armKeyOf(entry, (id) => services.agents.entry(id));
    const harness = harnessFactsOf(runtime.provider, input.model, installed, served?.row);
    const premise = premiseOf({ entry, settings, roles, areas, profiles, ceiling, armKey, harness }, input, runtime);
    // What checks the work, on the turns that owe it to a card that did not drop it (turn-premise.ts), where a repository
    // declares an end-of-turn check the owner adopted: the ones the harness runs as the turn stops (harness-hooks.ts). With
    // none, the note was ~950 characters of every opening message telling of checks that would never run (2026-11-30).
    const turnChecks = declaredChecks(standing(repoChecks, "turn.ending")).length > 0;
    const landingChecksNote = premise.send.landingChecks && turnChecks ? LANDING_CHECKS_NOTE : undefined;
    const card = premise.role.role;
    // Only a card that asked for its own prompt is read, so an ordinary turn pays nothing for it.
    const [rolePrompt, childNote] = await Promise.all([
        card?.systemPromptMode === "custom" ? readRolePrompt(services.workspace.root, card.id) : Promise.resolve(undefined),
        childNoteOf(services, input, context, premise, { runtime, settings }),
    ]);
    return {
        root: services.workspace.root,
        entry,
        settings,
        repoChecks,
        declared,
        ...opt("helperOnly", helperOnly === undefined || served === undefined ? undefined : { label: served.row.label, reason: helperOnly }),
        ...opt("reasoning", served?.row.reasoning === undefined ? undefined : { model: served.row.label, profile: served.row.reasoning }),
        ...opt("endpointGone", goneEndpoint(runtime.provider, installed)),
        ...opt("privacyRefusal", privacyRefusal),
        installed,
        setup,
        roles,
        areas,
        profiles,
        ...opt("armKey", armKey),
        harness,
        skillCatalog,
        contextNote,
        ...opt("fresh", fresh),
        ...opt("homeNote", homeNote),
        ...opt("speakerNote", speakerNote),
        // Read off the index in memory, no git: who else is changing what this conversation already changed.
        ...opt("inFlightNote", services.inFlight?.turnNote(input.conversationId)),
        ...opt("childNote", childNote),
        gates,
        releases: releasesOf(services.credentialGrants, gates, input.conversationId),
        reach,
        accessReach,
        ceiling,
        accessCeiling,
        rolePrompt,
        landingChecksNote,
        ...treeReads(context, premise),
        sessionStore: services.agentWorktrees.sessionStore(entry),
        proceed: proceedsWithoutAsking(guardrails.questions, entry, (id) => services.agents.entry(id)),
        ...opt("posture", guardrails.posture),
        awayRule: guardrails.awayRule,
        ...opt("accountRoute", accountRoute.kind === "keep" ? undefined : accountRoute),
    };
};
