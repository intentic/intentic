import { OPENCODE_GEMINI_PROVIDER } from "@intentic/sandbox-contract/models/provider-specs";
import type { ChildSpawnSpec } from "../children.js";
import { memoryFleet } from "../../../conversations/registry/agents-registry.testing.js";
import { canonicalSpawn, drivenTurn, failedOnCapacity, movesOn, onOwnLane, parentLaneOf, sameModel, wearingParent } from "../child-spec.js";

/* A lead told to "name your own" provider guessed `anthropic` for this sandbox's `claude`, and all four of its children
   were refused (2026-12-01): a spawn takes what it leaves out from the turn that spawns it, and since 2026-12-08 thinks as
   hard as that turn on that turn's own model. */
const OWN = { provider: "claude", model: "opus", effort: "high" };
test.each([
    [{}, OWN, OWN],
    [{ effort: "max" }, OWN, { ...OWN, effort: "max" }],
    [{ model: "opus" }, OWN, OWN],
    [{ model: "sonnet" }, OWN, { provider: "claude", model: "sonnet" }],
    [{ provider: "codex", model: "gpt-6" }, OWN, { provider: "codex", model: "gpt-6" }],
    [{}, { provider: "claude", model: "opus" }, { provider: "claude", model: "opus" }],
    // A runtime's alias for a provider is the provider it is, so the parent's model still goes with it.
    [{ provider: "intentic-gemini" }, { provider: "gemini", model: "pro" }, { provider: "gemini", model: "pro" }],
])("a spawn naming %j under a parent on %j runs as %j", (asked, own, runs) => {
    expect(onOwnLane({ prompt: "p", ...asked }, own)).toEqual({ prompt: "p", ...runs });
});

test.each([
    [{ provider: "codex" }, OWN],
    [{}, { provider: "claude" }],
    [{}, undefined],
])("a spawn naming %j under a parent on %j is refused, for want of a model", (asked, own) => {
    expect(onOwnLane({ prompt: "p", ...asked }, own)).toHaveProperty("refused");
});

test("the parent's lane is its live turn's, with the model its record keeps for that provider where that turn named none", () => {
    const agents = { entry: (id: string) => (id === "lead" ? { profile: { provider: "claude", model: "opus" } } : undefined) };
    expect(parentLaneOf(agents, "lead", { provider: "claude", effort: "high" })).toEqual(OWN);
    expect(parentLaneOf(agents, "lead", { provider: "codex" })).toEqual({ provider: "codex" });
    expect(parentLaneOf(agents, "lead", undefined)).toEqual({ provider: "claude", model: "opus" });
    expect(parentLaneOf(agents, "nobody", undefined)).toBeUndefined();
});

// An agent running under OpenCode names Gemini by OpenCode's alias for it.
test("a spawn naming a runtime's alias, for itself or a fallback, enters as the provider it is", () => {
    const named = (provider: string) => ({ prompt: "p", provider, model: "flash", fallbacks: [{ provider, model: "pro" }, { provider: "claude", model: "haiku" }] });
    expect(canonicalSpawn(named(OPENCODE_GEMINI_PROVIDER))).toEqual(named("gemini"));
});

// 2026-10-17: a Kimi child's re-run ran on kimi-k3 after kimi-k3-256k was taken off the list, and nothing said so.
test("an alias or a window suffix is the model asked for; a shorter id is another model", () => {
    expect(sameModel("claude-opus-5-5", "opus")).toBe(true);
    expect(sameModel("claude-sonnet-4-6[1m]", "claude-sonnet-4-6")).toBe(true);
    expect(sameModel("kimi-k3", "kimi-k3-256k")).toBe(false);
});

// A routed provider whose accounts left all wait on their owner's verification refuses every re-run alike until the owner
// acts: a child with fallbacks moves to the next one, as for an account refused outright.
test("a child with fallbacks moves on from an account its provider wants verified, and one without ends", () => {
    const child = (count: number): Pick<ChildSpawnSpec, "fallbacks"> => ({ fallbacks: Array.from({ length: count }, () => ({ provider: "claude", model: "opus" })) });
    const verify = { kind: "error", code: "account-not-verified", message: "Verify your account to continue." } as const;
    expect([movesOn(child(1), verify), movesOn(child(0), verify), movesOn(child(1), { ...verify, code: undefined })]).toEqual([true, false, false]);
});

// 2026-11-17: a child whose runner's workspace prep failed was named in "Capacity is back" notices.
test.each([
    ["rate_limit", true],
    ["trial-exhausted", true],
    ["provider-outage", true],
    ["workspace-setup", false],
    ["claude-not-entitled", false],
    [undefined, false],
])("a turn failed on %s waits on capacity: %p", (code, capacity) => {
    expect(failedOnCapacity({ ...drivenTurn(false), failure: "it failed", code, errored: true })).toBe(capacity);
    expect(failedOnCapacity({ ...drivenTurn(false), failure: "it failed", code, errored: false })).toBe(false);
});

// A remote parent's full turn standing lives on its runner; the parent-side registry profile still names what children wear.
test("a child inherits a remote parent's role and safety fallback from its registry profile", () => {
    const actors = memoryFleet().conversations;
    expect(
        wearingParent(actors, { conversationId: "lead" }, { prompt: "p", provider: "claude", model: "opus" }, { actsAs: "maintainer", safeguardFallback: true }),
    ).toMatchObject({ actsAs: "maintainer", safeguardFallback: true });
});
