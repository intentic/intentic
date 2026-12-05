import type { AgentCapabilities } from "@intentic/sandbox-contract/models/agent-runtimes";
import type { ContextTrim } from "@intentic/sandbox-contract/schemas/context-trim";
import { HARNESS_PROFILE_SETTINGS, type HarnessProfile, LEAN_MINIMUM_WINDOW } from "@intentic/sandbox-contract/models/harness/harness-profile";
import { LOCAL_MODEL_WINDOW_DEFAULT, LOCAL_MODEL_WINDOWS } from "@intentic/sandbox-contract/schemas/capabilities";
import type { TurnNote } from "@intentic/sandbox-contract/events/transcript";
import { GUIDANCE_TITLE } from "../guidance.js";
import type { PromptTrim } from "../system-prompt.js";
import { BRIEFING_NOTE_TITLES } from "../turn-briefing.js";
import { opt } from "../../../opt.js";
import { harnessFloor, OUTPUT_RESERVE_TOKENS } from "./harness-floors.js";

// What a turn needs past its loop's fixed cost and a reply before nothing need be shed: room for the files it reads, the
// commands it runs and what it says, before the loop compacts. Lean's own floor, the smallest window a turn is sent to.
const WORKING_ROOM_TOKENS = LEAN_MINIMUM_WINDOW;

// For a runtime nothing measured (harness-floors.ts), the card's default rung: at or above it nothing is shed.
const FULL_TURN_WINDOW = Number(LOCAL_MODEL_WINDOW_DEFAULT);

// Whether a declared window is too small for a full turn: under the loop's measured floor on the turn's profile, a reply
// and room to work. 2026-12-05: Claude Code's full turn opens on about 15k (its MCP tools behind tool search), so it
// sheds under 49k; its standard turn, everything loaded, under 69k; a lean Pi turn under 36k.
const smallWindow = (window: number | undefined, runtime: AgentCapabilities["runtime"] | undefined, profile: HarnessProfile): window is number => {
    if (window === undefined) {
        return false;
    }
    const floor = runtime === undefined ? undefined : harnessFloor(runtime, profile);
    return window < (floor === undefined ? FULL_TURN_WINDOW : floor + OUTPUT_RESERVE_TOKENS + WORKING_ROOM_TOKENS);
};

// Below this rung of the card's the base prompt itself is swapped, where the runtime lets it be replaced.
const LEAN_WINDOW = Number(LOCAL_MODEL_WINDOWS[1]);

// What a turn is sent without, and on whose say: a window too small for a full turn sheds the guidance and each note a
// role card may drop, and below the lean rung the base prompt too; a harness profile that carries less than the full
// one (contract models/harness/harness-profile.ts) takes what its row says whatever the window. Both can hold of one turn.
export interface TurnTrim {
    // The declared window, where it is what thinned the turn; absent where the profile alone did.
    readonly window?: number;
    // The turn's profile, where it is not the full one: said with the trim, since it is what the turn ran on.
    readonly profile?: Exclude<HarnessProfile, "strong">;
    // Whether each note a role card may drop is shed: a small window's doing. A profile's own notes are its briefing's
    // (turn-briefing.ts briefingOf), dropped before they are composed.
    readonly notes: boolean;
    // This product's guidance block, whole.
    readonly guidance: boolean;
    // The base prompt, swapped for the lean one. By size only where the runtime's instructions are `replace`: an
    // appending runtime's base is not ours to drop. By profile wherever the runtime has a system seam: appended where it
    // cannot replace, in place of the guidance it goes without.
    readonly base: boolean;
}

// Undefined means compose everything; an unknown window is never trimmed by size. `runtime` is the loop the turn runs
// on, whose measured floor decides what a small window is.
export const turnTrim = (
    window: number | undefined,
    instructions: AgentCapabilities["instructions"],
    profile: HarnessProfile = "strong",
    runtime?: AgentCapabilities["runtime"],
): TurnTrim | undefined => {
    const small = smallWindow(window, runtime, profile);
    if (!small && profile === "strong") {
        return undefined;
    }
    const row = HARNESS_PROFILE_SETTINGS[profile];
    return {
        // The declared window whenever one is known, a profile's trim included: peers released before the profile read a
        // trim frame only with its window (agent-events.ts, context_trim), and it is the window the turn ran in either way.
        ...opt("window", window),
        ...opt("profile", profile === "strong" ? undefined : profile),
        notes: small,
        guidance: small || row.guidance === "none",
        base: (small && window < LEAN_WINDOW && instructions === "replace") || (row.basePrompt === "lean" && instructions !== "none"),
    };
};

// One converter for the composer (turnPromptPlacement) and the adapter (sdkSystemPrompt), so built and sent agree.
// Undefined where the prompt keeps every piece, which is a profile that only says its name.
export const promptTrim = (trim: TurnTrim | undefined): PromptTrim | undefined =>
    trim === undefined || (!trim.guidance && !trim.base) ? undefined : { guidance: trim.guidance, base: trim.base };

// The fixtures (rules, role, file locations, gate notes) carry titles no card may drop, so a window never sheds them.
const SHED_TITLES: ReadonlySet<string> = new Set(Object.values(BRIEFING_NOTE_TITLES).flat());

// Carried from planning to the route that adds late notes, so both face the same window and the reader gets one list.
export interface TurnTrimState {
    readonly trim: TurnTrim;
    // What the system prompt held for a trim to take: whether guidance rode at all (a custom prompt already dropped it,
    // a runtime with no system seam never had it), and whether the base was this product's to swap (the owner's own
    // prompt is never shortened).
    readonly system: { readonly guidance: boolean; readonly base: boolean };
    // Titles taken so far, in the order a full turn would have read them.
    readonly omitted: readonly string[];
}

export const trimState = (trim: TurnTrim, system: TurnTrimState["system"]): TurnTrimState => ({ trim, system, omitted: [] });

// Filters a list composed as though nothing were trimmed: the notice may only name notes the turn would have sent.
export const applyTrim = (
    state: TurnTrimState | undefined,
    notes: readonly TurnNote[],
): { readonly notes: TurnNote[]; readonly state: TurnTrimState | undefined } => {
    if (state === undefined || !state.trim.notes) {
        return { notes: [...notes], state };
    }
    const shed = new Set(notes.filter((note) => SHED_TITLES.has(note.title)));
    return {
        notes: notes.filter((note) => !shed.has(note)),
        state: { ...state, omitted: [...state.omitted, ...[...shed].map((note) => note.title)] },
    };
};

// Undefined when nothing a reader would recognise was taken; a swapped base always speaks, and so does a profile that
// is not the full one, on every turn it ran: which harness a turn got is said where the turn is read.
export const trimFrame = (state: TurnTrimState | undefined): ContextTrim | undefined => {
    if (state === undefined) {
        return undefined;
    }
    const { trim, system } = state;
    const omitted = [...state.omitted, ...(trim.guidance && system.guidance ? [GUIDANCE_TITLE] : [])];
    const base = trim.base && system.base;
    if (omitted.length === 0 && !base && trim.profile === undefined) {
        return undefined;
    }
    return { ...opt("window", trim.window), omitted, base, ...opt("profile", trim.profile) };
};
