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

// For a turn whose loop nothing measured, the tier boundaries are the local-model card's own rungs, read from the
// contract rather than transcribed, so the cases move when the card's decision moves.
const FULL = Number(LOCAL_MODEL_WINDOW_DEFAULT);

test("a window that holds a full turn trims nothing", () => {
    expect(turnTrim(FULL, "replace")).toBeUndefined();
    expect(turnTrim(200_000, "replace")).toBeUndefined();
});

// Unknown is not small. Every native subscription and every server that publishes no window lands here, which is most
// of the product, so a wrong answer would be a wrong answer everywhere.
test("an unknown window trims nothing", () => {
    expect(turnTrim(undefined, "replace")).toBeUndefined();
});

test("one rung under a full turn sheds what is optional and keeps the base", () => {
    expect(turnTrim(FULL - 1, "replace")).toEqual({ window: FULL - 1, notes: true, guidance: true, base: false });
});

test("two rungs under, the base goes too", () => {
    expect(turnTrim(16_384, "replace")).toEqual({ window: 16_384, notes: true, guidance: true, base: true });
});

// A runtime that can only add to its own instructions has no base to swap, and the notice must not claim one was.
test("a runtime that cannot replace its base keeps it whatever the window says", () => {
    expect(turnTrim(16_384, "append")).toEqual({ window: 16_384, notes: true, guidance: true, base: false });
    expect(turnTrim(16_384, "none")).toEqual({ window: 16_384, notes: true, guidance: true, base: false });
});

// A loop measured on the wire (harness-floors.ts) sheds by its own fixed cost: under its floor on the turn's profile, a
// reply and room to work, rather than under a rung every loop shares.
test("a measured loop sheds what is optional by its own floor on the turn's profile", () => {
    // Claude Code's full turn opens on about 15k, its MCP tools behind tool search: 48k is short of a full turn, 50k is not.
    expect(turnTrim(48_000, "replace", "strong", "claude-code")).toEqual({ window: 48_000, notes: true, guidance: true, base: false });
    expect(turnTrim(50_000, "replace", "strong", "claude-code")).toBeUndefined();
    // Its standard turn loads every tool up front, which the card's default rung no longer holds whole.
    expect(turnTrim(FULL, "replace", "standard", "claude-code")).toEqual({ window: FULL, profile: "standard", notes: true, guidance: true, base: false });
    // A lean Pi turn carries 2k of its own, so 40k sheds nothing past what the profile does.
    expect(turnTrim(40_000, "append", "lean", "pi")).toEqual({ window: 40_000, profile: "lean", notes: false, guidance: true, base: true });
    // Muse has no driver to measure it on: the card's rungs stand.
    expect(turnTrim(FULL - 1, "replace", "strong", "muse")).toEqual({ window: FULL - 1, notes: true, guidance: true, base: false });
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

test("no trim leaves the composed list exactly as it was", () => {
    const composed = [note(WORKSPACE_MAP_NOTE_TITLE), note(ROLE_NOTE_TITLE)];

    expect(applyTrim(undefined, composed).notes).toEqual(composed);
    expect(trimFrame(applyTrim(undefined, composed).state)).toBeUndefined();
});

// The route assembles two notes AFTER planning (the repo-sync advisory, the hand-off state). They reach the window
// last and must meet the same one, and the reader must be shown one list rather than each place's own.
test("notes added after planning face the same window, and land in the same list", () => {
    const planning = applyTrim(started(turnTrim(16_384, "replace")), [note(WORKSPACE_MAP_NOTE_TITLE)]);

    const late = applyTrim(planning.state, [...planning.notes, note(HANDOFF_STATE_NOTE_TITLE)]);

    expect(late.notes.map((kept) => kept.title)).toEqual([]);
    expect(trimFrame(late.state)?.omitted).toEqual([WORKSPACE_MAP_NOTE_TITLE, HANDOFF_STATE_NOTE_TITLE]);
});

// THE PROPERTY THE NOTICE LIVES OR DIES ON: it may only name what the turn was actually going to send. A note the card
// had already dropped, or this turn was never owed, was not left out by the window.
test("the notice names only what was actually removed", () => {
    const trim = turnTrim(16_384, "replace")!;

    const { state } = applyTrim(trimState(trim, { guidance: true, base: true }), [note(WORKSPACE_MAP_NOTE_TITLE)]);
    const frame = trimFrame(state);

    expect(frame?.omitted).toEqual([WORKSPACE_MAP_NOTE_TITLE, GUIDANCE_TITLE]);
    expect(frame?.window).toBe(16_384);
    expect(frame?.base).toBe(true);
});

// A lean turn that was composing nothing optional anyway has nothing to disclose, and saying so would be noise on
// every message.
test("a lean turn that lost nothing says nothing", () => {
    expect(trimFrame(started(turnTrim(FULL - 1, "replace")))).toBeUndefined();
});

// A swapped base is itself the disclosure, even when the turn was carrying no optional notes at all.
test("a swapped base always speaks", () => {
    expect(trimFrame(started(turnTrim(16_384, "replace")))).toMatchObject({ base: true, omitted: [] });
});

// the harness profile: what a turn runs without whatever its window is (contract models/harness/harness-profile.ts)

test("the full profile trims nothing by itself", () => {
    expect(turnTrim(undefined, "replace", "strong")).toBeUndefined();
    expect(turnTrim(200_000, "replace", "strong")).toBeUndefined();
});

// A standard turn keeps its base and its guidance (on demand, which is the premise's switch, not a trim), so the
// prompt is composed whole; the trim exists to say which profile ran.
test("a standard turn composes its whole prompt and names its profile", () => {
    const trim = turnTrim(undefined, "replace", "standard");

    expect(trim).toEqual({ profile: "standard", notes: false, guidance: false, base: false });
    expect(promptTrim(trim)).toBeUndefined();
    expect(trimFrame(started(trim, { guidance: true, base: true }))).toEqual({ omitted: [], base: false, profile: "standard" });
});

test("a lean turn drops the guidance and swaps the base, whatever its window", () => {
    const lean: TurnTrim = { profile: "lean", notes: false, guidance: true, base: true };

    expect(turnTrim(undefined, "replace", "lean")).toEqual(lean);
    expect(turnTrim(131_072, "replace", "lean")).toEqual({ ...lean, window: 131_072 });
    expect(promptTrim(turnTrim(131_072, "replace", "lean"))).toEqual({ guidance: true, base: true });
    // Appended where the runtime cannot replace, in place of the guidance; a runtime with no system seam has neither.
    expect(turnTrim(undefined, "append", "lean")?.base).toBe(true);
    expect(turnTrim(undefined, "none", "lean")?.base).toBe(false);
});

// The profile's own notes are its briefing's, never composed (turn-briefing.ts); only a small window sheds what was.
test("a profile sheds no composed note by itself, and a small window still does under any profile", () => {
    const composed = [note(ROLE_NOTE_TITLE), note(WORKSPACE_MAP_NOTE_TITLE)];

    expect(applyTrim(started(turnTrim(131_072, "replace", "lean")), composed).notes).toEqual(composed);
    const small = applyTrim(started(turnTrim(40_000, "replace", "lean")), composed);
    expect(small.notes.map((kept) => kept.title)).toEqual([ROLE_NOTE_TITLE]);
    expect(turnTrim(40_000, "replace", "standard")).toEqual({ window: 40_000, profile: "standard", notes: true, guidance: true, base: false });
});

test("the frame says which profile ran, on every turn it did", () => {
    const frame = trimFrame(started(turnTrim(40_000, "replace", "lean"), { guidance: true, base: true }));

    expect(frame).toEqual({ window: 40_000, omitted: [GUIDANCE_TITLE], base: true, profile: "lean" });
    // A lean turn with nothing optional to lose still says it ran lean.
    expect(trimFrame(started(turnTrim(undefined, "none", "lean")))).toEqual({ omitted: [], base: false, profile: "lean" });
});

// The owner's own prompt is never swapped, so the line must not say a base was shortened.
test("a custom prompt keeps its base under a lean profile, and the frame says so", () => {
    const frame = trimFrame(started(turnTrim(undefined, "replace", "lean"), { guidance: false, base: false }));

    expect(frame).toEqual({ omitted: [], base: false, profile: "lean" });
});
