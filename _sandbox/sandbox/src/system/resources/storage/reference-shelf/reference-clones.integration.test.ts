import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { unstubbed } from "@intentic/testing";
import type { Logger } from "pino";
import { createDiskStorage } from "../disk-storage.js";
import { compactReferenceClones } from "./reference-clones.js";
import type { StorageRoots } from "../storage-catalog.js";
import { scanStorage } from "../storage-scan.js";
import { plant, removeStorageTrees, storageTree } from "../storage.testing.js";

// The reference shelf's clones turned blobless, over real git repositories in a temp tree: a remote holding a history
// of large files, full clones of it on the shelf, and the clones that must stay whole beside them. The remote is a
// file:// one that serves filtered fetches, as GitHub does, so a dropped file content can be fetched back.

const DAY = 24 * 60 * 60 * 1000;
// Two days on: every clone here was made just now, and the plan keeps a clone changed in the last day.
const LATER = () => Date.now() + 2 * DAY;

const silent = { info: () => undefined, warn: () => undefined };

afterEach(removeStorageTrees);

const git = (dir: string, ...args: string[]): string =>
    execFileSync("git", ["-C", dir, "-c", "user.email=t@t", "-c", "user.name=t", "-c", "init.defaultBranch=main", ...args], { encoding: "utf8" }).trim();

// Random, so git cannot compress it away: what each file of the remote's history holds.
const CONTENT = new Map(["old-a.bin", "old-b.bin", "kept.bin"].map((name) => [name, randomBytes(150_000).toString("hex")]));

// A remote whose history holds three 300 KB files, two of them deleted since: what a blobless clone does not keep.
const remoteWithHistory = async (outside: string): Promise<string> => {
    const source = join(outside, "source");
    git(outside, "init", "-q", source);
    for (const [name, content] of CONTENT) {
        await writeFile(join(source, name), content);
        git(source, "add", name);
        git(source, "commit", "-qm", name);
    }
    git(source, "rm", "-q", "old-a.bin", "old-b.bin");
    git(source, "commit", "-qm", "drop the old files");
    git(source, "tag", "v1", "HEAD~1");
    const bare = join(outside, "remote.git");
    git(outside, "clone", "-q", "--bare", source, bare);
    git(bare, "config", "uploadpack.allowFilter", "true");
    git(bare, "config", "uploadpack.allowAnySHA1InWant", "true");
    return `file://${bare}`;
};

const shelf = async (): Promise<{ readonly roots: StorageRoots; readonly refs: string; readonly remote: string }> => {
    const { roots, outside } = await storageTree();
    const remote = await remoteWithHistory(outside);
    const refs = join(roots.workspace, "refs");
    git(roots.workspace, "clone", "-q", remote, join(refs, "full"));
    return { roots, refs, remote };
};

const promisorPacks = async (clone: string): Promise<string[]> =>
    (await readdir(join(clone, ".git", "objects", "pack"))).filter((name) => name.endsWith(".promisor"));

test("a full clone is made blobless in place: its history fetches back, its files and status stay", async () => {
    const { roots, refs } = await shelf();
    const clone = join(refs, "full");

    const result = await compactReferenceClones({ roots: async () => roots, logger: silent, now: LATER, programs: async () => [] });

    expect(result).toMatchObject({ category: "references", removed: 1, kept: 0, failed: 0 });
    // The two deleted files, about 160 KB each once git compressed them.
    expect(result.freedBytes).toBeGreaterThan(250_000);
    expect(await promisorPacks(clone)).toHaveLength(1);
    expect(git(clone, "config", "extensions.partialclone")).toBe("origin");
    expect(git(clone, "status", "--porcelain")).toBe("");
    expect(await readdir(join(clone, ".git"))).not.toContain("intentic-compact");
    // A file only the history held comes back from the remote the moment it is read.
    expect(git(clone, "cat-file", "-p", "v1~1:old-b.bin")).toBe(CONTENT.get("old-b.bin") ?? "");

    // Compact already: the next pass leaves it be.
    expect(await compactReferenceClones({ roots: async () => roots, logger: silent, now: LATER, programs: async () => [] })).toMatchObject({
        removed: 0,
        kept: 1,
        failed: 0,
    });
});

test("a clone with work its remote lacks, a shallow one and a folder that is no clone all stay whole", async () => {
    const { roots, refs, remote } = await shelf();
    const unpushed = join(refs, "unpushed");
    git(roots.workspace, "clone", "-q", remote, unpushed);
    await writeFile(join(unpushed, "notes.md"), "mine");
    git(unpushed, "add", "notes.md");
    git(unpushed, "commit", "-qm", "never pushed");
    const stashed = join(refs, "stashed");
    git(roots.workspace, "clone", "-q", remote, stashed);
    await writeFile(join(stashed, "kept.bin"), "edited");
    git(stashed, "stash", "-q");
    git(roots.workspace, "clone", "-q", "--depth=1", remote, join(refs, "shallow"));
    await plant(join(refs, "tarball", "README.md"), 100, Date.now());
    const before = git(unpushed, "count-objects", "-v");

    const result = await compactReferenceClones({ roots: async () => roots, logger: silent, now: LATER, programs: async () => [] });

    expect(result).toMatchObject({ removed: 1, kept: 4, failed: 0 });
    expect(git(unpushed, "count-objects", "-v")).toBe(before);
    for (const name of ["unpushed", "stashed", "shallow"]) {
        expect(await promisorPacks(join(refs, name))).toEqual([]);
    }
});

test("a clone made in the last day, or one a running program names, is not touched", async () => {
    const { roots, refs } = await shelf();
    const clone = join(refs, "full");

    expect(await compactReferenceClones({ roots: async () => roots, logger: silent, programs: async () => [] })).toMatchObject({ removed: 0, kept: 1 });
    const reading = [{ argv: ["git", "-C", clone, "log", "-p"], cwd: roots.workspace }];
    expect(await compactReferenceClones({ roots: async () => roots, logger: silent, now: LATER, programs: async () => reading })).toMatchObject({
        removed: 0,
        kept: 1,
    });
    expect(await promisorPacks(clone)).toEqual([]);
});

test("the scan lists each clone and offers at most its git data, none once it is compact", async () => {
    const { roots } = await shelf();
    const scan = () =>
        scanStorage({ roots, shown: roots, now: LATER, budgetMs: 60_000, signal: new AbortController().signal, programs: async () => [] });

    const full = (await scan()).categories.find((category) => category.id === "references");
    expect(full?.items.map((item) => item.path)).toEqual([join(roots.workspace, "refs", "full")]);
    expect(full?.cleanableBytes).toBeGreaterThan(0);
    expect(full?.cleanableBytes).toBeLessThan(full?.bytes ?? 0);

    await compactReferenceClones({ roots: async () => roots, logger: silent, now: LATER, programs: async () => [] });
    expect((await scan()).categories.find((category) => category.id === "references")?.cleanableBytes).toBe(0);
});

test("the Storage card's clean of the shelf compacts through the same pass", async () => {
    const { roots, refs } = await shelf();
    const storage = createDiskStorage({
        workspaceRoot: roots.workspace,
        historyRoot: roots.history,
        logger: unstubbed<Logger>("logger", { info: () => undefined, warn: () => undefined }),
        programs: async () => [],
        prune: async () => false,
        now: LATER,
    });
    expect(await storage.clean("references")).toMatchObject({ category: "references", removed: 1, failed: 0 });
    expect(await promisorPacks(join(refs, "full"))).toHaveLength(1);
});
