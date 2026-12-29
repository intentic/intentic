import { childActor } from "../../../auth/principal.js";
import { conversationEntry, isolatedAgent } from "../../registry/agents-store.testing.js";
import type { IsolatedAgent, PersistedAgent } from "../../registry/agents-store.js";
import { type LandTarget, landTargetOf, recordedTargetOf, upstreamOf } from "../land-target.js";

// Pins where a conversation's finished work goes: the main tree under the rules for one of its own, and for a spawned
// child its parent's own checkout, as the parent's in-process subagents' edits go there, while the parent can take it.

const ROOT = [{ repo: "root", base: "b0" }];

// A parent working in a checkout of its own, here, carrying root.
const parent = (over: Partial<IsolatedAgent> = {}): IsolatedAgent => isolatedAgent(ROOT, { id: "p1", ...over });
const child = (over: Partial<IsolatedAgent> = {}): IsolatedAgent =>
    isolatedAgent(ROOT, { id: "c1", identity: { startedBy: childActor("p1") }, ...over });
const registry = (...entries: PersistedAgent[]) => ({ entry: (id: string) => entries.find((entry) => entry.id === id) });
const attachedAll = { attached: async () => true };

describe("where a conversation's work goes", () => {
    it("lands one of its own in the main tree, under the rules", async () => {
        expect(await landTargetOf({ agents: registry(), agentWorktrees: attachedAll }, isolatedAgent(ROOT))).toEqual({ kind: "main", ruled: true });
    });

    it("sends a spawned child's into its parent's checkout", async () => {
        expect(await landTargetOf({ agents: registry(parent()), agentWorktrees: attachedAll }, child())).toEqual({ kind: "parent", parent: "p1" });
    });

    it("sends a child of a parent working in the main tree there, with no rule to ask", async () => {
        const inMain = conversationEntry({ id: "p1" });
        expect(await landTargetOf({ agents: registry(inMain), agentWorktrees: attachedAll }, child())).toEqual({ kind: "main", ruled: false });
    });

    it("sends a child whose turns another sandbox sent here to no checkout here, its parent's beside it included", async () => {
        const sent = child({ placement: { kind: "worktree", branch: "agent/c1", repos: ROOT, dispatched: true } });
        expect(await landTargetOf({ agents: registry(parent()), agentWorktrees: attachedAll }, sent)).toEqual({ kind: "main", ruled: true });
        const beside = registry(conversationEntry({ id: "p1" }));
        expect(await landTargetOf({ agents: beside, agentWorktrees: attachedAll }, sent)).toEqual({ kind: "main", ruled: true });
    });

    it("leaves a child to land as any conversation does where its parent cannot take it", async () => {
        const own: LandTarget = { kind: "main", ruled: true };
        const deps = (...entries: PersistedAgent[]) => ({ agents: registry(...entries), agentWorktrees: attachedAll });
        expect(await landTargetOf(deps(), child())).toEqual(own);
        expect(await landTargetOf(deps(parent({ archivedAt: 5 })), child())).toEqual(own);
        expect(
            await landTargetOf(deps(parent({ placement: { kind: "worktree", branch: "agent/p1", runner: "rog", repos: ROOT } })), child()),
        ).toEqual(own);
        const nested = child({ placement: { kind: "worktree", branch: "agent/c1", repos: [...ROOT, { repo: "api", base: "b1" }] } });
        expect(await landTargetOf(deps(parent()), nested)).toEqual(own);
        // The registry alone still counts a checkout git no longer has attached; with nobody above to take it, it lands alone.
        const detached = { agents: registry(parent()), agentWorktrees: { attached: async () => false } };
        expect([recordedTargetOf(detached.agents, child()), await landTargetOf(detached, child())]).toEqual([{ kind: "parent", parent: "p1" }, own]);
    });
});

describe("a child whose parent's own checkout was put away", () => {
    // p1 rests under `top`, its checkout retired (agent/subagents/checkouts/); its child still has work to land.
    const middle = parent({ identity: { startedBy: childActor("top") } });
    const only = (...ids: string[]) => ({ attached: async (id: string) => ids.includes(id) });
    const targetWith = (agentWorktrees: { readonly attached: (id: string) => Promise<boolean> }, ...entries: PersistedAgent[]) =>
        landTargetOf({ agents: registry(middle, ...entries), agentWorktrees }, child());

    it("lands in the nearest agent above that still has one, never by itself in the owner's tree", async () => {
        const top = parent({ id: "top", identity: { startedBy: childActor("root") } });
        const root = parent({ id: "root" });
        expect(await targetWith(only("top", "root"), top, root)).toEqual({ kind: "parent", parent: "top" });
        expect(await targetWith(only("root"), top, root)).toEqual({ kind: "parent", parent: "root" });
        expect(await targetWith(only("p1", "top"), top)).toEqual({ kind: "parent", parent: "p1" });
    });

    it("lands in the main tree with no rule to ask where the agent above works there", async () => {
        expect(await targetWith(only(), conversationEntry({ id: "top" }))).toEqual({ kind: "main", ruled: false });
    });

    it("lands as any conversation does once nobody above can take it", async () => {
        const own: LandTarget = { kind: "main", ruled: true };
        expect(await targetWith(only(), parent({ id: "top" }))).toEqual(own);
        expect(await targetWith(only("top"), parent({ id: "top", archivedAt: 5 }))).toEqual(own);
        expect(await targetWith(only("top"), parent({ id: "top", placement: { kind: "worktree", branch: "agent/top", repos: [{ repo: "api", base: "b1" }] } }))).toEqual(own);
        // Records naming each other as parents end the walk.
        expect(await targetWith(only(), parent({ id: "top", identity: { startedBy: childActor("p1") } }))).toEqual(own);
    });
});

describe("what a child's branch follows", () => {
    const cut = child({ placement: { kind: "worktree", branch: "agent/c1", repos: ROOT, parent: "p1" } });

    it("follows the parent it was cut from while that parent takes its work, and stays put once it cannot", () => {
        expect(upstreamOf(cut, { kind: "parent", parent: "p1" })).toEqual({ kind: "parent", parent: "p1" });
        expect(upstreamOf(cut, { kind: "main", ruled: true })).toEqual({ kind: "none" });
    });

    it("follows the main line for a branch cut from it, whoever takes its work", () => {
        expect(upstreamOf(child(), { kind: "parent", parent: "p1" })).toEqual({ kind: "main" });
        expect(upstreamOf(isolatedAgent(ROOT), { kind: "main", ruled: true })).toEqual({ kind: "main" });
    });
});
