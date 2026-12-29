import { mkdir, rename } from "node:fs/promises";
import { join } from "node:path";
import { defaultGit, type GitRunner, observeGitCommands, politeGit } from "@intentic/base/git";
import type { FromNode } from "@intentic/sandbox-contract/netd-wire";
import { statusPaths } from "../changes/changes.js";
import { gitSlice } from "../git-slice.js";
import { commit, newRepo, sh, tempDir } from "../git.testing.js";
import { type CheckoutFeed, checkoutGeneration, MAX_WATCHED, netdCheckoutFeed, readOnFeed, STATUS_AGE_MS, stoodStillSince, useCheckoutFeed } from "./checkout-feed.js";
import { onLocalDisks } from "./whole-sight.js";

// The daemon's half of the change feed against a stand-in netd: which checkouts it names, how its questions batch,
// and that a status read is taken once per generation and never handed out to be changed under the next reader.

afterEach(() => {
    useCheckoutFeed(undefined);
    observeGitCommands(() => undefined);
});

// A directory that reads as a checkout (its own `.git` dir), without a repository behind it.
const checkoutIn = async (parent: string, name: string): Promise<string> => {
    const dir = join(parent, name);
    await mkdir(join(dir, ".git"), { recursive: true });
    return dir;
};

// netd's end of the socket: what it was told, the syncs it was asked, answered from `counts`.
const standIn = (counts: Map<string, number>) => {
    const told: FromNode[] = [];
    const asked: string[][] = [];
    const dirsTold = (kind: "watch" | "unwatch"): string[] =>
        told.flatMap((message) => (message.kind !== kind ? [] : [message.kind === "watch" ? message.checkout.dir : message.dir]));
    return {
        dirsTold,
        asked,
        link: {
            tell: (message: FromNode) => told.push(message),
            sync: async (dirs: readonly string[]) => {
                asked.push([...dirs]);
                return dirs.map((dir) => counts.get(dir) ?? null);
            },
        },
    };
};

// A read that answers how often it was taken.
const counting = () => {
    let reads = 0;
    return async (): Promise<number> => (reads += 1);
};

test("names each checkout once and asks one sync for all read together, and a folder that is no checkout not at all", async () => {
    const parent = await tempDir();
    const [a, b] = [await checkoutIn(parent, "a"), await checkoutIn(parent, "b")];
    const netd = standIn(new Map([[a, 4]]));
    const feed = netdCheckoutFeed(netd.link);
    expect(await Promise.all([feed.generation(a), feed.generation(b)])).toEqual([4, undefined]);
    netd.asked.length = 0;
    expect(await Promise.all([feed.generation(a), feed.generation(b), feed.generation(a), feed.generation(parent)])).toEqual([4, undefined, 4, undefined]);
    expect(netd.asked).toEqual([[a, b, a]]);
    expect(netd.dirsTold("watch").toSorted()).toEqual([a, b]);
});

test("the least recently read checkout is let go past the ceiling, and watched again never repeats a generation", async () => {
    const parent = await tempDir();
    const dirs = await Promise.all(Array.from({ length: MAX_WATCHED + 1 }, (_, index) => checkoutIn(parent, `c${String(index)}`)));
    const oldest = dirs[0]!;
    const netd = standIn(new Map(dirs.map((dir) => [dir, 2])));
    const feed = netdCheckoutFeed(netd.link);
    const before = await feed.generation(oldest);
    for (const dir of dirs.slice(1)) {
        await feed.generation(dir);
    }
    expect(netd.dirsTold("unwatch")).toEqual([oldest]);
    // netd's count for it starts over and lands on the same number.
    expect(await feed.generation(oldest)).toBeGreaterThan(before!);
});

// netd's watches hold an inode: a checkout swapped out at its path (an extension update, a repository cloned again) is
// not the one netd goes on counting, and netd counts a checkout watched again from zero.
test("a reading kept for a checkout is not served for the one that replaced it, though netd's count lands on the same number", async () => {
    const parent = await tempDir();
    const dir = await checkoutIn(parent, "repo");
    const netd = standIn(new Map([[dir, 5]]));
    useCheckoutFeed(netdCheckoutFeed(netd.link));
    const read = counting();
    const kept = () => readOnFeed("kind", dir, defaultGit, read);
    expect([await kept(), await kept()]).toEqual([1, 1]);
    await rename(dir, join(parent, "repo.gone"));
    await checkoutIn(parent, "repo");
    // The caller that finds the swap reads afresh, its watch let go; the next is a new watch's reading, then held.
    expect([await kept(), await kept(), await kept()]).toEqual([2, 3, 3]);
    expect(netd.dirsTold("unwatch")).toEqual([dir]);
    expect(netd.dirsTold("watch")).toEqual([dir, dir]);
});

// An extension update or revert swaps checkouts by renaming them, so the install's path holds another checkout whose
// HEAD netd never watched: the slice's HEAD reads must not answer with the one that left.
test("an installed checkout's HEAD is read off its files, its short form asked of git once a commit, and both afresh for the checkout swapped in", async () => {
    const parent = await tempDir();
    const live = await newRepo(join(parent, "ext"), { "a.txt": "one\n" });
    const staged = await newRepo(join(parent, "ext.staging"), { "a.txt": "two\n" });
    const [first, second] = [await sh(live, "rev-parse", "HEAD"), await sh(staged, "rev-parse", "HEAD")];
    useCheckoutFeed(netdCheckoutFeed(standIn(new Map([[live, 4]])).link));
    // SAFETY: the git slice reads nothing of the core it is handed; every verb is a plain subprocess function.
    const { git } = gitSlice.build({} as never);
    let runs = 0;
    observeGitCommands(({ dir }) => void (runs += dir === live ? 1 : 0));
    expect([await git.fullHead(live), await git.fullHead(live), runs]).toEqual([first, first, 0]);
    expect([await git.head(live), await git.head(live), runs]).toEqual([first.slice(0, 7), first.slice(0, 7), 1]);

    await rename(live, join(parent, "ext.previous"));
    await rename(staged, live);
    expect([await git.fullHead(live), await git.head(live)]).toEqual([second, second.slice(0, 7)]);
});

// A feed standing still at one generation per directory, until the test moves it.
const stillFeed = (generations: Map<string, number>): CheckoutFeed => ({ generation: async (dir) => generations.get(dir) });

test("reads once per generation, again when it moves, and hands every reader a copy of its own", async () => {
    const generations = new Map([["/repo", 1]]);
    useCheckoutFeed(stillFeed(generations));
    const read = counting();
    const kept = () => readOnFeed("kind", "/repo", defaultGit, async () => ({ reads: [await read()] }));
    (await kept()).reads.push(100);
    expect(await kept()).toEqual({ reads: [1] });
    generations.set("/repo", 2);
    expect(await kept()).toEqual({ reads: [2] });
});

test("a runner of the caller's own, a failed read and a checkout nothing counts are always read afresh", async () => {
    useCheckoutFeed(stillFeed(new Map([["/repo", 1]])));
    const own: GitRunner = async () => ({ stdout: "", stderr: "" });
    const read = counting();
    for (const [dir, git] of [["/repo", own], ["/elsewhere", defaultGit]] as const) {
        const first = await readOnFeed("kind", dir, git, read);
        expect(await readOnFeed("kind", dir, git, read)).toBe(first + 1);
    }
    await expect(readOnFeed("fails", "/repo", defaultGit, () => Promise.reject(new Error("no")))).rejects.toThrow("no");
    expect(await readOnFeed("fails", "/repo", defaultGit, async () => "read")).toBe("read");
});

test("one reading serves each asker at its own age", async () => {
    const dir = await tempDir();
    useCheckoutFeed({ generation: async () => 1 });
    const [read, start] = [counting(), Date.now()];
    const at = async (seconds: number, maxAgeMs: number): Promise<number> => {
        const clock = jest.spyOn(Date, "now").mockReturnValue(start + seconds * 1_000);
        const answer = await readOnFeed("test", dir, defaultGit, read, maxAgeMs);
        clock.mockRestore();
        return answer;
    };
    expect(await at(0, 50_000)).toBe(1);
    expect(await at(30, 20_000)).toBe(2);
    expect(await at(45, 20_000)).toBe(2);
    // Past the age its first reader gave it, within this one's.
    expect(await at(75, 50_000)).toBe(2);
});

test("nobody interactive waits for a polite run parked behind the bulk cap, and both share its answer once it has one", async () => {
    const dir = await tempDir();
    useCheckoutFeed({ generation: async () => 1 });
    const pending = Promise.withResolvers<string>();
    const parked = readOnFeed("test", dir, politeGit, () => pending.promise);
    await Promise.resolve();
    expect(await readOnFeed("test", dir, defaultGit, async () => "its own")).toBe("its own");
    pending.resolve("the polite one's");
    expect(await parked).toBe("the polite one's");
    expect(await readOnFeed("test", dir, politeGit, async () => "asked twice")).toBe("its own");
});

test("a longer age is given only to a checkout on this kernel's own disk that records no other repository's commit", async () => {
    const dir = await newRepo(await tempDir());
    // "/repo" is no checkout at all, so nothing is claimed about it.
    useCheckoutFeed(stillFeed(new Map([[dir, 1], ["/repo", 1]])));
    const start = Date.now();
    const readAt = async (kind: string, at: string, minutes: readonly number[]): Promise<number[]> => {
        const read = counting();
        const answers: number[] = [];
        for (const minute of minutes) {
            const clock = jest.spyOn(Date, "now").mockReturnValue(start + minute * 60_000);
            answers.push(await readOnFeed(kind, at, defaultGit, read, STATUS_AGE_MS));
            clock.mockRestore();
        }
        return answers;
    };
    expect(await readAt("whole", dir, [0, 1, 9, 10, 11])).toEqual([1, 1, 1, 2, 2]);
    expect(await readAt("whole", "/repo", [0, 0.9, 1])).toEqual([1, 1, 2]);

    // A commit made inside changes the outer status and writes no file the outer checkout holds.
    const inner = join(dir, "inner");
    await sh(dir, "clone", "-q", dir, inner);
    await commit(dir);
    expect(await readAt("nested", dir, [0, 0.9, 1, 1.5, 2])).toEqual([1, 1, 2, 2, 3]);
    const fresh: GitRunner = (...asked) => defaultGit(...asked);
    expect(await statusPaths(dir, fresh)).toEqual([]);
    await commit(inner);
    expect(await statusPaths(dir, fresh)).toEqual(["inner"]);
});

test("a checkout stood still since a moment only if its count was seen before it, has not moved, and misses no write", async () => {
    const [dir, linked] = [await newRepo(await tempDir()), await newRepo(await tempDir())];
    await sh(linked, "clone", "-q", dir, join(linked, "inner"));
    await commit(linked);
    const generations = new Map([[dir, 1], [linked, 1], ["/repo", 1]]);
    useCheckoutFeed(stillFeed(generations));
    const start = Date.now();
    const at = async <T>(second: number, ask: () => Promise<T>): Promise<T> => {
        const clock = jest.spyOn(Date, "now").mockReturnValue(start + second * 1_000);
        const answer = await ask();
        clock.mockRestore();
        return answer;
    };
    const stood = (second: number, since: number, checkout = dir): Promise<boolean> => at(second, () => stoodStillSince(checkout, start + since * 1_000));
    // The first look at it says nothing of what came before.
    expect(await stood(10, 5)).toBe(false);
    expect([await stood(20, 10), await stood(20, 11), await stood(500, 11)]).toEqual([false, true, true]);
    generations.set(dir, 2);
    expect([await stood(510, 505), await stood(520, 505), await stood(520, 511)]).toEqual([false, false, true]);
    // Anybody's look counts.
    generations.set(dir, 3);
    await at(530, () => checkoutGeneration(dir));
    expect(await stood(540, 535)).toBe(true);
    // Not counted for a while: what was written then is in no number.
    generations.delete(dir);
    expect(await stood(550, 545)).toBe(false);
    generations.set(dir, 3);
    expect([await stood(560, 545), await stood(570, 565)]).toEqual([false, true]);
    // One that records another repository's commit, and one that is no checkout.
    for (const blind of [linked, "/repo"]) {
        await stood(10, 5, blind);
        expect(await stood(20, 15, blind)).toBe(false);
    }
    useCheckoutFeed(stillFeed(generations));
    expect(await stood(580, 575)).toBe(false);
});

test("only a filesystem every write of which goes through this kernel is trusted, its nested mounts with it", () => {
    const mounts = (...entries: readonly (readonly [string, string])[]) =>
        entries.map(([mountPoint, fsType]) => ({ mountPoint, fsType, source: "", mountOptions: [], superOptions: [] }));
    const container = mounts(["/", "overlay"], ["/disk", "ext4"], ["/other", "ext4"]);
    const share = [...container, ...mounts(["/disk/app/media", "cifs"])];
    expect(onLocalDisks(container, "/disk/app", true)).toBe(true);
    // Docker Desktop's bind mount of the owner's own folder, a share mounted inside a checkout, one stacked over a disk.
    expect(onLocalDisks(mounts(["/", "overlay"], ["/disk", "fuse.grpcfuse"]), "/disk/app", true)).toBe(false);
    expect(onLocalDisks(share, "/disk/app", true)).toBe(false);
    expect(onLocalDisks(share, "/disk/app", false)).toBe(true);
    expect(onLocalDisks(share, "/disk/app-two", true)).toBe(true);
    expect(onLocalDisks(mounts(["/disk", "ext4"], ["/disk", "9p"]), "/disk/app", true)).toBe(false);
    // No mount table to read: nothing is claimed.
    expect(onLocalDisks([], "/disk", true)).toBe(false);
});
