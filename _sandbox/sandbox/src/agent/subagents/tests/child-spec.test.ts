import type { ChildRecord } from "../children.js";
import { childOpening, movesOn, onOwnLane, ownLaneOf, parentLaneOf } from "../child-spec.js";

test("a child's opening turn carries its checkout scope to the conversation identity", () => {
    expect(childOpening({ prompt: "read files", provider: "claude", model: "opus", paths: ["FIRMA/KADRY"] }, "move")).toMatchObject({
        checkoutPaths: ["FIRMA/KADRY"],
    });
});

/* A lead told to "name your own" provider guessed `anthropic` for this sandbox's `claude`, and all four of its children
   were refused (2026-12-01): a spawn now takes what it leaves out from the turn that spawns it. */
describe("a spawn on its parent's own lane", () => {
    const OWN = { provider: "claude", model: "claude-opus-5-5" };

    test("a spawn naming neither runs on the parent's provider and model", () => {
        expect(onOwnLane({ prompt: "port it" }, OWN)).toEqual({ prompt: "port it", provider: "claude", model: "claude-opus-5-5" });
    });

    test("what a spawn names wins, and a model alone stays on the parent's provider", () => {
        expect(onOwnLane({ prompt: "p", provider: "codex", model: "gpt-6" }, OWN)).toMatchObject({ provider: "codex", model: "gpt-6" });
        expect(onOwnLane({ prompt: "p", model: "claude-sonnet-4-6" }, OWN)).toMatchObject({ provider: "claude", model: "claude-sonnet-4-6" });
        // A runtime's alias for a provider is the provider it is, so the parent's model still goes with it.
        expect(onOwnLane({ prompt: "p", provider: "intentic-gemini" }, { provider: "gemini", model: "gemini-3-pro" })).toMatchObject({ provider: "gemini", model: "gemini-3-pro" });
    });

    test("another provider named without a model is refused, since a model is its own provider's word", () => {
        expect(onOwnLane({ prompt: "p", provider: "codex" }, OWN)).toEqual({ refused: expect.stringContaining("Name a model of codex too") });
    });

    test("with no lane known, or no model for it, the refusal says what to name", () => {
        expect(onOwnLane({ prompt: "p" }, undefined)).toEqual({ refused: expect.stringContaining("Name a provider and a model") });
        expect(onOwnLane({ prompt: "p" }, { provider: "claude" })).toEqual({ refused: expect.stringContaining("Name a model of claude") });
    });

    /* A lead at high effort fanned out to children at extra-high (2026-12-08, ADEMark C1), which wrote a third more
       output than Claude Code's subagents, which think as hard as their parent: a child on the turn's model now does. */
    test("a spawn naming no effort thinks as hard as its parent's turn, on that turn's own model only", () => {
        const own = { ...OWN, effort: "high" };
        expect(onOwnLane({ prompt: "p" }, own)).toEqual({ prompt: "p", provider: "claude", model: "claude-opus-5-5", effort: "high" });
        expect(onOwnLane({ prompt: "p", model: "claude-opus-5-5" }, own)).toMatchObject({ effort: "high" });
        // A level the spawn names wins; another model, or another provider, takes none of the turn's.
        expect(onOwnLane({ prompt: "p", effort: "max" }, own)).toMatchObject({ effort: "max" });
        expect(onOwnLane({ prompt: "p", model: "claude-sonnet-4-6" }, own)).not.toHaveProperty("effort");
        expect(onOwnLane({ prompt: "p", provider: "codex", model: "gpt-6" }, own)).not.toHaveProperty("effort");
        // A turn that named no level lends none: the engine's own default for a child decides (spawn-catalog.ts).
        expect(onOwnLane({ prompt: "p" }, OWN)).not.toHaveProperty("effort");
    });

    test("the parent's lane is its live turn's, with the model its record keeps where that turn named none", () => {
        const agents = { entry: (id: string) => (id === "lead" ? { profile: { provider: "claude", model: "claude-opus-5-5" } } : undefined) };
        expect(parentLaneOf(agents, "lead", { provider: "claude" })).toEqual(OWN);
        expect(parentLaneOf(agents, "lead", { provider: "codex", model: "gpt-6" })).toEqual({ provider: "codex", model: "gpt-6" });
        // Another provider's record lends this turn no model.
        expect(parentLaneOf(agents, "lead", { provider: "codex" })).toEqual({ provider: "codex" });
        expect(parentLaneOf(agents, "lead", undefined)).toEqual(OWN);
        expect(parentLaneOf(agents, "nobody", undefined)).toBeUndefined();
        expect(ownLaneOf({ agent: "claude", model: "" })).toEqual({ provider: "claude" });
        // The turn's effort rides along, also where the record lends the model.
        expect(ownLaneOf({ agent: "claude", model: "claude-opus-5-5", effort: "high" })).toEqual({ ...OWN, effort: "high" });
        expect(ownLaneOf({ agent: "claude", effort: "" })).toEqual({ provider: "claude" });
        expect(parentLaneOf(agents, "lead", { provider: "claude", effort: "high" })).toEqual({ ...OWN, effort: "high" });
    });
});

// A routed provider whose accounts left all wait on their owner's verification refuses every re-run alike until the owner
// acts: a child with fallbacks moves to the next one, as for an account refused outright.
test("a child with fallbacks moves on from an account its provider wants verified, and one without ends", () => {
    const child = (fallbacks: number): Pick<ChildRecord, "spec" | "cancelled"> => ({
        spec: { prompt: "p", provider: "gemini", model: "gemini-3-pro", fallbacks: Array.from({ length: fallbacks }, () => ({ provider: "claude", model: "opus" })) },
        cancelled: false,
    });
    const verify = { kind: "error", code: "account-not-verified", message: "Verify your account to continue." } as const;
    expect(movesOn(child(1), verify)).toBe(true);
    expect(movesOn(child(0), verify)).toBe(false);
    expect(movesOn(child(1), { kind: "error", message: "Verify your account to continue." })).toBe(false);
});
