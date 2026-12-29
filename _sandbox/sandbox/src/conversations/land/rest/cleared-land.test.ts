import type { LandConflict, LandResult } from "@intentic/sandbox-contract/schemas/agents";
import { handsOffRules } from "@intentic/sandbox-contract/schemas/sandbox-mode";
import { type Rule, SandboxSettingsSchema } from "@intentic/sandbox-contract/schemas/settings";
import { unstubbed } from "@intentic/testing";
import { pino } from "pino";
import type { Services } from "../../../composition.js";
import { fakeTurns } from "../../../seams/turn-starter.testing.js";
import { NO_QUEUE } from "../../actor/conversation-queue.js";
import { type ConversationState, idleConversation } from "../../actor/conversation-state.js";
import { memoryFleet } from "../../registry/agents-registry.testing.js";
import type { IsolatedAgent } from "../../registry/agents-store.js";
import { isolatedAgent } from "../../registry/agents-store.testing.js";
import type { LandByHandDeps } from "../land-by-hand.js";
import type { LandStanding } from "../standing.js";
import { clearedLands, landOnceCleared } from "./cleared-land.js";

// Pins the land that runs again once what refused it is gone. On 2026-12-29 a hands-off sandbox's card left Attention by
// itself, its refusal cleared by another land's version commit, and then sat in Finished asking for Accept: the turn's
// one automatic land was spent. It runs again as the close would have run it, once for each refusal.

const ID = "c1";
const UNCOMMITTED: LandConflict[] = [{ repo: "root", paths: [{ path: "app.ts", reason: "workspace" }], clean: 0 }];
const CLASHED: LandConflict[] = [{ repo: "root", paths: [{ path: "app.ts", reason: "diverged" }], clean: 0 }];
const refused = (over: Partial<IsolatedAgent> = {}): IsolatedAgent =>
    isolatedAgent([{ repo: "root", base: "b0" }], {
        id: ID,
        landing: { conflicts: UNCOMMITTED },
        landMarks: { clashed: [{ repo: "root", onto: "m0" }] },
        ...over,
    });
const running: ConversationState = { ...idleConversation(), phase: { kind: "running", startedAt: 1, parked: [], stopping: undefined } };

const world = (first: IsolatedAgent = refused(), rules: readonly Rule[] = handsOffRules([])) => {
    const now: { entry: IsolatedAgent; standing: LandStanding; state: ConversationState } = {
        entry: first,
        standing: "conflict",
        state: idleConversation(),
    };
    const moved = new Set<(progressed: boolean) => void>();
    const { conversations: actors } = memoryFleet();
    const { turns, started } = fakeTurns();
    const deps = unstubbed<LandByHandDeps>("services", {
        logger: pino({ level: "silent" }),
        agents: unstubbed<Services["agents"]>("agents", {
            ids: () => [ID],
            entry: () => now.entry,
            standingOf: () => now.standing,
            onMoved: (listener) => {
                moved.add(listener);
                return () => moved.delete(listener);
            },
        }),
        conversations: unstubbed<Services["conversations"]>("conversations", {
            holdings: actors.holdings,
            state: () => now.state,
            queued: () => NO_QUEUE,
        }),
        agentWorktrees: unstubbed<Services["agentWorktrees"]>("agentWorktrees", { worktreeDir: () => "/nowhere" }),
        sandboxSettings: unstubbed<Services["sandboxSettings"]>("sandboxSettings", {
            get: async () => SandboxSettingsSchema.parse({ mode: "hands-off", rules }),
        }),
        ruleFirings: unstubbed<Services["ruleFirings"]>("ruleFirings", { stamp: async () => {} }),
        turns: unstubbed<Services["turns"]>("turns", turns),
    });
    // What the next land comes to, and what a refusal then leaves on the record, as recordLanded writes it.
    const lands: string[] = [];
    let next: { readonly conflicts?: LandConflict[]; readonly onto?: string } = {};
    const land = async (_services: unknown, entry: IsolatedAgent): Promise<LandResult> => {
        lands.push(entry.id);
        const { conflicts, onto = "m1" } = next;
        now.standing = conflicts === undefined ? "landed" : "conflict";
        now.entry = refused(
            conflicts === undefined
                ? { landing: {}, landMarks: {} }
                : { landing: { conflicts: [...conflicts] }, landMarks: { clashed: [{ repo: "root", onto }] } },
        );
        return { landed: conflicts === undefined, changed: true, ...(conflicts === undefined ? {} : { conflicts }) };
    };
    const { sweep } = clearedLands(deps, land);
    return {
        now,
        deps,
        moved,
        lands,
        started,
        sweep,
        comesTo: (outcome: typeof next) => {
            next = outcome;
        },
        clears: async () => {
            now.standing = "ready";
            await sweep();
        },
    };
};

test("lands by itself once the edits that refused it are gone, and not before", async () => {
    const { sweep, clears, lands } = world();
    await sweep();
    expect(lands).toEqual([]);
    await clears();
    expect(lands).toEqual([ID]);
    await sweep();
    expect(lands).toEqual([ID]);
});

test("a clash it then meets is handed back to its conversation, as the close's own is", async () => {
    const { clears, comesTo, started, lands } = world();
    comesTo({ conflicts: CLASHED });
    await clears();
    expect(lands).toEqual([ID]);
    expect(started.map(({ conversationId }) => conversationId)).toEqual([ID]);
});

test("one refused again on the same edits over the same commit is left for a press, and one the tree moved under goes again", async () => {
    const moving = world();
    moving.comesTo({ conflicts: UNCOMMITTED, onto: "m1" });
    await moving.clears();
    await moving.clears();
    expect(moving.lands).toHaveLength(2);
    // The second came back exactly as the first left it.
    await moving.clears();
    expect(moving.lands).toHaveLength(2);
});

test.each<[string, Partial<IsolatedAgent>, Rule[]]>([
    ["it is kept separate", { postures: { autoLand: false } }, handsOffRules([])],
    ["the sandbox lands nothing by itself", {}, []],
    ["it is archived", { archivedAt: 1 }, handsOffRules([])],
    ["nothing refused it", { landing: {} }, handsOffRules([])],
])("lands nothing where %s", async (_why, over, rules) => {
    const { clears, lands } = world(refused(over), rules);
    await clears();
    expect(lands).toEqual([]);
});

test("waits for a turn under way, whose own close lands it, and lands it if that turn left it standing", async () => {
    const { now, sweep, clears, lands } = world();
    now.state = running;
    await clears();
    expect(lands).toEqual([]);
    now.state = idleConversation();
    await sweep();
    expect(lands).toEqual([ID]);
});

test("follows the board's own moves, never a running turn's frames, until stopped", async () => {
    const { deps, moved } = world(refused({ archivedAt: 1 }));
    const stop = landOnceCleared(deps);
    expect(moved.size).toBe(1);
    stop();
    expect(moved.size).toBe(0);
});
