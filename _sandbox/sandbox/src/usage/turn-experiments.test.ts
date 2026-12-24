import type { UsageTurn } from "@intentic/sandbox-contract/schemas/providers/usage";
import { MIN_ARM_TURNS } from "@intentic/agent-context/arm-stats";
import { GUIDANCE_ON_DEMAND_REVISION } from "../agent/run/decide/experiments.js";
import { readTurnExperiments } from "./turn-experiments.js";
import { opt } from "../opt.js";
import type { UsageStore } from "./usage-store.js";

const turn = (overrides: Partial<UsageTurn>): UsageTurn => ({
    at: 1,
    day: "2026-07-29",
    provider: "claude",
    harness: "native",
    turns: 1,
    inputTokens: 100,
    outputTokens: 1000,
    cacheReadTokens: 0,
    cacheCreationTokens: 0,
    costUsd: 0.01,
    durationMs: 1000,
    ...overrides,
});

const storeOf = (turns: readonly UsageTurn[]): UsageStore =>
    ({
        turns: () => Promise.resolve([...turns]),
    }) as unknown as UsageStore;

const toolArms = (on: number, off: number, onPrompt: number, offPrompt: number): UsageTurn[] => [
    ...Array.from({ length: on }, (_, index) =>
        turn({ conversationId: `on-${index}`, toolSearchArm: true, openingCacheReadTokens: onPrompt - 1000, openingCacheCreationTokens: 1000, failedCalls: 1 }),
    ),
    ...Array.from({ length: off }, (_, index) =>
        turn({ conversationId: `off-${index}`, toolSearchArm: false, openingCacheReadTokens: offPrompt - 1000, openingCacheCreationTokens: 1000, failedCalls: 1 }),
    ),
];

// The opening prompt a turn sent, as tool search reads it: cache reads plus writes.
const promptTurn = (conversationId: string, arm: boolean, prompt: number, over: Partial<UsageTurn> = {}): UsageTurn =>
    turn({ conversationId, toolSearchArm: arm, openingCacheReadTokens: prompt - 1000, openingCacheCreationTokens: 1000, ...over });

test("reports both arms but withholds the delta until each clears the threshold", async () => {
    const { toolSearch } = await readTurnExperiments(storeOf(toolArms(MIN_ARM_TURNS, MIN_ARM_TURNS - 1, 30_000, 60_000)), {});
    expect(toolSearch?.metrics[0].on.turns).toBe(MIN_ARM_TURNS);
    expect(toolSearch?.metrics[0].off.turns).toBe(MIN_ARM_TURNS - 1);
    expect(toolSearch?.metrics[0].deltaPct).toBeUndefined();
    expect(toolSearch?.metrics[0].marginPct).toBeUndefined();
    expect(toolSearch?.metrics[0].saved).toBeUndefined();
});

test("a long conversation contributes one sample rather than manufacturing independent turns", async () => {
    const arms = [...Array.from({ length: 20 }, () => promptTurn("one-long-chat", true, 20_000)), promptTurn("one-control", false, 50_000)];
    const { toolSearch } = await readTurnExperiments(storeOf(arms), {});
    expect(toolSearch?.metrics[0]).toMatchObject({ on: { turns: 1, mean: 20_000 }, off: { turns: 1, mean: 50_000 } });
});

test("a delta whose margin spans zero is not a delta: only its resolution is reported", async () => {
    const noisy = [
        ...Array.from({ length: 40 }, (_, index) => promptTurn(`on-${index}`, true, index % 2 === 0 ? 2_000 : 18_000)),
        ...Array.from({ length: 40 }, (_, index) => promptTurn(`off-${index}`, false, index % 2 === 0 ? 1_500 : 18_000)),
    ];
    const { toolSearch } = await readTurnExperiments(storeOf(noisy), {});
    expect(toolSearch?.metrics[0].on.turns).toBe(40);
    expect(toolSearch?.metrics[0].marginPct).toBeGreaterThan(0);
    expect(toolSearch?.metrics[0].deltaPct).toBeUndefined();
    expect(toolSearch?.metrics[0].saved).toBeUndefined();
});

// One runaway conversation used to carry its arm: identical arms read 42 vs 28 on the ledger, and a shuffled-label check
// called one no-effect split in ten significant. Capped at the pooled 95th percentile, it counts as high, not unbounded.
test("one runaway conversation counts as high, not as a difference between the arms", async () => {
    const arms = [...toolArms(40, 40, 20_000, 20_000), promptTurn("runaway", true, 9_000_000)];
    const { toolSearch } = await readTurnExperiments(storeOf(arms), {});
    expect(toolSearch?.metrics[0].on.mean).toBe(20_000);
    expect(toolSearch?.metrics[0].deltaPct).toBeUndefined();
});

test("failed and cancelled turns are dropped from the population", async () => {
    const healthy = toolArms(MIN_ARM_TURNS, MIN_ARM_TURNS, 40_000, 40_000);
    const failures = Array.from({ length: MIN_ARM_TURNS }, () => promptTurn("fail", true, 2_000, { outcome: "error" }));
    const stopped = Array.from({ length: MIN_ARM_TURNS }, () => promptTurn("stop", true, 2_000, { outcome: "cancelled" }));

    const clean = await readTurnExperiments(storeOf(healthy), {});
    const polluted = await readTurnExperiments(storeOf([...healthy, ...failures, ...stopped]), {});

    expect(polluted.toolSearch).toEqual(clean.toolSearch);
});

/* ---- the project map, judged on the opening turn it was sent to ---- */

// A treated opening turn carries the size of the map it was sent, as the ledger's rows do.
const mapConversation = (id: string, arm: boolean, listings: readonly number[], over: Partial<UsageTurn> = {}): UsageTurn[] =>
    listings.map((openingListings, index) =>
        turn({ conversationId: id, mapArm: arm, turnIndex: index, at: index + 1, openingListings, ...opt("mapChars", arm && index === 0 ? 1200 : undefined), ...over }),
    );

// `onShare` of the treated conversations' opening turns list the root once and the rest list nothing; likewise `offShare`.
const mapArms = (on: number, off: number, onShare: number, offShare: number, over: Partial<UsageTurn> = {}): UsageTurn[] => [
    ...Array.from({ length: on }, (_, index) => mapConversation(`on-${index}`, true, [index < Math.round(on * onShare) ? 1 : 0], over)).flat(),
    ...Array.from({ length: off }, (_, index) => mapConversation(`off-${index}`, false, [index < Math.round(off * offShare) ? 1 : 0], over)).flat(),
];

test("the map is judged on the share of opening turns that listed directories", async () => {
    const { map } = await readTurnExperiments(storeOf(mapArms(40, 40, 0.3, 0.6)), {});
    expect(map?.metrics.map((reading) => reading.metric)).toEqual(["openedWithListing", "callsBeforeTarget"]);
    expect(map?.sampleUnit).toBe("opening turns");
    expect(map?.metrics[0]).toMatchObject({ on: { turns: 40, mean: 0.3 }, off: { turns: 40, mean: 0.6 } });
    expect(map?.metrics[0].deltaPct).toBeCloseTo(-50, 0);
});

/* Only the opening turn is sampled because later turns lack the opening note. */
test("only the opening turn of a conversation is the map's sample", async () => {
    const arms = [
        ...Array.from({ length: 40 }, (_, index) => mapConversation(`on-${index}`, true, [0, 9, 9, 9])).flat(),
        ...Array.from({ length: 40 }, (_, index) => mapConversation(`off-${index}`, false, [2, 9, 9, 9])).flat(),
    ];
    const { map } = await readTurnExperiments(storeOf(arms), {});
    expect(map?.metrics[0]).toMatchObject({ on: { turns: 40, mean: 0 }, off: { turns: 40, mean: 1 } });
});

/* ---- an earlier comparison's answer, kept while a restarted one is early ---- */

const cohortArms = (cohort: string | undefined, at: number, on: number, off: number, onShare: number, offShare: number): UsageTurn[] =>
    mapArms(on, off, onShare, offShare, cohort === undefined ? { at } : { at, mapCohort: cohort }).map((row) => ({
        ...row,
        conversationId: `${cohort ?? "unstamped"}-${row.conversationId ?? ""}`,
    }));

test("a restarted comparison carries the last one that reached an answer, with its dates", async () => {
    const rows = [...cohortArms(undefined, 1000, 60, 60, 0.2, 0.5), ...cohortArms("map-vs-none-2", 5000, 5, 5, 0, 1)];
    const { map } = await readTurnExperiments(storeOf(rows), {});
    expect(map?.cohort).toBe("map-vs-none-2");
    expect(map?.metrics[0].marginPct).toBeUndefined();
    expect(map?.previous).toMatchObject({ from: 1000, to: 1000, metrics: [{ metric: "openedWithListing", on: { mean: 0.2 }, off: { mean: 0.5 } }] });
    expect(map?.previous?.metrics[0]?.deltaPct).toBeCloseTo(-60, 0);
    // Opening turns edited nothing here, so the second reading never answered and is not carried.
    expect(map?.previous?.metrics).toHaveLength(1);
});

// Codex counts about twelve failed calls a turn to Claude Code's two: pooled, a comparison reads the two loops' mix.
test("a comparison is read within the loop that ran most of its conversations", async () => {
    const claude = mapArms(MIN_ARM_TURNS, MIN_ARM_TURNS, 0.5, 1);
    const codex = mapArms(5, 5, 0, 0).map((row) => ({ ...row, conversationId: `codex-${row.conversationId}`, provider: "codex", runtime: "codex" }));
    const { map } = await readTurnExperiments(storeOf([...claude, ...codex]), {});
    expect(map?.metrics[0].on).toEqual({ turns: MIN_ARM_TURNS, mean: 0.5 });
    expect(map?.metrics[0].off).toEqual({ turns: MIN_ARM_TURNS, mean: 1 });
});

// The on-demand guidance judged on what it takes out of a conversation's first request, and on what a conversation that
// used one of the capabilities it says in a line did with it: a coding conversation that used none is no sample of that.
const onDemandTurn = (conversationId: string, arm: boolean, over: Partial<UsageTurn> = {}): UsageTurn =>
    turn({
        conversationId,
        turnIndex: 0,
        guidanceOnDemandArm: arm,
        guidanceOnDemandCohort: GUIDANCE_ON_DEMAND_REVISION,
        openingCacheReadTokens: arm ? 30_000 : 31_000,
        openingCacheCreationTokens: 0,
        callsBeforeTarget: 6,
        failedCalls: 3,
        ...over,
    });

// The paragraphs it moved grew on 2026-12-04 (the owner's computers, their own browser, sound, cameras): the rows before
// are read apart, and their answer is carried only while the new revision is early.
test("the on-demand guidance reads its current revision apart from the shorter one before it", async () => {
    const unstamped = (over: Partial<UsageTurn>): Partial<UsageTurn> => ({ ...over, at: 1000, guidanceOnDemandCohort: undefined });
    const rows = [
        ...Array.from({ length: 40 }, (_, i) => onDemandTurn(`old-on-${i}`, true, unstamped({ openingCacheReadTokens: 20_000 }))),
        ...Array.from({ length: 40 }, (_, i) => onDemandTurn(`old-off-${i}`, false, unstamped({ openingCacheReadTokens: 30_000 }))),
        ...Array.from({ length: 5 }, (_, i) => onDemandTurn(`new-on-${i}`, true, { at: 5000 })),
        ...Array.from({ length: 5 }, (_, i) => onDemandTurn(`new-off-${i}`, false, { at: 5000 })),
    ];
    const { guidanceOnDemand } = await readTurnExperiments(storeOf(rows), {});
    expect(guidanceOnDemand?.cohort).toBe(GUIDANCE_ON_DEMAND_REVISION);
    expect(guidanceOnDemand?.metrics[0]).toMatchObject({ on: { turns: 5, mean: 30_000 }, off: { turns: 5, mean: 31_000 } });
    // The old rows carry no capability use, so only their first request answered.
    expect(guidanceOnDemand?.previous).toMatchObject({ from: 1000, to: 1000, metrics: [{ metric: "firstPrompt", on: { mean: 20_000 }, off: { mean: 30_000 } }] });
    expect(guidanceOnDemand?.previous?.metrics).toHaveLength(1);
});

// A spawned child draws its root's arm (decide/turn-premise.ts armKeyOf), so a root and its children are one draw: counted
// apart, a root that fans out to twenty children would put twenty-one samples in its arm.
test("a spawned child is counted in its root's sample where it takes its root's arm", async () => {
    const child = (id: string, parent: string, arm: boolean): UsageTurn =>
        onDemandTurn(id, arm, { actor: `agent:${parent}`, openingCacheReadTokens: arm ? 10_000 : 11_000 });
    const rows = [
        ...Array.from({ length: 40 }, (_, i) => onDemandTurn(`on-${i}`, true, { actor: "owner@example.com" })),
        ...Array.from({ length: 40 }, (_, i) => onDemandTurn(`off-${i}`, false, { actor: "owner@example.com" })),
        // Ten children of one root, and a grandchild under one of them, all on the root's arm.
        ...Array.from({ length: 10 }, (_, i) => child(`kid-${i}`, "on-0", true)),
        child("grandkid", "kid-0", true),
    ];
    const { guidanceOnDemand } = await readTurnExperiments(storeOf(rows), {});
    expect(guidanceOnDemand?.metrics[0].on.turns).toBe(40);
    expect(guidanceOnDemand?.metrics[0].off.turns).toBe(40);
    // The root's sample is the mean of its tree's first requests: (30k + 11 × 10k) / 12, against 30k for the other 39.
    expect(guidanceOnDemand?.metrics[0].on.mean).toBe(Math.round((39 * 30_000 + (30_000 + 11 * 10_000) / 12) / 40));
});
