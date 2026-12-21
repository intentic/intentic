import { compactedSinceLastTurn } from "../../../conversations/registry/agents-store.js";
import { type AccountRoute, heldForAccountMessage } from "../../providers/accounts/blocked-account.js";
import type { ReachedRoute } from "./account-reach.js";
import { routingFor } from "../../../conversations/registry/routing.js";
import type { AgentCapabilities } from "@intentic/sandbox-contract/models/agent-runtimes";
import { endpointIdOf, isTrialProvider } from "@intentic/sandbox-contract/models/agent-catalog";
import { decideEffort, type EffortDecision } from "@intentic/sandbox-contract/schemas/endpoint-reasoning";
import type { AgentHarness, AgentProvider, AgentTurn, RoutedAgentTurn } from "@intentic/sandbox-contract/schemas/agent";
import type { Capability } from "@intentic/sandbox-contract/schemas/capabilities";
import type { Rule, SandboxSettings, SystemPromptMode } from "@intentic/sandbox-contract/schemas/settings";
import type { TurnNote } from "@intentic/sandbox-contract/events/transcript";
import type { ToolCeiling } from "@intentic/sandbox-contract/schemas/tool-ceiling";
import { mayDelegate, roleCapabilities, rolePrompt, type TurnRole } from "../../../roles/roles.js";
import { roleLimitsRefusal } from "./role-limits.js";
import { withRepoChecks } from "../../../rules/repo-checks.js";
import { gatedCapabilities } from "../../../secrets/credential-gating.js";
import { withinReach } from "../../../secrets/credential-reach.js";
import { conversationFence } from "../../../areas/area-scope.js";
import type { TurnBriefing } from "../../prompt/turn-briefing.js";
import { composeWirePrompt } from "../../prompt/turn-preamble.js";
import { contextShortfall, windowFloorShortfall } from "../../prompt/window/context-budget.js";
import { helperOnlyRefusal } from "../../../endpoints/endpoint-catalog.js";
import { applyTrim, promptTrim, trimState, type TurnTrim, type TurnTrimState, turnTrim } from "../../prompt/window/context-trim.js";
import { spawnNote } from "../../subagents/spawn-note.js";
import type { TurnBase } from "../../providers/agent-request.js";
import { opt } from "../../../opt.js";
import { privacyTurnRefusal, type TurnContext, type TurnRefusal } from "../../providers/adapter.js";
import { TRIAL_ENDED } from "../../providers/routes/model-routes.js";
import type { TurnExperimentStamps } from "../turn/turn-plan.js";
import { experimentStamps } from "./experiments.js";
import { honoured, type TurnPrompt } from "./honoured.js";
import type { HarnessProfile } from "@intentic/sandbox-contract/models/harness/harness-profile";
import { profileSettings } from "./harness-profile.js";
import type { AdmittedTurnFacts, TurnFacts } from "./turn-facts.js";
import { type ConversationEntry, type TurnPremise, type TurnRuntime, premiseOf, turnRuntime } from "./turn-premise.js";

// Decides a turn from its facts with no I/O: who it acts as, what it may reach and is told, which arms it drew, and
// whether its window can hold what it would send. A refusal is a value; what the log owes rides beside either answer.

/** A move of the conversation onto another account of its provider, with both accounts' names. */
export type AccountMove = Extract<AccountRoute, { readonly kind: "move" }>;

// A line the daemon's log owes the decision; the planner writes it, since deciding performs no I/O.
export interface TurnWarning {
    readonly fields: Readonly<Record<string, unknown>>;
    readonly message: string;
}

// What the planner owes whatever the answer: the log's lines, and whether the spawn door is open, which is decided
// before the window is measured and so is armed even for a turn the window then refuses.
interface DecidedEffects {
    readonly warnings: readonly TurnWarning[];
    readonly spawn: boolean;
}

export type DecidedRefusal = TurnRefusal & DecidedEffects;

// What a turn is let through with: which arm serves it and what that arm is called with, plus what planning carries
// past the arm to the route.
export interface TurnDecision extends DecidedEffects {
    readonly ok: true;
    readonly provider: AgentProvider;
    readonly harness: AgentHarness;
    // As its arm is called with it: the conversation's latched account filled in where the turn named none.
    readonly input: RoutedAgentTurn;
    // Where the conversation is moved before this turn, and why (blocked-account.ts, account-placement.ts,
    // account-reach.ts); the planner records the move and says it in the chat.
    readonly accountMove?: AccountMove;
    // What every arm builds on, the composed request as its base.
    readonly context: TurnContext;
    // The manifest after the role's shelves and the owner's gates: the only list an arm may mount from.
    readonly granted: Capability[];
    // What the turn does not reach and why, by capability id: left out by its role (the accounts it speaks through,
    // or an access profile listing it), or held by a gate for a named approver. Recorded as the turn's standing, which
    // the needs door answers a turn's asks by.
    readonly withheldByRole: readonly string[];
    readonly withheldByGate: readonly string[];
    // Connected capability ids the people and services this conversation acts for were not given, whatever role it
    // wears; final, nothing raises for them.
    readonly withheldByReach: readonly string[];
    // The most its tools may be as the people and services it acts for are held to, whatever role it wears; final
    // like the reach (turn-standing.ts).
    readonly ceiling?: ToolCeiling | undefined;
    // The folders it may touch whatever role it wears: the fence it was born with. Undefined is the whole workspace.
    readonly accessFence: readonly string[] | undefined;
    // Where a failing command's dependencies are looked up, the start folder; the planner binds it to the live probe.
    readonly dependencyDir: string;
    readonly briefing: TurnBriefing;
    // What the window would not pay for and what it has taken so far; absent when nothing was trimmed.
    readonly contextTrim?: TurnTrimState;
    readonly experiments: TurnExperimentStamps;
}

// The owner's rules and the checks each repository declares for its own code, as the one list every reader takes.
const underRepoChecks = (settings: SandboxSettings, declared: readonly Rule[]): SandboxSettings =>
    declared.length === 0 ? settings : { ...settings, rules: withRepoChecks(settings.rules, declared) };

// The account the arm is called with, by the one routing rule (conversations/registry/routing.ts): the one the turn names, else
// the one its conversation runs on for this provider, else none, which the credential resolver answers by serviceability.
// A session resumes only under the account that minted it, so a turn naming none must not wander, except off an account
// that can no longer serve it (blocked-account.ts), onto the ready one the conversation is moved to.
export const routedInput = (input: RoutedAgentTurn, entry: ConversationEntry | undefined, route: ReachedRoute | undefined): RoutedAgentTurn => {
    const account = route?.kind === "move" || route?.kind === "pin" ? route.to : routingFor(entry?.profile, input).account;
    return account === undefined || account === input.account ? input : { ...input, account };
};

// What the log owes a turn moved off its conversation's account.
export const routeWarnings = (route: ReachedRoute | undefined, input: AgentTurn): TurnWarning[] => {
    if (route?.kind === "pin") {
        return [{ fields: { conversationId: input.conversationId, to: route.to }, message: "account: left to the pick, run on one the people it works for may use" }];
    }
    if (route?.kind !== "move") {
        return [];
    }
    const fields = { conversationId: input.conversationId, from: route.from, to: route.to, reason: route.reason };
    return [
        {
            fields,
            message:
                route.reach === true
                    ? "account: the people this conversation works for may not use its account, moving the conversation to one they may"
                    : route.cold === true
                      ? "account: the conversation's cache is cold, moving it to the account with clearly more room"
                      : "account: the conversation's account cannot serve, moving the conversation to one that can",
        },
    ];
};

/**
 * What the account route refuses a turn with, before anything spawns rather than sent into a certain refusal, its words
 * held: no account of the provider can serve it (`held`), or none the people the conversation works for may use
 * (`refused`, account-reach.ts). Undefined: it runs where routedInput says. A local turn's decision asks it first
 * (decideTurn), and so does a turn sent to a runner, whose account is decided here though it is planned there
 * (runner-account.ts).
 */
export const accountRefusal = (route: ReachedRoute | undefined, input: RoutedAgentTurn): DecidedRefusal | undefined => {
    if (route?.kind === "held") {
        const { account, reason } = route;
        const warning = { fields: { conversationId: input.conversationId, account, reason }, message: "account: no account of the provider can serve, turn held" };
        return { ok: false, code: "claude-not-entitled", message: heldForAccountMessage(input.agent, reason), account, warnings: [warning], spawn: false };
    }
    if (route?.kind === "refused") {
        const { account, message } = route;
        const warning = { fields: { conversationId: input.conversationId, provider: input.agent, account }, message: "account: outside what the people it works for may use, refused before sending" };
        return { ok: false, code: "account-not-allowed", message, ...opt("account", account), warnings: [warning], spawn: false };
    }
    return undefined;
};

// Taught through the `agents` CLI to runtimes with only a shell door, once, on the conversation's opening turn. A runtime
// the daemon's own tools reach (`mcp` full or tools: today every loop, in-process or through the MCP door) already carries
// the spawn tool.
export const spawnNoteFor = (spawn: boolean, runtime: Pick<TurnRuntime, "capabilities" | "conversationTurns">): string | undefined => {
    const { mcp } = runtime.capabilities;
    return spawn && mcp !== "full" && mcp !== "tools" && runtime.conversationTurns === 0 ? spawnNote() : undefined;
};

// What the SYSTEM prompt would have carried had the window paid for it. A custom prompt already dropped the guidance and
// a runtime with no system seam never had it.
const systemPieces = (capabilities: AgentCapabilities, mode: SystemPromptMode): TurnTrimState["system"] => ({
    guidance: mode !== "custom" && capabilities.instructions !== "none",
    // The owner's own prompt is never swapped, so a trim that would have shortened the base says nothing of it.
    base: mode !== "custom",
});

// The base a turn's profile runs on. The full one keeps the owner's setting; any other runs the Intentic base where the
// setting names Claude Code's whole preset, which is written for a model that can carry it. The owner's own prompt
// stands under every profile.
const profilePrompt = (prompt: TurnPrompt, profile: HarnessProfile): TurnPrompt =>
    profileSettings(profile).basePrompt !== "preset" && prompt.mode === "claude" ? { ...prompt, mode: "intentic" } : prompt;

// The window's filter applied to what the card composed. The request carries both prompt-side decisions on, so the
// adapter sheds the same guidance; the running state goes out to the route, which adds two notes after this.
const trimmed = (
    trim: TurnTrim | undefined,
    request: TurnBase,
    system: TurnTrimState["system"],
): { readonly request: TurnBase; readonly contextTrim?: TurnTrimState } => {
    if (trim === undefined) {
        return { request };
    }
    const { notes, state } = applyTrim(trimState(trim, system), request.spec.notes ?? []);
    return {
        request: { ...request, spec: { ...request.spec, notes, ...opt("contextTrim", promptTrim(trim)) } },
        ...opt("contextTrim", state),
    };
};

// The route's context with every answer planning resolved, so each arm reads the same ones.
const sharedContext = (
    context: TurnContext,
    facts: AdmittedTurnFacts,
    settings: SandboxSettings,
    premise: TurnPremise,
    runtime: TurnRuntime,
    trim: TurnTrim | undefined,
): TurnContext => ({
    ...context,
    // The merged rule list travels with the settings, so no reader asks a second question to learn what stands.
    settings,
    conversationTurns: runtime.conversationTurns,
    ...opt("toolSearch", premise.toolSearch),
    ...opt("toolHotSet", premise.toolHotSet),
    ...opt("contextPrune", premise.contextPrune),
    ...opt("compacted", compactedSinceLastTurn(facts.entry, runtime.conversationTurns) ? true : undefined),
    ...opt("contextTrim", trim),
    harnessProfile: premise.harnessProfile,
});

// The turn index only for a turn in a conversation; the map's size off the notes as they will be sent, trimmed. The
const experimentsOf = (
    facts: AdmittedTurnFacts,
    input: AgentTurn,
    runtime: TurnRuntime,
    premise: TurnPremise,
    sent: readonly TurnNote[] | undefined,
): TurnExperimentStamps =>
    experimentStamps(input.conversationId === undefined ? undefined : runtime.conversationTurns, {
        workspaceMap: { arm: premise.arms.map, notes: sent },
        toolSearch: { arm: premise.arms.toolSearch },
        stablePrompt: { arm: premise.arms.stablePrompt },
        coldTrim: undefined,
        toolHotSet: { arm: premise.arms.toolHotSet },
        guidanceOnDemand: { arm: premise.arms.guidanceOnDemand },
        contextPrune: { arm: premise.arms.contextPrune },
        meterLine: { arm: premise.arms.meterLine },
    });

// What the turn does not reach, and why: the role holds back the accounts it does not speak through and what its
// access profiles leave out that the people and services it acts for would allow, which another role could have;
// a gate holds what waits on an approver; the rest of access holds what nothing here could open.
const withheldOf = (
    facts: AdmittedTurnFacts,
    reachable: readonly Capability[],
    gated: readonly { readonly subject: string }[],
): Pick<TurnDecision, "withheldByRole" | "withheldByGate" | "withheldByReach" | "ceiling" | "accessFence"> => {
    const hard = withinReach(facts.installed, facts.accessReach).withheld.map((capability) => capability.id);
    const all = withinReach(facts.installed, facts.reach).withheld.map((capability) => capability.id);
    const accounts = facts.installed.filter((capability) => !reachable.includes(capability)).map((capability) => capability.id);
    return {
        withheldByRole: [...new Set([...accounts, ...all.filter((id) => !hard.includes(id))])],
        withheldByGate: gated.map((gate) => gate.subject),
        withheldByReach: hard,
        ...opt("ceiling", facts.accessCeiling),
        accessFence: conversationFence(facts.areas, facts.entry?.identity),
    };
};

// A turn acting as a card this workspace lacks runs with nothing, while its prompt still reads as if it had everything.
const roleWarnings = (role: TurnRole, input: AgentTurn): TurnWarning[] =>
    role.reason === "unknown-role"
        ? [{ fields: { actsAs: input.actsAs }, message: "role: no such card, this turn reaches no account and no tools" }]
        : [];

// Why a turn on a removed endpoint was refused, in words the owner can act on: what is gone, and the two ways on.
const endpointGoneRefusal = (id: string): string =>
    `The model endpoint "${id}" is no longer connected to this sandbox, so nothing was sent. ` +
    "Pick another model to carry on, or add it back as an Endpoint capability.";

// A tool list (an automation's `allowedTools`) is a boundary only where the runtime checks every call against it
// (AgentCapabilities.toolAllowlist); anywhere else the turn would run with that runtime's whole toolbox, so it is turned
// away before anything spawns and the words wait for a runtime that can keep the list.
const toolListRefusal = (input: RoutedAgentTurn, runtime: ReturnType<typeof turnRuntime>): DecidedRefusal | undefined => {
    if (input.allowedTools === undefined || runtime.capabilities.toolAllowlist) {
        return undefined;
    }
    const said = { provider: runtime.provider, harness: runtime.harness, tools: input.allowedTools.length };
    const warning = { fields: said, message: "tools: the turn carries a tool list its runtime cannot keep, refused before sending" };
    const message =
        `This turn may use only ${input.allowedTools.length === 0 ? "no tools" : input.allowedTools.join(", ")}, and ${runtime.provider} on this runtime cannot hold a turn to a tool list, ` +
        "so it was not sent. Run it on a model that runs on the Claude Code loop, or take the tool list off.";
    return { ok: false, code: "tools-unenforced", message, warnings: [warning], spawn: false };
};

// What a turn does with the effort it names, judged on the model it resolved to (facts.reasoning is that model's
// profile, the endpoint's default model where the turn named none) and the runtime that would send it; undefined where
// the runtime forwards no effort at all. honoured.ts applies the same verdict to what is sent.
const effortVerdict = (facts: AdmittedTurnFacts, runtime: TurnRuntime, effort: string | undefined): EffortDecision | undefined =>
    runtime.capabilities.effort ? decideEffort(effort, facts.reasoning?.profile, runtime.capabilities.runtime) : undefined;

// Where the effort a turn carried can be corrected: the automation that pinned it, when one did, and otherwise the chat's
// own setting and the pins a setup or a role keeps.
const effortSource = (input: RoutedAgentTurn): string =>
    input.origin === undefined
        ? "Pick one of those with /effort, or clear this chat's effort with /effort default; a model pinned in a setup or a role card takes its effort from that pin, so correct it there."
        : `The effort comes from automation "${input.origin.automationId}": correct the effort on its model pin, or clear it.`;

// Why a turn was refused over its effort, in words that name what the model takes and where the effort came from.
const effortRefusalMessage = (facts: AdmittedTurnFacts, input: RoutedAgentTurn, runtime: TurnRuntime, verdict: Extract<EffortDecision, { kind: "invalid" }>): string => {
    const model = facts.reasoning?.model ?? input.model ?? "This model";
    const endpoint = endpointIdOf(runtime.provider);
    const declared = facts.reasoning?.profile.allowedEfforts ?? [];
    const where = endpoint === undefined ? "" : ` (declared in the Reasoning field of the "${endpoint}" endpoint)`;
    const takes =
        verdict.allowed.length > 0
            ? `${model} takes only ${verdict.allowed.join(", ")} effort${where}`
            : `${model} takes only ${declared.join(", ")} effort${where}, none of which this loop can send; run it on OpenCode, which speaks to the endpoint directly`;
    return `${takes}, and this turn asked for ${verdict.effort}, so nothing was sent. ${effortSource(input)}`;
};

// A turn whose effort its model's profile does not list is refused before anything spawns: sent, the template refuses it
// in words that read as the model being gone.
const effortRefusal = (facts: AdmittedTurnFacts, input: RoutedAgentTurn, runtime: TurnRuntime, effort: string | undefined): DecidedRefusal | undefined => {
    const verdict = effortVerdict(facts, runtime, effort);
    if (verdict?.kind !== "invalid") {
        return undefined;
    }
    const said = { provider: runtime.provider, model: facts.reasoning?.model ?? input.model, effort: verdict.effort, allowed: verdict.allowed.join(",") };
    const warning = { fields: said, message: "effort: the model's endpoint does not list the turn's effort, refused before sending" };
    return { ok: false, code: "effort-invalid", message: effortRefusalMessage(facts, input, runtime, verdict), warnings: [warning], spawn: false };
};

// An effort taken off before sending (an unknown value, a tier the loop cannot say, anything under `omit`), said in the
// log so a stale pin can be found without the turn failing over it.
const effortWarnings = (facts: AdmittedTurnFacts, runtime: TurnRuntime, effort: string | undefined): TurnWarning[] => {
    const verdict = effortVerdict(facts, runtime, effort);
    return verdict?.kind === "send" && verdict.dropped !== undefined
        ? [{ fields: { provider: runtime.provider, runtime: runtime.capabilities.runtime, effort: verdict.dropped }, message: "effort: not one this route sends, dropped before the request" }]
        : [];
};

// What the model the turn resolved to cannot take, refused before anything spawns.
const servedModelRefusal = (facts: AdmittedTurnFacts, input: RoutedAgentTurn, runtime: TurnRuntime, effort: string | undefined): DecidedRefusal | undefined => {
    // The free trial, retired on 2026-12-21: a conversation, automation or default saved on it is turned away here,
    // whatever loop it names, before anything spawns, in the words that offer another model (model-routes.ts TRIAL_ENDED).
    if (isTrialProvider(runtime.provider)) {
        const warning = { fields: { conversationId: input.conversationId }, message: "trial: the turn names the retired free trial, refused before sending" };
        const { code, message } = TRIAL_ENDED;
        return { ok: false, code, message, warnings: [warning], spawn: false };
    }
    // The endpoint the conversation last ran on is no longer connected: nothing could serve the turn, so it is kept for
    // another model rather than started into the credential resolver's refusal.
    if (facts.endpointGone !== undefined) {
        const said = { conversationId: input.conversationId, provider: runtime.provider, endpoint: facts.endpointGone };
        const warning = { fields: said, message: "endpoint: the turn names a model endpoint no longer connected, refused before sending" };
        return { ok: false, code: "endpoint-gone", message: endpointGoneRefusal(facts.endpointGone), warnings: [warning], spawn: false };
    }
    // A model that can only write one-shot jobs is turned away at the door whatever the turn would carry: an agent turn
    // is tool calls, and a server that drops tools answers one with words that do nothing. The picker does not offer
    // such a model for chat; this holds every other way in (a restored tab, a pinned run role, a route).
    if (facts.helperOnly !== undefined) {
        const said = { provider: runtime.provider, model: input.model, reason: facts.helperOnly.reason };
        const warning = { fields: said, message: "model: helper jobs only, a turn on it was refused before sending" };
        return { ok: false, code: "model-helper-only", message: helperOnlyRefusal(facts.helperOnly.label, facts.helperOnly.reason), warnings: [warning], spawn: false };
    }
    // The effort is judged once the model is resolved (gatherTurnFacts read the served row), so an endpoint's default
    // model is held to its own profile like a named one.
    return effortRefusal(facts, input, runtime, effort);
};

export const decideTurn = (facts: TurnFacts, input: RoutedAgentTurn, context: TurnContext): TurnDecision | DecidedRefusal => {
    if ("held" in facts) {
        // Spread whole: the reading rides through to the composer's notice, which can only size a raise it was told.
        return { ok: false, code: "sandbox-memory-low", ...facts.held, warnings: [], spawn: false };
    }
    const refusedAccount = accountRefusal(facts.accountRoute, input);
    if (refusedAccount !== undefined) {
        return refusedAccount;
    }
    const runtime = turnRuntime(input, facts.entry);
    const unserved = servedModelRefusal(facts, input, runtime, context.base.spec.effort);
    if (unserved !== undefined) {
        return unserved;
    }
    // The privacy shield turns away a turn whose runtime it can't stand in front of while its provider is untrusted:
    // the words wait for a provider or a runtime the shield covers.
    if (facts.privacyRefusal !== undefined) {
        const said = { provider: runtime.provider, harness: runtime.harness };
        const warning = { fields: said, message: "privacy: the shield can't cover this runtime and the provider is untrusted, refused before sending" };
        return { ...privacyTurnRefusal(facts.privacyRefusal), warnings: [warning], spawn: false };
    }
    const unkept = toolListRefusal(input, runtime);
    if (unkept !== undefined) {
        return unkept;
    }
    const { capabilities } = runtime;
    const premise = premiseOf(facts, input, runtime);
    const { role, harnessProfile } = premise;
    // Asked of the role as worn: what a profile leaves a turn without is a budget, never a limit its runtime must hold.
    const unheld = roleLimitsRefusal(premise.wornRole, runtime);
    if (unheld !== undefined) {
        return unheld;
    }
    const warnings = [...roleWarnings(role, input), ...routeWarnings(facts.accountRoute, input), ...effortWarnings(facts, runtime, context.base.spec.effort)];
    // A profile that enforces the window turns away a model whose server declared less than it needs, with the fix.
    const cramped = windowFloorShortfall(facts.declared, profileSettings(harnessProfile).minimumWindow);
    if (cramped !== undefined) {
        const said = { provider: runtime.provider, model: input.model, window: cramped.window, needed: cramped.needed, profile: harnessProfile };
        const warning = { fields: said, message: "context: the model's window is under its harness profile's floor, refused before sending" };
        return { ok: false, code: "context-window-too-small", message: cramped.message, warnings: [...warnings, warning], spawn: false };
    }
    // What the declared window will not pay for and what the turn's profile does without; undefined for a model on the
    // full harness whose window holds a full turn.
    const trim = turnTrim(facts.declared?.window, capabilities.instructions, harnessProfile, capabilities.runtime);
    const settings = underRepoChecks(facts.settings, facts.repoChecks);
    // The owner's gates after the role's shelves, once for every runtime; honoured notes what they withheld.
    const reachable = roleCapabilities(facts.installed, role);
    // Then what everything it acts for may use, its role's access included, which no release widens
    // (secrets/credential-reach.ts).
    const reached = withinReach(reachable, facts.reach).kept;
    const mounts = gatedCapabilities(reached, facts.gates, facts.releases, input.conversationId);
    // A child is a whole agent holding shell and write, so spawning needs the delegate shelf and full agency.
    const spawn = context.children !== undefined && input.conversationId !== undefined && mayDelegate(role);
    const prompt = profilePrompt(rolePrompt(role.role, facts.rolePrompt, facts.settings), harnessProfile);
    const shared = sharedContext(context, facts, settings, premise, runtime, trim);
    // The card's briefing, then the window's filter: what a small window left out is named by building what it would send.
    const system = systemPieces(capabilities, prompt.mode);
    const written = { spawn: spawnNoteFor(spawn, runtime) };
    const composed = trimmed(trim, honoured(facts, shared, settings, capabilities, premise, prompt, mounts.withheld, written), system);
    const planned: TurnContext = { ...shared, base: composed.request, role };
    // The last gate, and the only one that reads the prompt as it will be sent: notes and all, trimmed where trimmed.
    const shortfall = contextShortfall({
        runtime: capabilities.runtime,
        profile: harnessProfile,
        declared: facts.declared,
        prompt: composeWirePrompt(planned.base.spec.notes ?? [], planned.base.spec.prompt),
    });
    if (shortfall !== undefined) {
        const said = { provider: runtime.provider, model: input.model, window: shortfall.window, needed: shortfall.needed };
        const warning = { fields: said, message: "context: the model's window cannot hold a turn of this loop, refused before sending" };
        return { ok: false, code: "context-window-too-small", message: shortfall.message, warnings: [...warnings, warning], spawn };
    }
    return {
        ok: true,
        provider: runtime.provider,
        harness: runtime.harness,
        input: routedInput(input, facts.entry, facts.accountRoute),
        ...opt("accountMove", facts.accountRoute?.kind === "move" ? facts.accountRoute : undefined),
        context: planned,
        granted: mounts.capabilities,
        ...withheldOf(facts, reachable, mounts.withheld),
        dependencyDir: premise.startIn ?? "",
        spawn,
        briefing: premise.briefing,
        ...opt("contextTrim", composed.contextTrim),
        experiments: experimentsOf(facts, input, runtime, premise, planned.base.spec.notes),
        warnings,
    };
};
