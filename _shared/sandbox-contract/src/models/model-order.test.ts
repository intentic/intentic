import { compareModelIds, compareUnrankedModelIds, familyOf, FRONTIER_LINES, isFrontierModel, latestInLine, modelRungOf, namesThinking, newerRelease, releaseOf, sameRelease } from "./model-order.js";

// The order every provider's catalog is served and browsed in. Its head is the model a turn with no pin runs, so an order
// wrong here is a model nobody picked.

// Each row is an order; every id must sort into it from both directions.
test.each<[string, string[]]>([
    ["the frontier line above the cheap one, newest release first, a release's named tiers strongest first", ["gpt-5.7", "gpt-5.6-sol", "gpt-5.6-terra", "gpt-5.6-luna", "gpt-5.5", "gpt-5.1-codex", "gpt-5.4-mini"]],
    ["Gemini's tier words, the rightmost deciding", ["gemini-3-pro", "gemini-3-flash", "gemini-3-flash-lite"]],
    ["Devin's current Flash above its older slow rung", ["swe-2-flash-medium", "swe-1.6-slow"]],
    ["Grok's, its 4.20 read as 4.2", ["grok-4.7", "grok-4.3", "grok-4.20-0309-reasoning", "grok-4", "grok-4-fast", "grok-code-fast-1"]],
    ["another vendor's .20 as its twentieth minor", ["gpt-5.20", "gpt-5.6"]],
    [
        "Kimi's k-prefixed releases, Flash and Pro flagships ahead of the plain line",
        [
            "kimi-k3.2-flash",
            "kimi-k3.1-pro",
            "kimi-k3.1-pro-highspeed",
            "kimi-k3",
            "kimi-k3-256k",
            "kimi-k2.8-code-preview",
            "kimi-k2.7-code-highspeed",
            "kimi-k2.6",
            "kimi-k2-thinking",
        ],
    ],
    ["an alias naming no release below those that do", ["kimi-k2-0711-preview", "kimi-latest"]],
    ["a new family with no tier word among the frontier", ["claude-opus-6", "claude-mythos-5", "claude-sonnet-5", "claude-haiku-5"]],
    ["a date stamp as a build, never a version", ["claude-opus-4-1-20250805", "claude-opus-4-20250514"]],
    ["two builds of one release by date", ["claude-haiku-4-5-20260210", "claude-haiku-4-5-20251001"]],
    ["a renamed line's unnumbered id above the numbered ones it replaced", ["gemini-3.1-pro", "gemini-helium", "gemini-4-hydrogen", "gemini-3.8-flash"]],
    // The Google channel as its translator publishes it: one row per thinking level, ids that agree on nothing. A quiet row
    // carrying version digits once led its tier over the same model's loud row, which carries none.
    [
        "a quiet rung under its own tier's ordinary rows, and open weights on the cheap one",
        ["claude-opus-4-6-thinking", "gemini-pro-agent", "gemini-3.1-pro-low", "claude-sonnet-4-6", "claude-sonnet-4-6-minimal", "gemini-3.1-flash-lite", "gpt-oss-120b-medium", "gpt-oss-120b-low"],
    ],
])("orders %s", (_name, ordered) => {
    expect(ordered.toReversed().toSorted(compareUnrankedModelIds)).toEqual(ordered);
    expect(ordered.toSorted(compareUnrankedModelIds)).toEqual(ordered);
});

test("a ranked catalog's ties keep the provider's own order, where a set's break by id", () => {
    expect(["claude-opus-5", "claude-fable-5"].toSorted(compareModelIds)).toEqual(["claude-opus-5", "claude-fable-5"]);
    expect(["claude-opus-5", "claude-fable-5"].toSorted(compareUnrankedModelIds)).toEqual(["claude-fable-5", "claude-opus-5"]);
});

test("a family is an id without its version, and an id of nothing else is its own", () => {
    expect(["claude-opus-4-8", "claude-haiku-4-5-20251001", "gpt-5.1", "gpt-5.1-codex", "kimi-k3", "4-5", ""].map(familyOf)).toEqual(["claude-opus", "claude-haiku", "gpt", "gpt-codex", "kimi", "4-5", ""]);
    expect(releaseOf("claude-opus-4-1-20250805")).toEqual({ version: [4, 1], date: 20250805 });
});

test("only an id spelling a level above the quiet end is said to think", () => {
    const ids = ["gemini-3.6-flash-high", "gpt-oss-120b-medium", "kimi-k2-thinking", "gemini-3.1-pro-low", "claude-haiku-4-5-20251001", "kimi-k2"];
    expect(ids.filter(namesThinking)).toEqual(ids.slice(0, 3));
});

// The frontier table decides what a turn is told (the sandbox's agent/prompt/guidance.ts), so an id it cannot place is not on it.
test("the frontier is the listed lines from their first release, however a channel spells the id", () => {
    const on = [
        "claude-opus-5-5",
        "claude-opus-4-1-20250805",
        "claude-opus-5-5-high",
        "claude-opus-4-6-thinking",
        "claude-opus-5-5[1m]",
        "anthropic/claude-opus-5-5",
        "gpt-5.6-sol",
        "gpt-6-astra",
        "gpt-5.1-codex-max",
        "gemini-3.1-pro-low",
        "gemini-pro-agent",
        "grok-4.20-0309-reasoning",
    ];
    // Overtaken by Astra from 6, an older release, a cheaper rung, and ids no tier word ranks.
    const off = ["gpt-6-sol", "claude-opus-3", "gemini-2.5-pro", "grok-3", "claude-sonnet-5-5", "gpt-5.6-terra", "gpt-5.4-mini", "gpt-oss-120b-medium", "grok-4-fast", "kimi-k3", "glm-5", "", undefined];
    expect(on.filter((id) => !isFrontierModel(id))).toEqual([]);
    expect(off.filter(isFrontierModel)).toEqual([]);
    const families = FRONTIER_LINES.map((line) => line.family);
    expect(new Set(families).size).toBe(families.length);
});

test("the same release is found under another catalog's spelling, never a neighbour's", () => {
    expect(sameRelease(["claude-opus-4-5-20251101", "claude-opus-5-20260201"], "claude-opus-5")).toBe("claude-opus-5-20260201");
    expect(sameRelease(["claude-opus-5-20260201"], "claude-opus-6")).toBeUndefined();
    expect(sameRelease(["claude-sonnet-5-5"], "claude-opus-5-5")).toBeUndefined();
});

// "The latest Opus": what a list entry that follows its line runs (model-pins.ts followLatest).
test.each<[string, string[], string, string | undefined]>([
    ["the newest of its line", ["claude-sonnet-5-6", "claude-opus-5-6", "claude-opus-5-5", "claude-fable-6"], "claude-opus-4-6", "claude-opus-5-6"],
    ["from a line named without a version", ["claude-sonnet-5-6", "claude-opus-5-6"], "claude-sonnet", "claude-sonnet-5-6"],
    ["never another line", ["gpt-6.3-astra", "gpt-6-luna"], "gpt-6.1-terra", undefined],
    ["nothing where nothing is listed", [], "claude-opus-5-5", undefined],
    ["past a level spelled into the id", ["gemini-4-neon-xhigh", "gemini-5-neon"], "gemini-4-neon-xhigh", "gemini-5-neon"],
    // Medium is the one Devin gives away: a newer High is another offer.
    ["holding its level while the list has it", ["swe-2-flash-medium", "swe-3-flash-high"], "swe-2-flash-medium", "swe-2-flash-medium"],
    ["the newest at its level", ["swe-2-flash-medium", "swe-3-flash-high", "swe-3-flash-medium"], "swe-2-flash-medium", "swe-3-flash-medium"],
    ["another level once its own is gone", ["swe-3-flash-high"], "swe-2-flash-medium", "swe-3-flash-high"],
    ["across the vendor's rename", ["gemini-3.8-flash", "gemini-helium", "gemini-4-hydrogen"], "gemini-3.8-flash", "gemini-helium"],
    ["under the old name until the new one is listed", ["gemini-3-flash", "gemini-3.8-flash"], "gemini-3-flash", "gemini-3.8-flash"],
])("the latest of a model's line: %s", (_name, listed, id, latest) => {
    expect(latestInLine(listed, id)).toBe(latest);
});

// What an offer leaves out: Google sells Claude a release behind Anthropic, so `served` is every connected provider's list.
test("a newer release is of the same line, and neither another build nor an unnumbered id has one", () => {
    const served = ["claude-opus-5-6", "claude-opus-5-5", "claude-opus-5-20260201", "claude-sonnet-5-6", "gemini-pro-orchestrator-neon"];
    for (const id of ["claude-opus-5-5", "claude-opus-5-5-high", "claude-opus-4-6-thinking", "claude-opus-4-5-20251101"]) {
        expect(newerRelease(served, id), id).toBe("claude-opus-5-6");
    }
    for (const id of ["claude-opus-5-6", "claude-fable-5-1", "gemini-pro-orchestrator-neon", "auto"]) {
        expect(newerRelease(served, id), id).toBeUndefined();
    }
    expect(newerRelease(["claude-opus-5-20260201"], "claude-opus-5")).toBeUndefined();
});

test.each([
    ["claude-opus-5-6", 0],
    ["kimi-k3", 0],
    ["kimi-k3.2-flash", 0],
    ["gpt-6.1-terra", 1],
    ["gpt-6-luna", 2],
    // Makers whose best is not a frontier model, one rung below what the name says.
    ["xai/grok-4.7", 1],
    ["grok-4-fast", 2],
    ["glm-5.3-flash", 2],
])("%s stands on rung %d", (id, rung) => {
    expect(modelRungOf(id)).toBe(rung);
});
