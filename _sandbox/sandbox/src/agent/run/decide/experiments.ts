import { experimentArm } from "@intentic/agent-context/experiments";
import type { SandboxSettings } from "@intentic/sandbox-contract/schemas/settings";
import type { TurnNote } from "@intentic/sandbox-contract/events/transcript";
import { WORKSPACE_MAP_NOTE_TITLE } from "@intentic/agent-context/workspace-map";
import { opt } from "../../../opt.js";
import type { TurnExperimentStamps } from "../turn/turn-plan.js";

// The per-turn A/B experiments, one declaration each: the salt a conversation's arm is drawn with, whether it is on, the
// share of conversations held out of it, and the ledger fields it stamps. usage/turn-experiments.ts reads them.
// The draw itself (experimentArm) is @intentic/agent-context's, the same one the Claude Code plugin draws its sessions
// with.
//
// Engine-owned since 2026-12-19: each switch and each holdout share was a sandbox setting, and an owner has no reason to
// choose either differently from what is measured here (the five token savers were all on, none ever switched off for
// cause). They are declared below, and a developer measuring one overrides its share for a whole process with
// INTENTIC_EXPERIMENT_HOLDOUTS (`holdoutOverrides`): the benches' lever, since a settings file no longer carries it.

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
    // Undefined outside the Claude Code loop on the full harness (decide/turn-premise.ts); what the agent cleared rides
    // the turn's usage frames instead (harness/prune/context-prune.ts), since it is only known once the turn has run.
    readonly contextPrune: { readonly arm: boolean | undefined };
    // Undefined outside the Claude Code loop, the one whose hooks say it (run/spend/meter-line.ts).
    readonly meterLine: { readonly arm: boolean | undefined };
}

interface Experiment<Reading> {
    // Hashed with the conversation id and never renamed: a new salt re-draws the arm of every running conversation.
    readonly salt: string;
    // Whether the treatment runs where it reaches. Always on but the map's, which stays the owner's switch.
    readonly on: (settings: SandboxSettings) => boolean;
    // The share of conversations held out as control; 0 measures nothing.
    readonly holdout: number;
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

const ALWAYS = (): boolean => true;

// The share of commands whose output is left untrimmed, so the output cleaners' saving is measured against a real
// comparison rather than estimated (tools/tool-result-hooks.ts). Per command, not per conversation, so it is no entry of
// the table below: 0 measures nothing, and a developer raises it with `output=<share>` in INTENTIC_EXPERIMENT_HOLDOUTS.
const OUTPUT_HOLDOUT = 0;

export const EXPERIMENTS: { readonly [K in keyof ExperimentReadings]: Experiment<ExperimentReadings[K]> } = {
    // The map (the arm) against none (the holdout). Its own salt and cohort, since both comparisons before it stamped
    // the same arm field.
    workspaceMap: {
        salt: "workspace-map-or-none",
        on: (settings) => settings.workspaceMap,
        holdout: 0,
        stamps: ({ arm, notes }) => ({
            ...opt("mapArm", arm),
            ...opt("mapCohort", arm === undefined ? undefined : MAP_COMPARISON),
            ...opt("mapChars", notes?.find((note) => note.title === WORKSPACE_MAP_NOTE_TITLE)?.text.length),
        }),
    },
    // Connected tools' schemas loaded on demand (the arm) against all of them sent with every request (the holdout).
    toolSearch: {
        salt: "tool-search",
        on: ALWAYS,
        holdout: 0,
        stamps: ({ arm }) => opt("toolSearchArm", arm),
    },
    // The guidance that moves between turns said on the message when it changed (the arm), against the same paragraphs
    // in the system block on every turn (the holdout). The Claude Code loop only.
    stablePrompt: {
        salt: "stable-system-prompt",
        on: ALWAYS,
        holdout: 0.5,
        stamps: ({ arm }) => opt("stablePromptArm", arm),
    },
    coldTrim: {
        salt: "cold-trim",
        on: ALWAYS,
        // Every eligible turn is trimmed since 2026-12-29. Held out by halves until then: 71 trimmed turns against 50 whole
        // ones, a trimmed turn opened on 47% fewer tokens (95% interval 36 to 57, drawn by conversation) with tool calls
        // (+5%) and failed calls (-24%) not told apart from chance. The turn's cost, 28% lower, was not yet either.
        holdout: 0,
        stamps: (reading) => ({ ...opt("coldTrimArm", reading?.arm), ...opt("coldTrimmed", reading?.cleared) }),
    },
    // Only the daemon's hot tools loaded and the rest of their servers behind ToolSearch (the arm), against every one of
    // them loaded (the holdout). Native Claude turns with tool search on (engines/tool-loading.ts).
    toolHotSet: {
        salt: "tool-hot-set",
        on: ALWAYS,
        holdout: 0.5,
        stamps: ({ arm }) => opt("toolHotSetArm", arm),
    },
    // The guidance's paragraphs about a rarely needed capability as one line pointing at the intentic skill's reference
    // (the arm), against each paragraph in full (the holdout). The Claude Code loop only (prompt/guidance/guidance-reach.ts).
    guidanceOnDemand: {
        salt: "guidance-on-demand",
        on: ALWAYS,
        holdout: 0.5,
        stamps: ({ arm }) => ({
            ...opt("guidanceOnDemandArm", arm),
            ...opt("guidanceOnDemandCohort", arm === undefined ? undefined : GUIDANCE_ON_DEMAND_REVISION),
        }),
    },
    // The context prune tool offered (the arm), against no such tool (the holdout): the agent clears tool results from
    // its own context and the turn goes on from a trimmed copy of its session (harness/prune/context-prune.ts).
    contextPrune: {
        salt: "context-prune",
        on: ALWAYS,
        holdout: 0.5,
        stamps: ({ arm }) => opt("contextPruneArm", arm),
    },
    // A line after each tool result saying the context's size against the window, the turn's spend and its minutes (the
    // arm), against none (the holdout). The Claude Code loop only (run/spend/meter-line.ts).
    meterLine: {
        salt: "meter-line",
        on: ALWAYS,
        holdout: 0.5,
        stamps: ({ arm }) => opt("meterLineArm", arm),
    },
};

// What INTENTIC_EXPERIMENT_HOLDOUTS says, as `name=share` pairs (`toolHotSet=1,meterLine=0`; `output` is the share of commands left untrimmed), `*` naming every experiment
// the pairs after it do not: shares are 0 to 1, a name that is no experiment is ignored. Read at each draw, so a test or a
// bench sets it for as long as it needs; nothing but a developer's process ever has it.
export const HOLDOUTS_ENV = "INTENTIC_EXPERIMENT_HOLDOUTS";
export const holdoutOverrides = (raw: string | undefined = process.env[HOLDOUTS_ENV]): ReadonlyMap<string, number> => {
    const shares = new Map<string, number>();
    for (const pair of (raw ?? "").split(",")) {
        const [name, text] = pair.split("=").map((part) => part.trim());
        const share = Number(text);
        if (name !== undefined && name !== "" && text !== undefined && text !== "" && share >= 0 && share <= 1) {
            shares.set(name, share);
        }
    }
    return shares;
};

/** The share of conversations held out of one experiment as this process runs it. */
export const holdoutOf = (name: keyof ExperimentReadings, overrides: ReadonlyMap<string, number> = holdoutOverrides()): number =>
    overrides.get(name) ?? overrides.get("*") ?? EXPERIMENTS[name].holdout;

/** The share of commands whose output is left untrimmed as this process runs it. */
export const outputHoldout = (overrides: ReadonlyMap<string, number> = holdoutOverrides()): number => overrides.get("output") ?? OUTPUT_HOLDOUT;

// Undefined means not measuring (no holdout), which readers treat as no experiment rather than as a control turn.
export const armOf = (
    name: keyof ExperimentReadings,
    settings: SandboxSettings,
    conversationId: string,
    overrides: ReadonlyMap<string, number> = holdoutOverrides(),
): boolean | undefined => {
    const holdout = holdoutOf(name, overrides);
    return EXPERIMENTS[name].on(settings) && holdout > 0 ? experimentArm(EXPERIMENTS[name].salt, conversationId, holdout) : undefined;
};

const stampsOf = <K extends keyof ExperimentReadings>(key: K, readings: ExperimentReadings): TurnExperimentStamps =>
    EXPERIMENTS[key].stamps(readings[key]);

// In registry order after the turn index, so a new experiment reaches the ledger by being declared above, never by
// being listed a second time here.
export const experimentStamps = (turnIndex: number, readings: ExperimentReadings): TurnExperimentStamps =>
    (Object.keys(EXPERIMENTS) as (keyof ExperimentReadings)[]).reduce<TurnExperimentStamps>(
        (stamps, key) => Object.assign(stamps, stampsOf(key, readings)),
        { turnIndex },
    );
