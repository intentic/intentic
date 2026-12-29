import { handsOffRules } from "@intentic/sandbox-contract/schemas/sandbox-mode";
import { SandboxSettingsSchema } from "@intentic/sandbox-contract/schemas/settings";
import { unstubbed } from "@intentic/testing";
import type { Services } from "../../../composition.js";
import { memoryFleet } from "../../registry/agents-registry.testing.js";
import type { IsolatedAgent } from "../../registry/agents-store.js";
import { isolatedAgent } from "../../registry/agents-store.testing.js";
import { type BehindLandsDeps, landBehindLands } from "../behind-lands.js";
import { landAgent, type LandOutcome } from "../land.js";
import { syncBeforeLand } from "../sync.js";
import { versionOwed, versionSettling } from "../version-landed.js";
import { commitAll, commitFiles, landWorkspace, lines, logger, perf, read, sh, write } from "./land-workspace.testing.js";

// TWO LANDS AT ONCE, over real git. The second waits for the version commits owed, rebases, and is then judged; the
// first can write the tree in between. On 2026-12-29 the second was refused on what the first had just written as the
// owner's own edits, and its card asked the owner about them in a sandbox where only agents edit.

// Close enough to the second's to refuse its patch while uncommitted, far enough to merge with it once committed.
const FIRST = lines({ 3: "the first conversation's line" });

const HANDS_ON = SandboxSettingsSchema.parse({ rules: [] });
const HANDS_OFF = SandboxSettingsSchema.parse({ mode: "hands-off", rules: handsOffRules([]) });

const twoLands = async (second: string, settings = HANDS_ON) => {
    const { work, worktrees } = await landWorkspace();
    const begin = async (id: string, content: string): Promise<IsolatedAgent> => {
        const { cwd, repos } = await worktrees.ensure(id, []);
        await commitFiles(cwd, { "app.ts": content });
        return isolatedAgent(repos, { id });
    };
    const first = await begin("first", FIRST);
    let entry = await begin("second", second);
    const { conversations } = memoryFleet();
    const services = unstubbed<BehindLandsDeps>("services", {
        agentWorktrees: worktrees,
        logger,
        perf,
        conversations,
        runnerParent: {},
        agents: unstubbed<Services["agents"]>("agents", { ids: () => [] }),
        sandboxSettings: unstubbed<Services["sandboxSettings"]>("sandboxSettings", { get: async () => settings }),
    });
    const waiting: boolean[] = [];

    // The first conversation's land as its turn's close makes it, up to the version commit it still owes; answers that
    // commit, made once somebody has been refused on what it leaves uncommitted.
    const firstLands = async (): Promise<() => void> => {
        const owed = versionOwed(services, first.id, ["root"]);
        const landed = await landAgent(worktrees, first, "check", "outstanding", undefined, undefined, undefined, undefined, owed.wrote);
        expect(landed).toMatchObject({ landed: true, changed: true });
        waiting.push(versionSettling(services, ["root"]) !== undefined);
        return () => void commitAll(work, "the first land's version").then(owed.release);
    };

    // The second's, with something slipping in between its last look at the version commits owed and its judgement.
    const rounds: LandOutcome[] = [];
    const secondLands = (slippedIn: () => Promise<() => void>) =>
        landBehindLands(services, entry.id, ["root"], async () => {
            const repos = await syncBeforeLand(worktrees, { id: entry.id, repos: entry.placement.repos }, async () => {});
            entry = { ...entry, placement: { ...entry.placement, repos: [...repos] } };
            const later = rounds.length === 0 ? await slippedIn() : undefined;
            const outcome = await landAgent(worktrees, entry, "check");
            rounds.push(outcome);
            later?.();
            return { outcome };
        });
    return { work, firstLands, secondLands, rounds, waiting };
};

test("a land refused on what another just wrote is judged again behind its version commit, and merges with it", async () => {
    const { work, firstLands, secondLands, rounds, waiting } = await twoLands(lines({ 5: "the second conversation's line" }));
    const { outcome } = await secondLands(firstLands);
    // Owed from the write itself, not from the land's record: the second is judged before anything recorded the first.
    expect(waiting).toEqual([true]);
    expect(rounds.map(({ landed }) => landed)).toEqual([false, true]);
    expect(rounds[0]?.conflicts).toMatchObject([{ paths: [{ path: "app.ts", reason: "workspace" }] }]);
    expect(outcome.landed).toBe(true);
    expect(await read(work, "app.ts")).toBe(lines({ 3: "the first conversation's line", 5: "the second conversation's line" }));
});

test("one that truly clashes with the other is told so as a clash of commits, which is its conversation's to settle", async () => {
    const { firstLands, secondLands, rounds } = await twoLands(lines({ 3: "the second conversation's line" }));
    const { outcome } = await secondLands(firstLands);
    expect(rounds).toHaveLength(2);
    expect(outcome.conflicts).toMatchObject([{ paths: [{ path: "app.ts", reason: "diverged" }] }]);
});

const typedByTheOwner = (work: string, content: string) => async (): Promise<() => void> => {
    await write(work, { "app.ts": content });
    return () => {};
};

test("a land refused on the owner's own edit is told at once where they commit their own", async () => {
    const { work, secondLands, rounds } = await twoLands(lines({ 5: "the second conversation's line" }));
    const { outcome } = await secondLands(typedByTheOwner(work, lines({ 3: "typed by the owner" })));
    expect(rounds).toHaveLength(1);
    expect(outcome.conflicts).toMatchObject([{ paths: [{ path: "app.ts", reason: "workspace" }] }]);
    expect(await sh(work, "status", "--porcelain")).toBe("M app.ts");
});

test("a hands-off sandbox saves that edit itself, under the owner's own name, and lands on top of it", async () => {
    const { work, secondLands, rounds } = await twoLands(lines({ 5: "the second conversation's line" }), HANDS_OFF);
    const { outcome } = await secondLands(typedByTheOwner(work, lines({ 3: "typed by the owner" })));
    expect(rounds.map(({ landed }) => landed)).toEqual([false, true]);
    expect(outcome.conflicts).toBeUndefined();
    expect(await sh(work, "log", "-1", "--format=%B")).toBe("Edit app.ts\n\nEdits-By: owner");
    expect(await read(work, "app.ts")).toBe(lines({ 3: "typed by the owner", 5: "the second conversation's line" }));
});

test("where both changed the same line it is the conversation's clash to settle, never the owner's edit to clear", async () => {
    const { work, secondLands } = await twoLands(lines({ 3: "the second conversation's line" }), HANDS_OFF);
    const { outcome } = await secondLands(typedByTheOwner(work, lines({ 3: "typed by the owner" })));
    expect(outcome.conflicts).toMatchObject([{ paths: [{ path: "app.ts", reason: "diverged" }] }]);
    expect(await read(work, "app.ts")).toBe(lines({ 3: "typed by the owner" }));
});
