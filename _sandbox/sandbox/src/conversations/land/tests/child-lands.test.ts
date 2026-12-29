import type { WorkspaceEvent } from "@intentic/sandbox-contract/schemas/automations";
import { unstubbed } from "@intentic/testing";
import { childActor } from "../../../auth/principal.js";
import { fakeTurns } from "../../../seams/turn-starter.testing.js";
import type { IsolatedAgent, PersistedAgent } from "../../registry/agents-store.js";
import { conversationEntry, isolatedAgent } from "../../registry/agents-store.testing.js";
import { type ChildNewsDeps, childLandingWords, clashesWithParent, reportChildConflict, reportChildLanded } from "../child-lands.js";
import type { LandStanding } from "../standing.js";

const registry = (...entries: PersistedAgent[]) => ({ entry: (id: string) => entries.find((entry) => entry.id === id) });

describe("a child's land or conflict is its parent's news while the parent supervises, and nobody else's", () => {
    const worldOf = (running: readonly string[], parent: Partial<PersistedAgent> = {}) => {
        const { turns, steers, started } = fakeTurns({ live: true });
        const deps: ChildNewsDeps = {
            agents: registry(
                conversationEntry({ id: "p1", ...parent }),
                conversationEntry({ id: "c1", identity: { startedBy: childActor("p1") }, social: { title: { text: "Land-check queue", source: "derived" }, reactions: [] } }),
                conversationEntry({ id: "by-hand", identity: { startedBy: "owner@example.com" } }),
            ),
            conversations: { running: (id) => running.includes(id) },
            turns,
            logger: unstubbed<ChildNewsDeps["logger"]>("logger", { info: () => {}, warn: () => {} }),
        };
        return { deps, said: () => [...steers, ...started] };
    };
    const landed = (agentId: string, over: Partial<WorkspaceEvent> = {}): WorkspaceEvent =>
        ({ event: "agent.landed", agentId, branch: `agent/${agentId}`, outcome: "landed", repos: [{ repo: "intentic", from: "abc", dir: "/w" }], ...over }) as WorkspaceEvent;

    test("both are said into its running turn", async () => {
        const { deps, said } = worldOf(["p1"]);
        await reportChildLanded(deps, landed("c1"));
        await reportChildConflict(deps, "c1", ["intentic/a.ts"]);
        expect(said()).toEqual([
            { voice: "sandbox", text: expect.stringMatching(/`c1` \("Land-check queue"\) landed .*`intentic`/u) },
            { voice: "sandbox", text: expect.stringMatching(/`c1` .*conflict on `intentic\/a\.ts`/u) },
        ]);
    });

    test.each([
        { why: "the parent rests", running: [], event: landed("c1") },
        { why: "a person started the conversation", running: ["p1"], event: landed("by-hand") },
        { why: "the land did not reach the tree", running: ["p1"], event: landed("c1", { outcome: "conflict" }) },
        { why: "the event is no land", running: ["p1"], event: landed("c1", { event: "turn.settled" }) },
        { why: "the parent is filed away", running: ["p1"], parent: { archivedAt: 1 }, event: landed("c1") },
    ])("says nothing where $why", async ({ running, parent, event }) => {
        const { deps, said } = worldOf(running, parent);
        await reportChildLanded(deps, event);
        expect(said()).toEqual([]);
    });
});

describe("where a child's work went, as its parent reads it beside the report", () => {
    const ROOT = [{ repo: "root", base: "cut" }];
    type Placement = Partial<Extract<IsolatedAgent["placement"], { kind: "worktree" }>>;
    const words = (parent: Partial<IsolatedAgent>, placement: Placement = {}, landing: IsolatedAgent["landing"] = { diff: { files: 2, insertions: 3, deletions: 1 } }, standing?: LandStanding) => {
        const child = isolatedAgent(ROOT, { id: "c1", identity: { startedBy: childActor("p1") }, placement: { kind: "worktree", branch: "agent/c1", repos: ROOT, ...placement }, landing });
        return childLandingWords({ ...registry(isolatedAgent(ROOT, { id: "p1", ...parent }), child), ...(standing === undefined ? {} : { standingOf: () => standing }) }, "c1");
    };
    const home = { identity: { home: true } } satisfies Partial<IsolatedAgent>;
    const onRunner = { placement: { kind: "worktree", branch: "agent/p1", repos: ROOT, runner: "omen" } } satisfies Partial<IsolatedAgent>;
    const landedRepos = [{ repo: "root", base: "cut", landedTip: "tip" }];

    test.each([
        { says: "in its checkout", told: words({}, { landedInto: "p1" }), names: ["(2 files) are in your checkout now"] },
        { says: "in an agent above, its own checkout having been put away", told: words({}, { landedInto: "top" }), names: ["checkout of an agent above you"] },
        { says: "waiting for a parent that judges its children first", told: words(home), names: ["wait on its branch for you", 'conversationId: "c1", kind: "review"', "agents merge c1"] },
        { says: "waiting again after a merge a later turn added to", told: words(home, { landedInto: "p1" }, undefined, "ready"), names: ["wait on its branch for you"] },
        { says: "in the main tree, waiting there, for a parent on a runner", told: words(onRunner), names: ['runner "omen"', "owner's Land"] },
        {
            says: "clashing with the main line, for a parent on a runner, and not the parent's to bring in",
            told: words(
                onRunner,
                {},
                {
                    diff: { files: 2, insertions: 3, deletions: 1 },
                    conflicts: [{ repo: "api", paths: [{ path: "src/a.ts", reason: "diverged" }], clean: 1 }],
                },
            ),
            names: ['runner "omen"', "clash with the main line on `api/src/a.ts`", "not yours to settle", "a turn of its own"],
        },
        { says: "landed in the main tree, for a parent on a runner", told: words(onRunner, { repos: landedRepos }), names: ['runner "omen"', "they have landed there"] },
        {
            says: "held off by a clash, with the doors that bring it in",
            told: words({}, {}, { conflicts: [{ repo: "root", paths: [{ path: "app.ts", reason: "diverged" }], clean: 1 }, { repo: "api", paths: [{ path: "src/a.ts", reason: "diverged" }], clean: 0 }] }),
            names: ["`app.ts`, `api/src/a.ts`", "agents merge c1", "agents settle c1", "the owner is not asked", "say in your reply what is missing"],
        },
    ])("$says", ({ told, names }) => {
        expect(names.filter((name) => told?.includes(name) !== true)).toEqual([]);
    });

    test("a clash is the parent's only while it stands, on a checkout this sandbox can write into", () => {
        const child = isolatedAgent(ROOT, { id: "c1", identity: { startedBy: childActor("p1") } });
        const clashes = (parent: PersistedAgent, standing: LandStanding) => clashesWithParent({ ...registry(parent, child), standingOf: () => standing }, "c1");
        const here = isolatedAgent(ROOT, { id: "p1" });
        expect([clashes(here, "conflict"), clashes(conversationEntry({ id: "p1" }), "conflict"), clashes(here, "landed")]).toEqual([true, true, false]);
        expect([clashes(isolatedAgent(ROOT, { id: "p1", ...onRunner }), "conflict"), clashes({ ...here, archivedAt: 1 }, "conflict")]).toEqual([false, false]);
    });

    test("nothing for a child whose work lands as any conversation's does, or that left none", () => {
        expect(words({ archivedAt: 1 }, { landedInto: "p1" })).toBeUndefined();
        expect(words({}, { landedInto: "p1" }, { diff: { files: 0, insertions: 0, deletions: 0 } })).toBeUndefined();
    });
});
