import { LOCAL_MODEL_WINDOW_DEFAULT } from "@intentic/sandbox-contract/schemas/capabilities";
import type { TurnNote } from "@intentic/sandbox-contract/events/transcript";
import { applyTrim, promptTrim, trimFrame, trimState, type TurnTrim, turnTrim } from "./context-trim.js";
import { SKILL_CATALOG_NOTE_TITLE } from "../../../store/loaded-skills.js";
import { ROLE_NOTE_TITLE } from "../../../roles/roles.js";
import { HANDOFF_STATE_NOTE_TITLE } from "../handoff-state.js";
import { GUIDANCE_TITLE } from "../guidance.js";
import { WORKSPACE_MAP_NOTE_TITLE } from "@intentic/agent-context/workspace-map";
import { WORKTREE_NOTE_TITLE } from "../turn-preamble.js";
import { MEMORY_NOTE_TITLE } from "../../../sessions/vocabulary/prompt-envelope.js";

// What a model's own window makes the sandbox stop composing, and what it then says it stopped composing.

const note = (title: string): TurnNote => ({ title, text: `## ${title}\n\nbody` });

// For a turn whose loop nothing measured, the card's own rungs, read from the contract so the cases move when it does.
const FULL = Number(LOCAL_MODEL_WINDOW_DEFAULT);
const LEAN: TurnTrim = { profile: "lean", notes: false, guidance: true, base: true };

test.each<[string, Parameters<typeof turnTrim>, TurnTrim | undefined]>([
    ["a window that holds a full turn", [FULL, "replace"], undefined],
    ["an unknown window, as every native subscription's is", [undefined, "replace"], undefined],
    ["one rung under sheds what is optional", [FULL - 1, "replace"], { window: FULL - 1, notes: true, guidance: true, base: false }],
    ["two rungs under, the base goes too", [16_384, "replace"], { window: 16_384, notes: true, guidance: true, base: true }],
    ["a base that cannot be replaced is kept", [16_384, "append"], { window: 16_384, notes: true, guidance: true, base: false }],
    // A loop measured on the wire sheds by its own fixed cost on the turn's profile (harness-floors.ts).
    ["a measured loop under its own floor", [47_000, "replace", "strong", "claude-code"], { window: 47_000, notes: true, guidance: true, base: false }],
    ["a measured loop over it", [48_000, "replace", "strong", "claude-code"], undefined],
    ["a lean turn on a loop that carries little", [40_000, "append", "lean", "pi"], { ...LEAN, window: 40_000 }],
    ["a loop with no measurement falls back to the rungs", [FULL - 1, "replace", "strong", "muse"], { window: FULL - 1, notes: true, guidance: true, base: false }],
    // The profile takes what its row says whatever the window.
    ["a lean turn drops the guidance and swaps the base, whatever its window", [131_072, "replace", "lean"], { ...LEAN, window: 131_072 }],
    ["a lean turn with no window known", [undefined, "append", "lean"], LEAN],
    ["a lean turn with no system seam has no base to swap", [undefined, "none", "lean"], { ...LEAN, base: false }],
    ["a standard turn only names its profile", [undefined, "replace", "standard"], { profile: "standard", notes: false, guidance: false, base: false }],
    ["a small window still sheds under a profile", [40_000, "replace", "standard"], { window: 40_000, profile: "standard", notes: true, guidance: true, base: false }],
])("%s", (_what, turn, trim) => {
    expect(turnTrim(...turn)).toEqual(trim);
    // A profile that only says its name leaves the prompt whole.
    expect(promptTrim(turnTrim(...turn))).toEqual(trim?.guidance === true ? { guidance: true, base: trim.base } : undefined);
});

// The state a turn starts from, with nothing taken from the system prompt unless a case says so.
const started = (trim: TurnTrim | undefined, system = { guidance: false, base: true }) =>
    trim === undefined ? undefined : trimState(trim, system);

// The set a small window may take is exactly the set a role card may take. Anything outside it either keeps the
// turn on its own branch or explains a missing capability, and a small window is not a reason to become unsafe.
test("the notes no card may drop are the notes a window may not drop either", () => {
    const composed = [
        note(ROLE_NOTE_TITLE),
        note(WORKTREE_NOTE_TITLE),
        note(WORKSPACE_MAP_NOTE_TITLE),
        note(SKILL_CATALOG_NOTE_TITLE),
        note(MEMORY_NOTE_TITLE),
    ];

    const { notes, state } = applyTrim(started(turnTrim(16_384, "replace")), composed);

    expect(notes.map((kept) => kept.title)).toEqual([ROLE_NOTE_TITLE, WORKTREE_NOTE_TITLE, MEMORY_NOTE_TITLE]);
    expect(state?.omitted).toEqual([WORKSPACE_MAP_NOTE_TITLE, SKILL_CATALOG_NOTE_TITLE]);
});

test("a turn with nothing to shed sends the composed list as it was", () => {
    const composed = [note(WORKSPACE_MAP_NOTE_TITLE), note(ROLE_NOTE_TITLE)];

    expect(applyTrim(undefined, composed).notes).toEqual(composed);
    // A profile's own notes are its briefing's, never composed; only a small window sheds what was.
    expect(applyTrim(started(LEAN), composed).notes).toEqual(composed);
});

// The route assembles two notes AFTER planning (the repo-sync advisory, the hand-off state). They reach the window
// last and must meet the same one, and the reader must be shown one list rather than each place's own.
test("notes added after planning face the same window, and land in the same list", () => {
    const planning = applyTrim(started(turnTrim(16_384, "replace")), [note(WORKSPACE_MAP_NOTE_TITLE)]);

    const late = applyTrim(planning.state, [...planning.notes, note(HANDOFF_STATE_NOTE_TITLE)]);

    expect(late.notes.map((kept) => kept.title)).toEqual([]);
    expect(trimFrame(late.state)?.omitted).toEqual([WORKSPACE_MAP_NOTE_TITLE, HANDOFF_STATE_NOTE_TITLE]);
});

// The notice may only name what the turn was actually going to send: a note the card had dropped was not left out by the
// window, and the owner's own prompt is never shortened.
test.each<[string, TurnTrim | undefined, { guidance: boolean; base: boolean }, ReturnType<typeof trimFrame>]>([
    ["no trim", undefined, { guidance: true, base: true }, undefined],
    ["a lean turn that lost nothing says nothing", turnTrim(FULL - 1, "replace"), { guidance: false, base: true }, undefined],
    ["a swapped base always speaks", turnTrim(16_384, "replace"), { guidance: false, base: true }, { window: 16_384, omitted: [], base: true }],
    ["guidance that rode is named", turnTrim(16_384, "replace"), { guidance: true, base: true }, { window: 16_384, omitted: [GUIDANCE_TITLE], base: true }],
    ["a profile is said on every turn it ran", turnTrim(undefined, "replace", "standard"), { guidance: true, base: true }, { omitted: [], base: false, profile: "standard" }],
    ["a custom prompt keeps its base under a profile", LEAN, { guidance: false, base: false }, { omitted: [], base: false, profile: "lean" }],
])("the notice: %s", (_what, trim, system, frame) => {
    expect(trimFrame(started(trim, system))).toEqual(frame);
});
