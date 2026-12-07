import { experimentArm } from "@intentic/agent-context/experiments";
import type { SandboxSettings } from "@intentic/sandbox-contract/schemas/settings";
import type { TurnNote } from "@intentic/sandbox-contract/events/transcript";
import { WORKSPACE_MAP_NOTE_TITLE } from "@intentic/agent-context/workspace-map";
import { opt } from "../../../opt.js";
import type { TurnExperimentStamps } from "../turn/turn-plan.js";

// The per-turn A/B experiments, one declaration each: the salt a conversation's arm is drawn with, the settings that
// switch it on and hold conversations out of it, and the ledger fields it stamps. usage/turn-experiments.ts reads them.
// The draw itself (experimentArm) is @intentic/agent-context's, the same one the Claude Code plugin draws its sessions
// with.

// What one turn measured of each experiment: the only input its stamps are written from.
export interface ExperimentReadings {
    // The notes as the turn sends them, trimmed: the map's size is read off what was composed, not the decision to send.
    readonly workspaceMap: { readonly arm: boolean | undefined; readonly notes: readonly TurnNote[] | undefined };
    // Undefined where the turn is not one the switch reaches (decide/turn-premise.ts toolSearchReaches).
    readonly toolSearch: { readonly arm: boolean | undefined };
    readonly stablePrompt: { readonly arm: boolean | undefined };
    readonly coldTrim: { readonly arm: boolean | undefined; readonly cleared?: number | undefined } | undefined;
    // Undefined where the turn has no tool search to defer the daemon's own tools behind (decide/turn-premise.ts).
    readonly toolHotSet: { readonly arm: boolean | undefined };
    // Undefined outside the Claude Code loop, whose guidance alone draws it (decide/turn-premise.ts).
    readonly guidanceOnDemand: { readonly arm: boolean | undefined };
    // Undefined where a person reads along or the model is below the frontier (decide/turn-premise.ts leanReaches); the
    // block's size is read once the arm has composed it (turn/turn-plan.ts), so planning stamps the arm alone.
    readonly guidanceLean: { readonly arm: boolean | undefined; readonly chars?: number | undefined };
    // Undefined outside the Claude Code loop on the full harness (decide/turn-premise.ts); what the agent cleared rides
    // the turn's usage frames instead (harness/prune/context-prune.ts), since it is only known once the turn has run.
    readonly contextPrune: { readonly arm: boolean | undefined };
    // Undefined outside the Claude Code loop, the one whose hooks say it (run/spend/meter-line.ts).
    readonly meterLine: { readonly arm: boolean | undefined };
}

interface Experiment<Reading> {
    // Hashed with the conversation id and never renamed: a new salt re-draws the arm of every running conversation.
    readonly salt: string;
    readonly on: (settings: SandboxSettings) => boolean;
    // The share of conversations held out as control; 0 measures nothing.
    readonly holdout: (settings: SandboxSettings) => number;
    // Fields are omitted, never defaulted: absent reads as unmeasured, and zero would read as a measured nothing.
    readonly stamps: (reading: Reading) => TurnExperimentStamps;
}

// What the map experiment compares, stamped on both arms so a reading never mixes it with the rows of an earlier
// comparison: the unstamped map-or-none rows, whose holdout share moved between 10% and 54% while the population moved
// under it; the compact-vs-full rows (2026-10-06 to 10-12), whose arm meant another thing; and the first "map-vs-none"
// day (2026-10-12 to 10-13), which read subagents' calls as the main agent's (999 calls before the edited file where its
// own agent took 97) and drew spawned children an arm; and the "map-vs-none-2" rows (2026-10-13 to 11-18), whose map
// pointed at `iq files` in a sandbox where half the conversations were taught iq.
export const MAP_COMPARISON = "map-vs-none-3";

// Which revision of the on-demand guidance the arm sees, stamped on both arms so a reading never pools two lists of
// one-line paragraphs: the unstamped rows (2026-12-01 to 12-04) moved the browsers, an attached app, the desktop, the
// daemon's records and the terminal hand-off; this one adds the owner's computers, their own browser, their sound and
// their cameras, and is read on what a conversation did with the capabilities it used (usage/turn-experiments.ts).
export const GUIDANCE_ON_DEMAND_REVISION = "capabilities-2";

export const EXPERIMENTS: { readonly [K in keyof ExperimentReadings]: Experiment<ExperimentReadings[K]> } = {
    // The map (the arm) against none (the holdout). Its own salt and cohort, since both comparisons before it stamped
    // the same arm field.
    workspaceMap: {
        salt: "workspace-map-or-none",
        on: (settings) => settings.workspaceMap,
        holdout: (settings) => settings.workspaceMapHoldout,
        stamps: ({ arm, notes }) => ({
            ...opt("mapArm", arm),
            ...opt("mapCohort", arm === undefined ? undefined : MAP_COMPARISON),
            ...opt("mapChars", notes?.find((note) => note.title === WORKSPACE_MAP_NOTE_TITLE)?.text.length),
        }),
    },
    // Connected tools' schemas loaded on demand (the arm) against all of them sent with every request (the holdout).
    toolSearch: {
        salt: "tool-search",
        on: (settings) => settings.toolSearch,
        holdout: (settings) => settings.toolSearchHoldout,
        stamps: ({ arm }) => opt("toolSearchArm", arm),
    },
    // The guidance that moves between turns said on the message when it changed (the arm), against the same paragraphs
    // in the system block on every turn (the holdout). The Claude Code loop only.
    stablePrompt: {
        salt: "stable-system-prompt",
        on: (settings) => settings.stableSystemPrompt,
        holdout: (settings) => settings.stableSystemPromptHoldout,
        stamps: ({ arm }) => opt("stablePromptArm", arm),
    },
    coldTrim: {
        salt: "cold-trim",
        on: (settings) => settings.coldTrim,
        holdout: (settings) => settings.coldTrimHoldout,
        stamps: (reading) => ({ ...opt("coldTrimArm", reading?.arm), ...opt("coldTrimmed", reading?.cleared) }),
    },
    // Only the daemon's hot tools loaded and the rest of their servers behind ToolSearch (the arm), against every one of
    // them loaded (the holdout). Native Claude turns with tool search on (engines/tool-loading.ts).
    toolHotSet: {
        salt: "tool-hot-set",
        on: (settings) => settings.toolHotSet,
        holdout: (settings) => settings.toolHotSetHoldout,
        stamps: ({ arm }) => opt("toolHotSetArm", arm),
    },
    // The guidance's paragraphs about a rarely needed capability as one line pointing at the intentic skill's reference
    // (the arm), against each paragraph in full (the holdout). The Claude Code loop only (prompt/guidance/guidance-reach.ts).
    guidanceOnDemand: {
        salt: "guidance-on-demand",
        on: (settings) => settings.guidanceOnDemand,
        holdout: (settings) => settings.guidanceOnDemandHoldout,
        stamps: ({ arm }) => ({
            ...opt("guidanceOnDemandArm", arm),
            ...opt("guidanceOnDemandCohort", arm === undefined ? undefined : GUIDANCE_ON_DEMAND_REVISION),
        }),
    },
    // The guidance block that describes the sandbox and leaves out how to work (the arm), against the full block (the
    // holdout), on turns nobody reads along whose model is frontier tier (prompt/guidance.ts, FreeHand's principle). Both
    // arms stamp the block's size, so the saving is read off what each composed.
    guidanceLean: {
        salt: "guidance-lean-unwatched",
        on: (settings) => settings.guidanceLean,
        holdout: (settings) => settings.guidanceLeanHoldout,
        stamps: ({ arm, chars }) => ({ ...opt("guidanceLeanArm", arm), ...opt("guidanceChars", arm === undefined ? undefined : chars) }),
    },
    // The context prune tool offered (the arm), against no such tool (the holdout): the agent clears tool results from
    // its own context and the turn goes on from a trimmed copy of its session (harness/prune/context-prune.ts).
    contextPrune: {
        salt: "context-prune",
        on: (settings) => settings.contextPrune,
        holdout: (settings) => settings.contextPruneHoldout,
        stamps: ({ arm }) => opt("contextPruneArm", arm),
    },
    // A line after each tool result saying the context's size against the window, the turn's spend and its minutes (the
    // arm), against none (the holdout). The Claude Code loop only (run/spend/meter-line.ts).
    meterLine: {
        salt: "meter-line",
        on: (settings) => settings.meterLine,
        holdout: (settings) => settings.meterLineHoldout,
        stamps: ({ arm }) => opt("meterLineArm", arm),
    },
};

// Undefined means not measuring (switched off, no holdout, or no conversation to hold out), which readers treat as no
// experiment rather than as a control turn.
export const armOf = <Reading>(
    experiment: Experiment<Reading>,
    settings: SandboxSettings,
    conversationId: string | undefined,
): boolean | undefined => {
    const holdout = experiment.holdout(settings);
    return experiment.on(settings) && holdout > 0 && conversationId !== undefined
        ? experimentArm(experiment.salt, conversationId, holdout)
        : undefined;
};

const stampsOf = <K extends keyof ExperimentReadings>(key: K, readings: ExperimentReadings): TurnExperimentStamps =>
    EXPERIMENTS[key].stamps(readings[key]);

// In registry order after the turn index, so a new experiment reaches the ledger by being declared above, never by
// being listed a second time here.
export const experimentStamps = (turnIndex: number | undefined, readings: ExperimentReadings): TurnExperimentStamps =>
    (Object.keys(EXPERIMENTS) as (keyof ExperimentReadings)[]).reduce<TurnExperimentStamps>(
        (stamps, key) => Object.assign(stamps, stampsOf(key, readings)),
        { ...opt("turnIndex", turnIndex) },
    );
