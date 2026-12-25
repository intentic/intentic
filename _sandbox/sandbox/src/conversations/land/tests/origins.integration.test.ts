import { rm } from "node:fs/promises";
import { join } from "node:path";
import { defaultGit, type GitRunner } from "@intentic/base/git";
import type { AgentsRegistry } from "../../registry/agents-registry.js";
import { type PersistedAgent, worktreeOf } from "../../registry/agents-store.js";
import { isolatedAgent } from "../../registry/agents-store.testing.js";
import { createExpiryTracker } from "../../registry/expiry.js";
import type { ConversationWorktree } from "../../worktrees/worktrees.js";
import { landAgent } from "../land.js";
import { createAgentOrigins } from "../origins.js";
import { commitAll, commitFiles, type Files, landWorkspace, lines, logger, sh, write } from "./land-workspace.testing.js";

// Attribution derives from landed shas, so tests run against a real land into a real main tree.

// Only ids(), entry() and markLandingAbsorbed() run; the mark mutates the row in place under the real guard.
const registryOf = (...entries: PersistedAgent[]): AgentsRegistry =>
    ({
        ids: () => entries.map((entry) => entry.id),
        entry: (id: string) => entries.find((entry) => entry.id === id),
        markLandingAbsorbed: async (id: string, repo: string, landedHead: string, landedTip: string, size: number) => {
            const row = worktreeOf(entries.find((entry) => entry.id === id))?.repos.find((composed) => composed.repo === repo);
            if (row !== undefined && row.landedHead === landedHead && row.landedTip === landedTip && row.absorbed === undefined) {
                (row as { absorbed?: number }).absorbed = size;
            }
        },
    }) as unknown as AgentsRegistry;

const setup = async (files: Files = { "app.ts": lines(), "other.ts": "untouched\n" }) => {
    const { work, worktrees } = await landWorkspace(files);
    const opened = new Map<string, Promise<ConversationWorktree>>();
    const open = (id: string): Promise<ConversationWorktree> => {
        const conversation = opened.get(id) ?? worktrees.ensure(id, []);
        opened.set(id, conversation);
        return conversation;
    };
    // One conversation's work landed on top of whatever it landed before; the record it leaves.
    const land = async (id: string, changed: Files, before?: PersistedAgent): Promise<PersistedAgent> => {
        const { cwd, repos } = await open(id);
        await write(cwd, changed);
        const landed = await landAgent(worktrees, isolatedAgent(worktreeOf(before)?.repos ?? repos, { id }));
        expect(landed.landed).toBe(true);
        return isolatedAgent(landed.repos, { id });
    };
    // The same `git` feeds both readers, so a counting runner sees every spawn.
    const reader = (entries: readonly PersistedAgent[], git: GitRunner = defaultGit) => {
        const expiry = createExpiryTracker(git);
        const origins = createAgentOrigins({ agents: registryOf(...entries), logger, expiry }, git);
        return { origins, expiry, claims: (head?: string) => origins.forRepo("root", work, head) };
    };
    return { work, cwdOf: async (id: string) => (await open(id)).cwd, land, reader };
};
// Records every git command a scan issues: what a scan does NOT read is the whole reason this file caches at all.
const countingGit = (calls: string[][]): GitRunner => (dir, args, env) => {
    calls.push([...args]);
    return defaultGit(dir, args, env);
};

// `--name-only` names a rename only at its destination: the delete was unattributed, so the panel's origin filter hid the
// row and 'Stage all' left the deletion for the user to find by hand.
test("a land's edited, added and deleted files and both names of a rename are credited to the agent that landed it", async () => {
    const { cwdOf, land, reader } = await setup({ "app.ts": lines(), "gone.ts": "bye\n", "old.ts": lines({ 1: "moved verbatim" }) });
    const cwd = await cwdOf("c1");
    expect(await reader([isolatedAgent([{ repo: "root", base: "0".repeat(40) }])]).claims()).toEqual({});
    await rm(join(cwd, "gone.ts"));
    await sh(cwd, "mv", "old.ts", "new.ts");
    const landed = await land("c1", { "app.ts": lines({ 1: "EDITED" }), "added.ts": "new file\n" });
    expect(await reader([landed]).claims()).toEqual(Object.fromEntries(["added.ts", "app.ts", "gone.ts", "new.ts", "old.ts"].map((path) => [path, ["c1"]])));
});

test("a path two agents landed lists both, newest land first, and committing one agent's file leaves the other's attributed", async () => {
    const { work, land, reader } = await setup();
    const first = await land("c1", { "app.ts": lines({ 1: "C1" }) });
    const second = await land("c2", { "app.ts": lines({ 12: "C2" }), "other.ts": "c2 was here\n" });
    const { claims } = reader([first, second]);
    expect(await claims()).toEqual({ "app.ts": ["c2", "c1"], "other.ts": ["c2"] });
    await sh(work, "commit", "-q", "-m", "reviewed", "other.ts");
    expect(await claims()).toEqual({ "app.ts": ["c2", "c1"] });
});

// Omitting `-M` does not turn rename detection off: git has defaulted diff.renames to true since 2.9.
test("committing a rename of a landed path retires both of its names", async () => {
    const { work, land, reader } = await setup();
    const landed = await land("c1", { "app.ts": lines({ 1: "C1" }) });
    await sh(work, "mv", "app.ts", "renamed.ts");
    await commitAll(work, "reviewed and renamed");
    expect(await reader([landed]).claims()).toEqual({});
});

test("identify names an archived agent, says when its work last landed, and leaves out an id with no entry", async () => {
    const { reader } = await setup();
    const row = { repo: "root", base: "0".repeat(40) };
    const archived = { ...isolatedAgent([{ ...row, landedAt: 5 }, { ...row, repo: "api", landedAt: 9 }]), archivedAt: 10 };
    const untitled = isolatedAgent([row], { id: "c2", social: { reactions: [] } });
    expect(reader([archived, untitled]).origins.identify(["c1", "c2", "gone"])).toEqual({ c1: { provider: "claude", title: "fix the thing", landedAt: 9 }, c2: { provider: "claude" } });
});

test.each([{ rebased: true }, { rebased: false }])("a later land claims its own delta alone, not what the user committed since the first (rebased: $rebased)", async ({ rebased }) => {
    const { work, cwdOf, land, reader } = await setup();
    const first = await land("c1", { "app.ts": lines({ 1: "C1" }) });
    const reviewed = await commitAll(work, "reviewed app.ts");
    if (rebased) {
        // The branch then CONTAINS the user's commit, which the frozen base would claim.
        await sh(await cwdOf("c1"), "rebase", "-q", reviewed);
    }
    const { claims } = reader([await land("c1", { "other.ts": "c1 was here\n" }, first)]);
    expect(await claims()).toEqual({ "other.ts": ["c1"] });
    await write(work, { "app.ts": lines({ 1: "C1", 12: "the user's own" }) });
    expect(await claims()).toEqual({ "other.ts": ["c1"] });
});

test("a path the user committed before the land stays credited: only commits after it retire the claim", async () => {
    const { work, cwdOf, land, reader } = await setup();
    await cwdOf("c1");
    await commitFiles(work, { "app.ts": lines({ 12: "user's last line" }) });
    expect(await reader([await land("c1", { "app.ts": lines({ 1: "C1" }) })]).claims()).toEqual({ "app.ts": ["c1"] });
});

test("a claim the user commits away stays away, and is never re-derived, not by the next scan and not by the next process", async () => {
    const { work, land, reader } = await setup();
    const landed = await land("c1", { "app.ts": lines({ 1: "C1" }) });
    const calls: string[][] = [];
    const { claims, origins, expiry } = reader([landed], countingGit(calls));
    expect(await claims()).toEqual({ "app.ts": ["c1"] });
    await commitAll(work, "reviewed");
    expect(await claims()).toEqual({});
    expect(worktreeOf(landed)?.repos[0]?.absorbed).toBe(1);
    // Its cached spans go with it, tracker included.
    expect([origins.metrics(), expiry.metrics()["entries"]]).toEqual([{ spans: 0, anchors: 0, unresolvable: 0, pathCharacters: 0 }, 0]);

    // The file going dirty again is the user's; a fresh instance (a restart) starts already knowing.
    await write(work, { "app.ts": lines({ 1: "C1", 12: "mine" }) });
    calls.length = 0;
    expect([await claims(), await reader([landed], countingGit(calls)).claims()]).toEqual([{}, {}]);
    expect(calls).toEqual([]);
});

test("a scan re-reads neither branch point nor spans as HEAD advances, keeps no more for it, and still sees a derived file written since", async () => {
    const { work, land, reader } = await setup({ "app.ts": lines(), ".gitattributes": "/derived.txt merge=derived\n", "derived.txt": "before\n" });
    const calls: string[][] = [];
    const { claims, origins, expiry } = reader([await land("c1", { "app.ts": lines({ 1: "C1" }) })], countingGit(calls));
    expect(await claims()).toEqual({ "app.ts": ["c1"] });
    const settled = origins.metrics();

    for (const round of ["1", "2"]) {
        await write(work, { "unrelated.ts": round });
        await sh(work, "add", "unrelated.ts");
        await sh(work, "commit", "-q", "-m", round);
        calls.length = 0;
        expect(await claims()).toEqual({ "app.ts": ["c1"] });
        expect(calls.filter(([command]) => command === "merge-base")).toEqual([]);
    }
    expect([origins.metrics(), expiry.metrics()["entries"]]).toEqual([settled, 1]);

    // The writers move neither HEAD nor the landings.
    await write(work, { "derived.txt": "after\n" });
    expect(await claims()).toEqual({ "app.ts": ["c1"], "derived.txt": ["c1"] });
});
