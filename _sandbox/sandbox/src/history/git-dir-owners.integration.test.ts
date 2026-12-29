import { existsSync } from "node:fs";
import { cp, mkdir, readdir, readFile, rename, rm, symlink } from "node:fs/promises";
import { join } from "node:path";
import { newRepo, sh, silentLogger, tempDir } from "../git/git.testing.js";
import { awaitFolder, stopAwaitingFolder } from "../workspace/layout/awaited-folders.js";
import { freeGitDirFor } from "../workspace/layout/git-dir-owners.js";
import { repoGitDir } from "../workspace/layout/git-layout.js";
import { workspacePaths } from "../workspace/workspace.js";
import { createWorkspaceHistory } from "./history.js";

// A git dir on /history belongs to every checkout whose `.git` leads to it, not to the folder whose name it carries.
// Each case below is a second checkout of one git dir (a copied folder, a renamed one, `git worktree add`, a delete
// undone from the file view's trash) that the reaper used to orphan by going by that name alone.

const ORIGIN = "https://example.com/acme/app.git";

const setup = async (cloud = false) => {
    const base = await tempDir();
    const work = join(base, "work");
    const historyRoot = join(base, "history");
    if (cloud) {
        // A machine of ours keeps both roots on its volume and links them into place (docker-entrypoint.sh).
        for (const root of ["work", "history"]) {
            await mkdir(join(base, "data", root), { recursive: true });
            await symlink(join(base, "data", root), join(base, root));
        }
    }
    await mkdir(join(historyRoot, "gits"), { recursive: true });
    const history = createWorkspaceHistory({ workspace: workspacePaths(work), historyRoot, logger: silentLogger });
    return {
        base,
        work,
        historyRoot,
        makeRepo: async (name: string): Promise<string> => {
            const dir = await newRepo(join(work, name), undefined, repoGitDir(historyRoot, name));
            await sh(dir, "remote", "add", "origin", ORIGIN);
            return dir;
        },
        // What a user's own git says in that checkout: the remote, or git's refusal.
        origin: (dir: string): Promise<string> => sh(dir, "remote", "get-url", "origin").catch(() => "refused"),
        pointer: async (dir: string): Promise<string> => (await readFile(join(dir, ".git"), "utf8")).trim(),
        parked: (name: string): boolean => existsSync(repoGitDir(historyRoot, name)),
        trash: (): Promise<string[]> => readdir(join(historyRoot, "trash")).catch(() => []),
        sweep: () => history.snapshot("interval"),
    };
};

test("a copied checkout gets a git dir of its own, the original's worktrees left with the original, and outlives it", async () => {
    const { base, work, historyRoot, makeRepo, origin, pointer, parked, sweep } = await setup();
    const first = await makeRepo("app");
    // A conversation's checkout of the repo, outside /work as the daemon keeps them.
    const conversation = join(base, "conversation-app");
    await sh(first, "worktree", "add", "-q", "-b", "agent/x", conversation);
    const second = join(work, "app-2");
    await cp(first, second, { recursive: true });

    await sweep();
    expect(await pointer(second)).toBe(`gitdir: ${repoGitDir(historyRoot, "app-2")}`);
    expect(await pointer(first)).toBe(`gitdir: ${repoGitDir(historyRoot, "app")}`);
    expect(existsSync(join(repoGitDir(historyRoot, "app-2"), "worktrees"))).toBe(false);
    expect(await sh(conversation, "rev-parse", "--abbrev-ref", "HEAD")).toBe("agent/x");

    await sh(first, "worktree", "remove", "--force", conversation);
    await rm(first, { recursive: true, force: true });
    await sweep();
    expect(parked("app")).toBe(false);
    expect(await origin(second)).toBe(ORIGIN);
});

test("a copy whose original goes in the same cycle takes over the git dir under its own name", async () => {
    const { work, historyRoot, makeRepo, origin, pointer, parked, sweep } = await setup();
    const first = await makeRepo("app");
    const second = join(work, "app-2");
    await cp(first, second, { recursive: true });
    await rm(first, { recursive: true, force: true });

    await sweep();
    expect(await pointer(second)).toBe(`gitdir: ${repoGitDir(historyRoot, "app-2")}`);
    expect(parked("app")).toBe(false);
    expect(await origin(second)).toBe(ORIGIN);
});

test("a renamed checkout takes its git dir and its linked worktrees along", async () => {
    const { base, work, historyRoot, makeRepo, origin, pointer, parked, trash, sweep } = await setup();
    const dir = await makeRepo("app");
    const conversation = join(base, "conversation-app");
    await sh(dir, "worktree", "add", "-q", "-b", "agent/x", conversation);
    const renamed = join(work, "client-app");
    await rename(dir, renamed);

    await sweep();
    expect(await pointer(renamed)).toBe(`gitdir: ${repoGitDir(historyRoot, "client-app")}`);
    expect(parked("app")).toBe(false);
    expect(await origin(renamed)).toBe(ORIGIN);
    expect(await sh(conversation, "rev-parse", "--absolute-git-dir")).toBe(join(repoGitDir(historyRoot, "client-app"), "worktrees", "conversation-app"));
    expect(await trash()).toEqual([]);
});

test("a linked worktree keeps its repository when the main checkout is deleted", async () => {
    const { work, makeRepo, origin, parked, sweep } = await setup();
    const dir = await makeRepo("app");
    const linked = join(work, "app-feature");
    await sh(dir, "worktree", "add", "-q", "-b", "feature", linked);
    await rm(dir, { recursive: true, force: true });

    await sweep();
    expect(parked("app")).toBe(true);
    expect(await origin(linked)).toBe(ORIGIN);
});

test("a deleted checkout brought back from the file view's trash finds its git dir again", async () => {
    const { base, makeRepo, origin, parked, sweep } = await setup();
    const dir = await makeRepo("app");
    const aside = join(base, "file-view-trash");
    await rename(dir, aside);
    await sweep();
    expect(parked("app")).toBe(false);

    await rename(aside, dir);
    await sweep();
    expect(await origin(dir)).toBe(ORIGIN);
});

test("a folder cloned again over an old name lets the old git dir go to the trash", async () => {
    const { work, historyRoot, parked, trash, sweep } = await setup();
    // The first clone's git dir, its folder since replaced by a terminal clone with an in-tree `.git`.
    await mkdir(join(repoGitDir(historyRoot, "app"), "refs"), { recursive: true });
    await newRepo(join(work, "app"));

    await sweep();
    expect(parked("app")).toBe(false);
    expect(await trash()).toEqual([expect.stringMatching(/^app-/)]);
});

test("a new repository's name is freed of a git dir nothing uses, and refused while a checkout still does", async () => {
    const { work, historyRoot, makeRepo, parked } = await setup();
    const deps = { workspaceRoot: work, historyRoot, logger: silentLogger };
    await mkdir(join(repoGitDir(historyRoot, "stale"), "refs"), { recursive: true });
    expect(await freeGitDirFor(deps, [], "stale")).toBeUndefined();
    expect(parked("stale")).toBe(false);

    const first = await makeRepo("app");
    await cp(first, join(work, "app-2"), { recursive: true });
    await rm(first, { recursive: true, force: true });
    expect(await freeGitDirFor(deps, ["app-2"], "app")).toBe("app-2");
    expect(parked("app")).toBe(true);
});

// Git writes the resolved path into the pointer, so on a cloud machine a repository leads to /data/history/gits/<name>
// while the daemon's own root reads /history. Read as another repository's, the git dir went to the trash at the first
// cycle and never came back: every cloud sandbox's starter site lost its git within a second of being made (2026-12-21).
test("a repository keeps its git dir where the history root is a link, and one an earlier release trashed comes back", async () => {
    const { historyRoot, makeRepo, origin, pointer, parked, trash, sweep } = await setup(true);
    const dir = await makeRepo("site");
    expect(await pointer(dir)).toContain(join("data", "history", "gits", "site"));
    await sweep();
    expect(parked("site")).toBe(true);
    expect(await trash()).toEqual([]);

    await mkdir(join(historyRoot, "trash"), { recursive: true });
    await rename(repoGitDir(historyRoot, "site"), join(historyRoot, "trash", "site-1797861198774"));
    expect(await origin(dir)).toBe("refused");
    await sweep();
    expect(await origin(dir)).toBe(ORIGIN);
});

// 2026-12-27: a runner's first download of four repositories was swept away before the checkout it was for, and made again.
test("a git dir fetched ahead of its folder waits for it, and is a repository like any other once it came", async () => {
    const { work, historyRoot, parked, sweep } = await setup();
    const gitDir = repoGitDir(historyRoot, "app");
    await mkdir(work, { recursive: true });
    await awaitFolder(gitDir);
    await sh(historyRoot, "init", "-q", "--bare", gitDir);

    await sweep();
    expect(parked("app")).toBe(true);
    // Its place is still a folder of the repository around it, which it must not be linked into yet.
    await mkdir(join(work, "app"));
    await sweep();
    expect(existsSync(join(work, "app", ".git"))).toBe(false);

    await stopAwaitingFolder(gitDir);
    await rm(join(work, "app"), { recursive: true });
    await sweep();
    expect(parked("app")).toBe(false);
});
