import { mkdirSync, renameSync } from "node:fs";
import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { SETTLES, waitFor } from "@intentic/testing/bun";
import { commit, newRepo, sh, tempDir } from "../git.testing.js";
import { createRefWatch } from "./ref-watch.js";

// Against real git and inotify: which files a write touches, and where a linked worktree keeps them. When a batch fires
// is ref-watch.test.ts's; here a write is waited for, never slept past.

const closers: (() => void)[] = [];
afterEach(() => {
    for (const close of closers.splice(0)) {
        close();
    }
});

type Batch = readonly [repos: string[], conversations?: readonly string[] | undefined];

// Watches `root` (and the repos discovered in it) and answers what a move is reported as, the batch asked for among it. Attaching is async and so is
// inotify, and a straggler of the last move may still come: so each move, a new write every time, is repeated until a batch says what is expected.
const watched = async (root: string, repos: string[] = []) => {
    const batches: Batch[] = [];
    const watch = createRefWatch(root, (listener) => {
        listener(repos);
        return () => undefined;
    });
    closers.push(watch.close);
    watch.subscribe((...batch) => batches.push(batch));
    return async (expected: Batch, move: () => Promise<unknown>): Promise<Batch[]> => {
        await waitFor(
            async () => {
                batches.length = 0;
                await move();
                await waitFor(() => expect(batches).toContainEqual(expected), { timeout: 2_000, interval: 25 });
            },
            { ...SETTLES, interval: 0 },
        );
        return batches;
    };
};

const ROOT: Batch = [["root"], undefined];

test("a commit, a remote added and a ref several slashes deep are each reported", async () => {
    const root = await newRepo(await tempDir());
    const reports = await watched(root);
    await reports(ROOT, () => commit(root));
    // A remote moves no ref until something is fetched, and yet it decides whether the work here is backed up.
    let added = 0;
    await reports(ROOT, () => sh(root, "remote", "add", `r${(added += 1)}`, "https://example.com/r.git"));
    expect(await reports(ROOT, () => sh(root, "update-ref", `refs/remotes/origin/agent/deep/n${(added += 1)}`, "HEAD"))).toContainEqual(ROOT);
});

test.each([
    [
        "removed and made again",
        async (refs: string) => {
            await rm(refs, { recursive: true });
            await mkdir(refs);
        },
    ],
    [
        "replaced in the same tick",
        async (refs: string) => {
            renameSync(refs, `${refs}-old-${Date.now()}`);
            // The old watch can mistake its own rename for a change to this same-named child.
            mkdirSync(join(refs, "refs"), { recursive: true });
        },
    ],
])("refs written after the watched directory was %s are reported", async (_how, replace) => {
    const root = await newRepo(await tempDir());
    await sh(root, "checkout", "-q", "--detach");
    const head = await sh(root, "rev-parse", "HEAD");
    let made = 0;
    const newRef = () => sh(root, "update-ref", `refs/heads/made-${(made += 1)}`, head);
    const reports = await watched(root);
    await reports(ROOT, newRef);
    await reports(ROOT, () => replace(join(root, ".git", "refs")));
    expect(await reports(ROOT, newRef)).toContainEqual(ROOT);
});

// Refs stay in the common dir, HEAD and in-progress markers are per-worktree; missing either half misses it silently.
test("a linked worktree's detached HEAD is reported as its repo, and an agent's commit in one names that conversation alone", async () => {
    const base = await tempDir();
    const main = await newRepo(join(base, "main"));
    await sh(main, "worktree", "add", "-q", "--detach", join(base, "linked"));
    const reports = await watched(base, ["linked"]);
    await reports([["linked"], undefined], () => commit(join(base, "linked")));

    const copy = join(await tempDir(), "copy");
    await sh(main, "worktree", "add", "-q", "-b", "agent/c1", copy);
    const agents = await watched(main);
    const c1: Batch = [["root"], ["c1"]];
    expect(await agents(c1, () => commit(copy))).toContainEqual(c1);
});
