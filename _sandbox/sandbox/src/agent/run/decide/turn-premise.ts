import { providerHas } from "@intentic/sandbox-contract/models/providers/provider-traits";
import type { AgentCapabilities } from "@intentic/sandbox-contract/models/agent-runtimes";
import type { AgentHarness, AgentProvider, AgentTurn, RoutedAgentTurn } from "@intentic/sandbox-contract/schemas/agent";
import type { Area } from "@intentic/sandbox-contract/schemas/areas";
import type { AccessProfile } from "@intentic/sandbox-contract/schemas/access-profiles";
import type { Role } from "@intentic/sandbox-contract/schemas/roles";
import type { SandboxSettings } from "@intentic/sandbox-contract/schemas/settings";
import { capabilitiesOf } from "@intentic/sandbox-contract/models/agent-catalog";
import { conversationFence } from "../../../areas/area-scope.js";
import { parentOfActor, supervisorOf } from "../../../auth/principal.js";
import { compactedSinceLastTurn, type PersistedAgent } from "../../../conversations/registry/agents-store.js";
import { capRole, roleFence, type TurnRole, turnRole } from "../../../roles/roles.js";
import type { ToolCeiling } from "@intentic/sandbox-contract/schemas/tool-ceiling";
import { type TurnBriefing, briefingOf } from "../../prompt/turn-briefing.js";
import { armOf, EXPERIMENTS } from "./experiments.js";
import { type HarnessProfile, type HarnessProfileFacts, resolveHarnessProfile } from "@intentic/sandbox-contract/models/harness/harness-profile";
import { isFrontierModel } from "@intentic/sandbox-contract/models/model-order";
import { profileRole, profileSettings } from "./harness-profile.js";

// What the rest of a turn is premised on, settled from its first reads: who it acts as, the arms it drew, where it
// starts and which say-once notes it owes. Pure; the facts choose their later reads by it and the decision re-derives it.

// The conversation as the registry holds it, narrowed to the fields a turn is decided on.
export type ConversationEntry = Pick<PersistedAgent, "id" | "totals" | "compactedTurn" | "profile" | "identity">;

// Which runtime serves a turn and how far into its conversation it is: all that the first reads are skipped by.
export interface TurnRuntime {
    readonly provider: AgentProvider;
    readonly harness: AgentHarness;
    // The same (provider, harness) row the serving arm is picked by, so the two cannot disagree.
    readonly capabilities: AgentCapabilities;
    // 0 on a conversation's opening turn, and on a turn with no conversation behind it.
    readonly conversationTurns: number;
}

// Harness is orthogonal to provider: "native" runs each provider on its own runtime, "claude-code" forces the Claude
// Code loop for any of them.
export const turnRuntime = (input: RoutedAgentTurn, entry: ConversationEntry | undefined): TurnRuntime => {
    const { agent: provider, harness } = input;
    return { provider, harness, capabilities: capabilitiesOf(provider, harness), conversationTurns: entry?.totals.turns ?? 0 };
};

// The first reads a premise is settled from, before anything it decides is read in turn.
export interface PremiseFacts {
    readonly entry: ConversationEntry | undefined;
    readonly settings: SandboxSettings;
    readonly roles: readonly Role[];
    readonly areas: readonly Area[];
    // The access profiles, for the areas the role's own fence it to (roles.ts roleFence).
    readonly profiles?: readonly Pick<AccessProfile, "areas" | "roles">[] | undefined;
    // The most its tools may be, as everything it acts for is held to, the role it wears included
    // (access/principal-chain.ts); undefined is no ceiling.
    readonly ceiling?: ToolCeiling | undefined;
    // The conversation its prompt experiments' arms are drawn for (armKeyOf); absent, its own.
    readonly armKey?: string | undefined;
    // What the turn's harness profile is resolved from, but for its role's override (harness-profile.ts harnessFactsOf);
    // absent is a first-party turn, which runs the full one.
    readonly harness?: HarnessProfileFacts | undefined;
    // How deep the turn's conversation sits under the spawns above it (TurnSpec.spawnDepth); absent or 0 for one nobody
    // spawned. Whether anyone reads along is read off it (leanReaches).
    readonly spawnDepth?: number | undefined;
}

export interface TurnPremise {
    // The role as the turn runs it: what it wears, with what its harness profile leaves it (harness-profile.ts profileRole).
    readonly role: TurnRole;
    // The role as worn, before the profile: the limits a runtime must be able to hold the turn to (role-limits.ts).
    readonly wornRole: TurnRole;
    // How much harness the turn gets (contract models/harness/harness-profile.ts): resolved here, once, from the model's facts
    // and the owner's overrides, and read by everything that composes or mounts for it.
    readonly harnessProfile: HarnessProfile;
    // Which of the sandbox's own preamble notes the card still wants; all of them for a turn wearing no card.
    readonly briefing: TurnBriefing;
    // Each experiment's arm for this conversation; undefined where it is not measuring (armOf).
    readonly arms: {
        readonly map: boolean | undefined;
        readonly toolSearch: boolean | undefined;
        readonly stablePrompt: boolean | undefined;
        readonly toolHotSet: boolean | undefined;
        readonly guidanceOnDemand: boolean | undefined;
        readonly guidanceLean: boolean | undefined;
        readonly contextPrune: boolean | undefined;
        readonly meterLine: boolean | undefined;
    };
    // Whether the CLI defers connected tools' schemas behind its tool search; undefined leaves the CLI's own rule, on a
    // turn the switch does not reach.
    readonly toolSearch: boolean | undefined;
    // Whether the guidance that moves between turns rides the message instead of the system block; the Claude Code loop
    // only, the one runtime whose guidance holds such entries.
    readonly stablePrompt: boolean | undefined;
    // Whether only the hot tools of the daemon's own servers stay loaded, the rest deferred behind the CLI's tool search
    // (engines/tool-loading.ts); undefined loads them all, on a turn with no tool search to defer them behind.
    readonly toolHotSet: boolean | undefined;
    // Whether the guidance says a rarely needed capability in one line pointing at the intentic skill's reference rather
    // than in full; the Claude Code loop only, the one whose guidance draws the arm.
    readonly guidanceOnDemand: boolean | undefined;
    // Whether the guidance describes the sandbox and leaves out how to work (prompt/guidance.ts lean form); only on a turn
    // nobody reads along whose model is frontier tier (leanReaches), undefined on every other.
    readonly guidanceLean: boolean | undefined;
    // Whether the agent is offered the tool that clears tool results from its own context; the Claude Code loop only.
    readonly contextPrune: boolean | undefined;
    // Whether each tool result carries the harness's meter line (run/spend/meter-line.ts); the Claude Code loop only.
    readonly meterLine: boolean | undefined;
    // Workspace-relative: the card's own folder, else the one the conversation latched at its first turn.
    readonly startIn: string | undefined;
    readonly send: { readonly map: boolean; readonly landingChecks: boolean };
}

// Whether the conversation gets the map at all. A child another conversation spawned does not: it opens on a brief its
// parent wrote, which named file paths in 201 of 213 children (a median 4,573 characters against 254 for a person's
// opening), so the map has nothing left to orient; and drawn an arm of its own, it carried its parent's map into the
// control group in 60 of them. Asked of the latched starter, which `begin` writes before the turn is planned. A card
// that dropped the map is likewise out, and never in the experiment `arm` measures. A fresh session hangs under the
// conversation it reviews or tests the same way, but a person wrote its opening, as short as any person's: it is mapped.
const mapped = (briefing: TurnBriefing, entry: ConversationEntry | undefined): boolean =>
    briefing.sends("map") && (parentOfActor(entry?.identity.startedBy) === undefined || entry?.identity.fresh !== undefined);

// The opening (non-fork) message only: the map stays in the transcript, and the layout has not moved by the second
// turn.
const mapDue = (settings: SandboxSettings, arm: boolean | undefined, input: AgentTurn, turns: number): boolean =>
    (arm ?? EXPERIMENTS.workspaceMap.on(settings)) && input.forkOf === undefined && turns === 0;

/** Whether the model's session holds none of what a turn's opening notes said: a session it starts fresh (a new
 *  conversation, a lost session reseeded, another runtime taking over; a fork resumes its origin's), or a compaction that
 *  summarized them away. A note keyed here is said once per session the model actually holds, never once per
 *  conversation or on every message. */
export const notesDue = (turns: number, sessionId: string | undefined, entry: ConversationEntry | undefined): boolean =>
    sessionId === undefined || compactedSinceLastTurn(entry, turns);

// Said once on the opening message, and again after a compaction summarizes away the history that held it. `>=`
// inside compactedSinceLastTurn, since the turn after the one a compaction is filed under is the one that owes it.
const landingChecksDue = (input: AgentTurn, entry: ConversationEntry | undefined, turns: number): boolean =>
    (turns === 0 && input.forkOf === undefined) || compactedSinceLastTurn(entry, turns);

// Native Claude on the Claude Code loop: the one serving that both runs the CLI's tool search and is known to answer its
// beta. A translator or minted endpoint wears Anthropic's wire over a vendor that may not.
const toolSearchReaches = (runtime: TurnRuntime): boolean => providerHas(runtime.provider, "firstPartyAnthropic") && runtime.capabilities.runtime === "claude-code";

// Further up than any nesting the settings allow (subagentDepth), so a loop in the records cannot hold a turn; the same
// bound decide/proceed.ts walks the same chain with.
const MAX_HOPS = 16;

/** The conversation a turn's prompt and tool-loading arms are drawn for: the top of the tree it hangs in, walked up the
 *  conversations that started it (supervisorOf). A child drawing arms of its own composed another system prompt and
 *  tool list than its parent's in about seven of eight spawns (three arms held out at half by default), so neither it
 *  nor its siblings could read the prefix the parent had cached; drawn for the tree, the parent, its children and theirs
 *  draw alike (2026-12-03, child-prompt-parity.test.ts). The experiments then count a tree's turns in its root's arm
 *  rather than each spawn as a fresh draw. Where a record up the chain is gone, the last id named stands. Undefined for a
 *  turn with no conversation. */
export const armKeyOf = (
    entry: Pick<PersistedAgent, "id" | "identity"> | undefined,
    entryOf: (id: string) => Pick<PersistedAgent, "id" | "identity"> | undefined,
): string | undefined => {
    let key = entry?.id;
    let current = entry;
    for (let hop = 0; current !== undefined && hop < MAX_HOPS; hop += 1) {
        const up = supervisorOf(current.identity);
        if (up === undefined) {
            break;
        }
        key = up;
        current = entryOf(up);
    }
    return key;
};

type Loading = Omit<TurnPremise["arms"], "map" | "guidanceLean"> & {
    readonly switches: Pick<TurnPremise, "toolSearch" | "stablePrompt" | "toolHotSet" | "guidanceOnDemand" | "contextPrune" | "meterLine">;
};

// A profile that carries less than the full harness draws no arm: its switches are its table row's, the same on every
// turn, so such a conversation is out of each experiment rather than in a control group. Said only on the Claude Code
// loop, the one that reads them. No tool search, so nothing is deferred and the hot set has nothing to decide; the
// guidance that moves rides the message, which keeps the system block byte-stable for a server's prompt cache.
const profileLoading = (profile: HarnessProfile, runtime: TurnRuntime): Loading => {
    const loop = runtime.capabilities.runtime === "claude-code";
    const row = profileSettings(profile);
    return {
        toolSearch: undefined,
        stablePrompt: undefined,
        toolHotSet: undefined,
        guidanceOnDemand: undefined,
        contextPrune: undefined,
        meterLine: undefined,
        switches: {
            toolSearch: loop ? false : undefined,
            stablePrompt: loop ? row.stablePrompt === "on" : undefined,
            toolHotSet: undefined,
            guidanceOnDemand: loop ? row.guidance === "on-demand" : undefined,
            contextPrune: undefined,
            meterLine: undefined,
        },
    };
};

// The prompt and tool-loading experiments' arms for one conversation on one runtime, and the switch each decides: a
// conversation a switch never reaches is out of its experiment, not in its control group. `conversationId` is the one
// they are drawn for (armKeyOf), a spawned child's root rather than its own. A turn on the full harness only: any other
// profile sets the switches by its row (profileLoading).
const loadingOf = (settings: SandboxSettings, conversationId: string | undefined, runtime: TurnRuntime): Loading => {
    const reaches = toolSearchReaches(runtime);
    const toolSearchArm = reaches ? armOf(EXPERIMENTS.toolSearch, settings, conversationId) : undefined;
    const loop = runtime.capabilities.runtime === "claude-code";
    const stableArm = loop ? armOf(EXPERIMENTS.stablePrompt, settings, conversationId) : undefined;
    // The Claude Code loop's guidance alone: the references the arm points at spell its tools.
    const onDemandArm = loop ? armOf(EXPERIMENTS.guidanceOnDemand, settings, conversationId) : undefined;
    // The Claude Code loop's hooks alone say it (run/spend/meter-line.ts).
    const meterArm = loop ? armOf(EXPERIMENTS.meterLine, settings, conversationId) : undefined;
    const toolSearch = reaches ? (toolSearchArm ?? EXPERIMENTS.toolSearch.on(settings)) : undefined;
    // Out of the experiment, not in its control group, where nothing is deferred anyway: no tool search, every tool loads.
    const hotSetArm = toolSearch === true ? armOf(EXPERIMENTS.toolHotSet, settings, conversationId) : undefined;
    // The loop whose sessions a trimmed copy can be written of and resumed mid-turn (harness/prune/context-prune.ts).
    const pruneArm = loop ? armOf(EXPERIMENTS.contextPrune, settings, conversationId) : undefined;
    return {
        toolSearch: toolSearchArm,
        stablePrompt: stableArm,
        toolHotSet: hotSetArm,
        guidanceOnDemand: onDemandArm,
        contextPrune: pruneArm,
        meterLine: meterArm,
        switches: {
            contextPrune: loop ? (pruneArm ?? EXPERIMENTS.contextPrune.on(settings)) : undefined,
            toolSearch,
            stablePrompt: loop ? (stableArm ?? EXPERIMENTS.stablePrompt.on(settings)) : undefined,
            toolHotSet: toolSearch === true ? (hotSetArm ?? EXPERIMENTS.toolHotSet.on(settings)) : undefined,
            guidanceOnDemand: loop ? (onDemandArm ?? EXPERIMENTS.guidanceOnDemand.on(settings)) : undefined,
            meterLine: loop ? (meterArm ?? EXPERIMENTS.meterLine.on(settings)) : undefined,
        },
    };
};

// Whether the lean guidance can reach a turn: nobody reads along, by the split the CLI's nudges are switched on
// (harness/pinned-env.ts unwatchedEnv: a spawned child or an unattended turn), and its model is frontier tier (contract
// models/model-order.ts). FreeHand (arXiv 2612.02442) found the order reverses on a weaker model, so such a turn is out of
// the experiment, not in its control group; so is a person-facing one, whose block stays as it was. On the full harness
// only: a lesser profile's guidance is its table row's. Its arm is drawn for the tree like the other prompt arms, so a
// child's siblings compose one block; a person-facing parent's stays its own.
const leanReaches = (facts: PremiseFacts, input: AgentTurn, profile: HarnessProfile): boolean =>
    profile === "strong" && ((facts.spawnDepth ?? 0) > 0 || input.unattended === true) && isFrontierModel(input.model);

const leanOf = (facts: PremiseFacts, input: AgentTurn, profile: HarnessProfile): Pick<TurnPremise, "guidanceLean"> & { readonly arm: boolean | undefined } => {
    if (!leanReaches(facts, input, profile)) {
        return { arm: undefined, guidanceLean: undefined };
    }
    const arm = armOf(EXPERIMENTS.guidanceLean, facts.settings, facts.armKey ?? input.conversationId);
    return { arm, guidanceLean: arm ?? EXPERIMENTS.guidanceLean.on(facts.settings) };
};

export const premiseOf = (facts: PremiseFacts, input: AgentTurn, runtime: TurnRuntime): TurnPremise => {
    const { settings, entry } = facts;
    // The fence goes through the area manifest every turn, not frozen at birth, so editing an area moves its conversations.
    // The card decides its accounts; everything else is the ceiling of everything the turn acts for (access.md).
    const wornRole = capRole(
        turnRole({
            roles: facts.roles,
            actsAs: input.actsAs,
            unattended: input.unattended === true,
            fence: conversationFence(facts.areas, entry?.identity),
            roleFence: roleFence(input.actsAs, facts.profiles ?? [], facts.areas),
        }),
        facts.ceiling,
    );
    // The card's own override wins over the model's and the endpoint's, which the facts already carry.
    const harnessProfile = resolveHarnessProfile({ ...facts.harness, overrides: { ...facts.harness?.overrides, role: wornRole.role?.harnessProfile } });
    const role = profileRole(wornRole, harnessProfile);
    // The card's briefing with the notes the profile does without: a note either drops is not composed at all.
    const briefing = briefingOf(role.role, profileSettings(harnessProfile).briefingOmit);
    // A conversation the map never reaches is out of the experiment, not in its control group.
    const sendsMap = mapped(briefing, entry);
    const map = sendsMap ? armOf(EXPERIMENTS.workspaceMap, settings, input.conversationId) : undefined;
    const { switches, ...arms } =
        harnessProfile === "strong" ? loadingOf(settings, facts.armKey ?? input.conversationId, runtime) : profileLoading(harnessProfile, runtime);
    const lean = leanOf(facts, input, harnessProfile);
    return {
        role,
        wornRole,
        harnessProfile,
        briefing,
        arms: { map, ...arms, guidanceLean: lean.arm },
        ...switches,
        guidanceLean: lean.guidanceLean,
        startIn: role.workspace?.startIn ?? entry?.identity.startIn ?? input.startIn,
        send: {
            map: sendsMap && mapDue(settings, map, input, runtime.conversationTurns),
            landingChecks: briefing.sends("checks") && landingChecksDue(input, entry, runtime.conversationTurns),
        },
    };
};
