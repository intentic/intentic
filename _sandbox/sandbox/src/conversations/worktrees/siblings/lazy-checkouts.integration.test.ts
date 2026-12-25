import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathExists } from "@intentic/base/fs";
import { syncConversation } from "../../land/sync.js";
import { agentRepoChanges } from "../../land/agent-changes.js";
import { landAgent } from "../../land/land.js";
import { isolatedAgent } from "../../registry/agents-store.testing.js";
import { overlaysDir } from "../isolation.js";
import { mountPointsOf, mountTable } from "../mount-table.js";
import { claimedIsolation, commitAll, ensureFor, type LazyWorkspace, lazyWorkspace, NESTED, sh } from "./lazy-workspace.testing.js";
import { holdView } from "./live-views.js";
import { recordedSiblings, siblingsShown } from "./sibling-repos.js";

// A conversation checked out only where it works, over real git: which worktrees are made and when, what stands in for
// the rest, and that a repository taken in later is like any it opened with. The mounts themselves are proven in
// ../isolation.integration.test.ts, which needs the privilege to make them.

const tempDirs: string[] = [];
afterEach(async () => {
    for (const dir of tempDirs.splice(0)) {
        await rm(dir, { recursive: true, force: true });
    }
});

const setup = async (isolationOf?: Parameters<typeof lazyWorkspace>[1]): Promise<LazyWorkspace> => {
    const base = await mkdtemp(join(tmpdir(), "intentic-lazy-"));
    tempDirs.push(base);
    return lazyWorkspace(base, isolationOf);
};

const names = (repos: readonly { readonly repo: string }[]): string[] => repos.map(({ repo }) => repo);
const adds = (ops: readonly string[]): string[] => ops.filter((op) => op.startsWith("add "));
const siblingsIn = (space: LazyWorkspace, id: string) =>
    siblingsShown({ root: space.work, worktree: space.worktrees.conversationDir(id), overlays: overlaysDir(space.historyRoot, id) });

// Every shared checkout as it stands: its files, its commit, its branches. What no conversation may move.
const mainState = async ({ work }: LazyWorkspace): Promise<string[]> =>
    Promise.all(
        NESTED.map(async (repo) => {
            const dir = join(work, repo);
            return [await sh(dir, "rev-parse", "HEAD"), await sh(dir, "for-each-ref", "--format=%(refname)"), await sh(dir, "status", "--porcelain"), await readFile(join(dir, "file.txt"), "utf8")].join("|");
        }),
    );

test("a conversation that names one repository is checked out in it and the root alone, against all six before", async () => {
    const space = await setup();
    const eager = await ensureFor(space.worktrees, "eager", [], undefined);
    expect(names(eager.repos)).toEqual(["root", ...NESTED]);
    const before = adds(space.worktreeOps());
    expect(before).toEqual([...NESTED.map((repo) => `add ${repo}`), "add root"].toSorted());

    const lazy = await ensureFor(space.worktrees, "lazy", [], ["alpha"]);
    expect(names(lazy.repos)).toEqual(["root", "alpha"]);
    const after = adds(space.worktreeOps());
    expect(after).toEqual(["add alpha", "add root"]);
    // Two of six here; two of thirteen in a workspace of twelve nested repositories.
    expect(1 - after.length / before.length).toBeCloseTo(0.67, 2);

    // The next turns make nothing more, whether they name what is there or nothing at all.
    for (const targets of [["alpha"], []]) {
        expect(names((await ensureFor(space.worktrees, "lazy", lazy.repos, targets)).repos)).toEqual(["root", "alpha"]);
        expect(space.worktreeOps()).toEqual([]);
    }
});

test("the repositories left out are shown from the main checkout, tree and git dir read-only, with nothing of the conversation's in them", async () => {
    const space = await setup();
    const main = await mainState(space);
    const { cwd } = await ensureFor(space.worktrees, "reader", [], ["alpha"]);
    // Alpha gained the conversation's branch, which its checkout stands on; no other repository gained a thing.
    expect(await mainState(space)).toEqual(main.with(0, (main[0] ?? "").replace("refs/heads/main", "refs/heads/agent/reader\nrefs/heads/main")));
    const siblings = await siblingsIn(space, "reader");
    expect([...(siblings ?? [])]).toEqual(["beta", "delta", "epsilon", "gamma"].map((repo) => [repo, join(space.historyRoot, "gits", repo)]));

    const plan = await claimedIsolation(space.work, space.historyRoot).planFor(cwd, undefined);
    const table = mountTable(plan, { shelf: false, store: false, volatile: false });
    for (const [repo, gitDir = ""] of siblings ?? []) {
        expect(table).toContainEqual({ source: `/mnt/intentic-main/${repo}`, target: join(space.work, repo), type: "none", options: "bind,ro" });
        // Its `.git` pointer leads out of the tree, to what a commit there would write.
        expect(table).toContainEqual({ source: gitDir, target: gitDir, type: "none", options: "bind,ro" });
        expect(mountPointsOf(plan, { shelf: false, store: false })).toContain(join(cwd, repo));
        expect(await pathExists(join(cwd, repo))).toBe(false);
    }
    // A repository with its own checkout is not covered: it is the worktree's, writable.
    expect(table.map(({ target }) => target)).not.toContain(join(space.work, "alpha"));
});

test("a repository taken in on a later turn stands on the conversation's branch at main's head, and syncs, diffs, lands, retires and goes like any other", async () => {
    const space = await setup();
    const { work, worktrees } = space;
    const first = await ensureFor(worktrees, "later", [], ["alpha"]);
    // Main moves while beta is only read.
    await writeFile(join(work, "beta", "file.txt"), "beta v2\n");
    const head = await commitAll(join(work, "beta"), "beta v2");
    space.worktreeOps();

    const { repos, cwd } = await ensureFor(worktrees, "later", first.repos, ["beta"]);
    expect(space.worktreeOps()).toEqual(["add beta"]);
    expect(names(repos)).toEqual(["root", "alpha", "beta"]);
    expect(repos.find(({ repo }) => repo === "beta")?.base).toBe(head);
    const beta = join(cwd, "beta");
    expect(await sh(beta, "rev-parse", "--abbrev-ref", "HEAD")).toBe("agent/later");
    expect(await sh(beta, "rev-parse", "HEAD")).toBe(head);
    expect([...((await siblingsIn(space, "later")) ?? new Map()).keys()]).toEqual(["delta", "epsilon", "gamma"]);

    await writeFile(join(beta, "new.txt"), "from the conversation\n");
    const entry = isolatedAgent(repos, { id: "later" });
    const composed = repos.find(({ repo }) => repo === "beta");
    expect((await agentRepoChanges(worktrees, entry, composed ?? { repo: "beta", base: "" }, "cumulative")).map(({ path }) => path)).toEqual(["new.txt"]);

    // Main moves again; the branch follows it with the conversation's work on top.
    await writeFile(join(work, "beta", "other.txt"), "someone else\n");
    const moved = await commitAll(join(work, "beta"), "beta v3");
    const synced = await syncConversation(worktrees, "later", repos, "later");
    expect(synced.find(({ repo }) => repo === "beta")?.onto).toBe(moved);
    expect(names(synced)).not.toContain("gamma");

    const rebased = isolatedAgent(repos.map(({ repo, base }) => ({ repo, base: repo === "beta" ? moved : base })), { id: "later" });
    const landed = await landAgent(worktrees, rebased, "check");
    expect(landed).toMatchObject({ landed: true });
    expect(await readFile(join(work, "beta", "new.txt"), "utf8")).toBe("from the conversation\n");

    space.worktreeOps();
    await worktrees.retire("later", repos, "later");
    expect(space.worktreeOps().toSorted()).toEqual(["remove alpha", "remove beta", "remove root"]);
    expect(await pathExists(cwd)).toBe(false);
    expect(await recordedSiblings(overlaysDir(space.historyRoot, "later"))).toEqual([]);

    // Brought back with what it carried, the rest still read from main.
    const back = await ensureFor(worktrees, "later", repos, []);
    expect(names(back.repos)).toEqual(["root", "alpha", "beta"]);
    expect(await readFile(join(back.cwd, "beta", "new.txt"), "utf8")).toBe("from the conversation\n");
    expect(adds(space.worktreeOps())).toEqual(["add alpha", "add beta", "add root"]);

    await worktrees.remove("later", back.repos);
    for (const repo of NESTED) {
        expect(await sh(join(work, repo), "for-each-ref", "--format=%(refname)", "refs/heads")).toBe("refs/heads/main");
    }
});

test("a turn with no namespace to keep them read-only in, or a narrowed one, is checked out as before", async () => {
    const space = await setup();
    const { worktrees } = space;
    const cwdOnly = await worktrees.ensure("codex", [], undefined, false, undefined, undefined, undefined, undefined, undefined, ["alpha"]);
    expect(names(cwdOnly.repos)).toEqual(["root", ...NESTED]);
    const card = await worktrees.ensure("card", [], undefined, true, ["beta"], undefined, undefined, undefined, undefined, ["alpha"]);
    expect(names(card.repos)).toEqual(["root", "beta"]);
    expect(await siblingsIn(space, "codex")).toBeUndefined();
    expect(await siblingsIn(space, "card")).toBeUndefined();

    // A conversation that moves to a runtime entering none is given every repository, and shows no sibling after.
    const lazy = await ensureFor(worktrees, "moves", [], ["alpha"]);
    const moved = await worktrees.ensure("moves", lazy.repos, undefined, false, undefined, undefined, undefined, undefined, undefined, ["alpha"]);
    expect(names(moved.repos).toSorted()).toEqual(["root", ...NESTED].toSorted());
    expect(await recordedSiblings(overlaysDir(space.historyRoot, "moves"))).toEqual([]);
});

test("where namespaces cannot be built nothing is left out, and no plan names a sibling", async () => {
    const space = await setup((work, historyRoot) => ({ ...claimedIsolation(work, historyRoot), available: async () => false }));
    expect(names((await ensureFor(space.worktrees, "plain", [], ["alpha"])).repos)).toEqual(["root", ...NESTED]);
    expect(await siblingsIn(space, "plain")).toBeUndefined();
});

test("work already in a repository's folder is never covered: it joins with the files, or with the checkout a lost record left", async () => {
    const space = await setup();
    const { worktrees } = space;
    const { repos, cwd } = await ensureFor(worktrees, "holes", [], ["alpha"]);
    await mkdir(join(cwd, "beta"), { recursive: true });
    await writeFile(join(cwd, "beta", "draft.txt"), "written before it was checked out\n");
    const joined = await ensureFor(worktrees, "holes", repos, []);
    expect(names(joined.repos)).toEqual(["root", "alpha", "beta"]);
    expect((await readdir(join(cwd, "beta"))).toSorted()).toEqual([".git", ".gitignore", "draft.txt", "file.txt"]);

    // The daemon died between making gamma's checkout and writing it down.
    const lost = await ensureFor(worktrees, "holes", joined.repos, ["gamma"]);
    await writeFile(join(cwd, "gamma", "work.txt"), "uncommitted\n");
    space.worktreeOps();
    const found = await ensureFor(worktrees, "holes", joined.repos, []);
    expect(found.repos).toEqual(lost.repos);
    expect(space.worktreeOps()).toEqual([]);
    expect(await readFile(join(cwd, "gamma", "work.txt"), "utf8")).toBe("uncommitted\n");
});

test("a child cut from commits of its parent's is checked out where they differ from main, and nowhere else", async () => {
    const space = await setup();
    const { worktrees } = space;
    const parent = await ensureFor(worktrees, "parent", [], ["alpha", "beta"]);
    await writeFile(join(parent.cwd, "beta", "file.txt"), "beta, the parent's\n");
    const beta = await commitAll(join(parent.cwd, "beta"), "parent's work");
    const base = parent.repos.map((entry) => (entry.repo === "beta" ? { repo: "beta", base: beta } : entry));
    const child = await ensureFor(worktrees, "child", [], [], base);
    expect(names(child.repos)).toEqual(["root", "beta"]);
    expect(await readFile(join(child.cwd, "beta", "file.txt"), "utf8")).toBe("beta, the parent's\n");
    // One it opens later is cut from the commit it is given.
    const later = await ensureFor(worktrees, "child", child.repos, ["alpha"], [{ repo: "alpha", base: parent.repos.find(({ repo }) => repo === "alpha")?.base ?? "" }]);
    expect(names(later.repos)).toEqual(["root", "beta", "alpha"]);
});

test("a running view is shown each repository as it joins, once it is there, and none that was not asked for", async () => {
    const space = await setup();
    const first = await ensureFor(space.worktrees, "live", [], ["alpha"]);
    const shown: string[][] = [];
    const release = holdView(first.cwd, async (repos) => {
        expect(await pathExists(join(first.cwd, repos[0] ?? "", ".git"))).toBe(true);
        shown.push([...repos]);
    });
    const second = await ensureFor(space.worktrees, "live", first.repos, ["beta"]);
    await ensureFor(space.worktrees, "live", second.repos, ["beta"]);
    release();
    await ensureFor(space.worktrees, "live", second.repos, ["gamma"]);
    expect(shown).toEqual([["beta"]]);
});
