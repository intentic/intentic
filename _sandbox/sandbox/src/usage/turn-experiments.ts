import { MECHANISMS, measureExperiment, type Design } from "@intentic/agent-context/arm-stats";
import { capabilitiesOf } from "@intentic/sandbox-contract/models/agent-catalog";
import { AgentHarnessSchema } from "@intentic/sandbox-contract/schemas/agent";
import type { DayWindowQuery, UsageTurn } from "@intentic/sandbox-contract/schemas/providers/usage";
import type { SavingsReport } from "@intentic/sandbox-contract/schemas/settings";
import { parentOfActor } from "../auth/principal.js";
import { opt } from "../opt.js";
import type { UsageStore } from "./usage-store.js";

// The mechanism experiments (project map, tool search, stable prompt, cold trim, hot set, on-demand guidance, meter line) measured off
// the usage ledger. The iq search teaching was one until iq was removed (2026-11-18); its rows stay in the ledger and
// nothing reads them.
// What each is judged on and the arithmetic over its two arms are @intentic/agent-context's, shared with the Claude Code
// plugin's stats; this module only says where a ledger row keeps each experiment's arm and treatment revision.

// Cohorted by comparison rather than by revision (the map is recomputed on every send): the current rows are read apart
// from the comparisons before them (experiments.ts MAP_COMPARISON). Every earlier one also compared the map against none
// and may stand in while the current one is early, except the compact-vs-full rows, whose arms were two maps.
const OTHER_MAP_COMPARISONS: ReadonlySet<string | undefined> = new Set(["compact-vs-full"]);
// A treated opening turn carries the size of the map it was sent (mapChars, stamped on every one since September). One
// without it was sent no map, since the map came out empty, and it is no sample of either arm: shinobi-society's
// wrapper-directory layout mapped to nothing until 2026-11-05, and its 61 empty "treated" openings against 43 held out
// read "79% more listed directories" for a map no turn ever saw.
const sentNoMap = (turn: UsageTurn): boolean => turn.mapArm === true && turn.turnIndex === 0 && turn.mapChars === undefined;
const MAP_DESIGN: Design<UsageTurn> = {
    ...MECHANISMS.map,
    arm: (turn) => (sentNoMap(turn) ? undefined : turn.mapArm),
    cohort: (turn) => turn.mapCohort,
    comparable: (cohort) => !OTHER_MAP_COMPARISONS.has(cohort),
};

// The conversation that spawned a row's, which a child's actor names (`agent:<parent>`). The prompt and tool-loading
// arms are drawn for a spawned child's root (decide/turn-premise.ts armKeyOf), so the root and its children are one
// draw and one sample: counted apart, 44% of the on-demand guidance's conversations on 2026-12-09 were children, 64
// against 21 by arm where their roots split 50 against 50. The map and cold trim draw each conversation for itself.
const spawnedBy = (turn: UsageTurn): string | undefined => parentOfActor(turn.actor);

// No revisions to keep apart: the switch is the CLI's own, and the tool set it defers is whatever the turn mounted.
const TOOL_SEARCH_DESIGN: Design<UsageTurn> = { ...MECHANISMS.toolSearch, arm: (turn) => turn.toolSearchArm, cohort: () => undefined, parent: spawnedBy };
const STABLE_PROMPT_DESIGN: Design<UsageTurn> = {
    ...MECHANISMS.stablePrompt,
    arm: (turn) => turn.stablePromptArm,
    cohort: () => undefined,
    parent: spawnedBy,
};

const COLD_TRIM_DESIGN: Design<UsageTurn> = { ...MECHANISMS.coldTrim, arm: (turn) => turn.coldTrimArm, cohort: () => undefined };
// No revisions yet: the hot set is one table (engines/tool-loading.ts), and a change to it starts a cohort here.
const HOT_SET_DESIGN: Design<UsageTurn> = { ...MECHANISMS.hotSet, arm: (turn) => turn.toolHotSetArm, cohort: () => undefined, parent: spawnedBy };
// Cohorted by revision of the moved paragraphs (decide/experiments.ts GUIDANCE_ON_DEMAND_REVISION): the current list is
// read apart from the shorter one before it, whose answers stand in while it is early.
const ON_DEMAND_DESIGN: Design<UsageTurn> = {
    ...MECHANISMS.guidanceOnDemand,
    arm: (turn) => turn.guidanceOnDemandArm,
    cohort: (turn) => turn.guidanceOnDemandCohort,
    parent: spawnedBy,
};

// No revisions yet: the line's wording is one function (run/spend/meter-line.ts meterText).
const METER_LINE_DESIGN: Design<UsageTurn> = { ...MECHANISMS.meterLine, arm: (turn) => turn.meterLineArm, cohort: () => undefined, parent: spawnedBy };

const measurable = (turn: UsageTurn): boolean => turn.outcome !== "error" && turn.outcome !== "cancelled";

// The loop a row ran on: recorded since 2026-10-13, resolved before that from provider and harness the way the turn was
// (a harness this build no longer names reads as the provider's own loop).
const loopOf = (turn: UsageTurn): string => {
    if (turn.runtime !== undefined) {
        return turn.runtime;
    }
    const harness = AgentHarnessSchema.safeParse(turn.harness);
    return capabilitiesOf(turn.provider, harness.success ? harness.data : "native").runtime;
};

// Each loop counts on its own scale: Cursor and Gemini report almost no searches, Codex about twelve failed calls a turn
// to Claude Code's two. A comparison pooled across loops reads mostly their mix, so each is read within the one loop
// that ran the most of its conversations: Claude Code on a Claude sandbox, Codex on a Codex one. The tool-loading
// comparisons need none of this; they run on the Claude Code loop alone.
const withinOneLoop = (turns: readonly UsageTurn[], design: Design<UsageTurn>): readonly UsageTurn[] => {
    const conversations = new Map<string, Set<string>>();
    for (const turn of turns) {
        if (turn.conversationId !== undefined && design.arm(turn) !== undefined) {
            const loop = loopOf(turn);
            conversations.set(loop, (conversations.get(loop) ?? new Set()).add(turn.conversationId));
        }
    }
    const [busiest] = [...conversations].toSorted((left, right) => right[1].size - left[1].size)[0] ?? [];
    return busiest === undefined ? turns : turns.filter((turn) => loopOf(turn) === busiest);
};

export const readTurnExperiments = async (
    usage: UsageStore,
    window: DayWindowQuery,
): Promise<Pick<SavingsReport, "map" | "toolSearch" | "stablePrompt" | "coldTrim" | "toolHotSet" | "guidanceOnDemand" | "meterLine">> => {
    const turns = (await usage.turns(window)).filter(measurable);
    return {
        ...opt("map", measureExperiment(withinOneLoop(turns, MAP_DESIGN), MAP_DESIGN)),
        ...opt("toolSearch", measureExperiment(turns, TOOL_SEARCH_DESIGN)),
        ...opt("stablePrompt", measureExperiment(turns, STABLE_PROMPT_DESIGN)),
        ...opt("coldTrim", measureExperiment(turns, COLD_TRIM_DESIGN)),
        ...opt("toolHotSet", measureExperiment(turns, HOT_SET_DESIGN)),
        ...opt("guidanceOnDemand", measureExperiment(turns, ON_DEMAND_DESIGN)),
        ...opt("meterLine", measureExperiment(turns, METER_LINE_DESIGN)),
    };
};
