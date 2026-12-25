import { existsSync } from "node:fs";
import { readdir, readFile, rm, utimes } from "node:fs/promises";
import { join } from "node:path";
import { newRepo, sh, write } from "../git/git.testing.js";
import { defaultRunner, type HistoryGitRunner } from "./history-git.js";
import { historyOf } from "./history.testing.js";
import { RETENTION_GRACE_MS } from "./restore-point-retention.js";

// Restore-point retention against real git: what is cut must leave the disk, and every point kept must still list,
// diff and restore. The clock is set, and commits are dated by it, so a month of snapshots takes no waiting.

const DAY = 24 * 60 * 60 * 1000;
const START = Date.parse("2026-01-01T12:00:00Z");

afterEach(() => {
    jest.restoreAllMocks();
    delete process.env["GIT_COMMITTER_DATE"];
});

// `onCollect` runs before each retention collection (not a snapshot's `gc --auto`), and may hold it or fail it.
const dated = async (onCollect: () => Promise<void> = async () => undefined) => {
    const signalled: boolean[] = [];
    const git: HistoryGitRunner = async (args, options) => {
        const collects = args.some((arg) => arg.startsWith("--prune="));
        if (options.signal !== undefined || collects) {
            signalled.push(collects && options.signal !== undefined);
        }
        if (collects) {
            await onCollect();
        }
        return defaultRunner(args, options);
    };
    const world = await historyOf(git);
    const clock = jest.spyOn(Date, "now");
    const at = (day: number): void => {
        clock.mockReturnValue(START + day * DAY);
        process.env["GIT_COMMITTER_DATE"] = `${String((START + day * DAY) / 1000)} +0000`;
    };
    at(0);
    const root = world.scope("root");
    return {
        ...world,
        root,
        signalled,
        at,
        // A turn that leaves `content` in a.txt, its checkpoint labelled the same.
        turn: async (day: number, content: string) => {
            at(day);
            await write(world.work, { "a.txt": `${content}\n` });
            return (await world.history.snapshot("turn", content)) ?? "";
        },
        labels: async () => (await world.history.list()).map(({ label }) => label),
        // Whether the store still holds the blob a turn left, packed or loose.
        holds: async (content: string): Promise<boolean> => {
            await write(world.base, { probe: `${content}\n` });
            const sha = await sh(world.base, "hash-object", "probe");
            return sh(world.base, "--git-dir", root, "cat-file", "-e", sha).then(
                () => true,
                () => false,
            );
        },
        // Every object of the store dated a real grace into the past, as ones written that long ago would be.
        ageObjects: async (): Promise<void> => {
            const past = new Date(performance.timeOrigin + performance.now() - 2 * RETENTION_GRACE_MS);
            for (const entry of await readdir(join(root, "objects"), { recursive: true, withFileTypes: true })) {
                if (entry.isFile()) {
                    await utimes(join(entry.parentPath, entry.name), past, past);
                }
            }
        },
    };
};

test("restore points before the cut leave the timeline at once and the disk a grace later; the newest one before it stays, hidden, for the points after it", async () => {
    const { work, history, root, at, turn, labels, holds, ageObjects } = await dated();
    const mark = join(root, "retention-gc-pending");
    await turn(0, "oldest");
    await turn(4, "at the cut");
    const third = await turn(9, "third");
    expect(await history.prune(START - DAY)).toBe(0);
    expect(existsSync(join(root, "shallow"))).toBe(false);

    const cut = START + 7 * DAY;
    expect(await history.prune(cut)).toBe(2);
    expect(await labels()).toEqual(["third"]);
    // Written a moment ago, what was cut is inside the grace: kept for now, and the mark says a collection ran.
    expect(await holds("oldest")).toBe(true);
    const first = await readFile(mark, "utf8");
    expect(first.trim()).toBe(`gc ${String(START + 9 * DAY)}`);
    at(9 + 1 / 48);
    expect(await history.prune(cut)).toBe(0);
    expect(await readFile(mark, "utf8")).toBe(first);

    await ageObjects();
    at(10);
    expect(await history.prune(cut)).toBe(0);
    expect(existsSync(mark)).toBe(false);
    expect([await holds("oldest"), await holds("at the cut"), await holds("third")]).toEqual([false, true, true]);

    // The point kept still restores, and later snapshots still chain onto the cut timeline.
    await write(work, { "a.txt": "changed\n" });
    expect(await history.restore(third)).toBe(true);
    expect(await readFile(join(work, "a.txt"), "utf8")).toBe("third\n");
    await turn(11, "fourth");
    expect(await labels()).toEqual(["fourth", undefined, undefined, "third"]);
});

test("a deleted repo whose every restore point is past the cut is removed whole", async () => {
    const { work, history, turn, labels, scope } = await dated();
    const repo = await newRepo(join(work, "gone"), { "notes.txt": "about somebody\n" });
    await turn(0, "with the repo");
    await rm(repo, { recursive: true, force: true });
    await turn(9, "without it");
    expect(await history.prune(START + 7 * DAY)).toBeGreaterThan(0);
    expect(existsSync(scope("gone"))).toBe(false);
    expect(await labels()).toEqual(["without it"]);
});

test("an entirely old store keeps its newest snapshot, and the workspace as it is", async () => {
    const { work, history, turn, labels } = await dated();
    await turn(0, "old");
    const newest = await turn(1, "newest");
    await write(work, { "a.txt": "current\n" });
    expect(await history.prune(START + 40 * DAY)).toBe(1);
    expect(await labels()).toEqual(["newest"]);
    expect(await readFile(join(work, "a.txt"), "utf8")).toBe("current\n");
    expect(await history.restore(newest)).toBe(true);
    expect(await readFile(join(work, "a.txt"), "utf8")).toBe("newest\n");
});

test("a collection that failed after the cut was written is tried again on the next pass", async () => {
    let fails = true;
    const { history, root, at, turn, holds, ageObjects } = await dated(async () => {
        if (fails) {
            fails = false;
            throw new Error("collection interrupted");
        }
    });
    await turn(0, "old");
    await turn(1, "base");
    await turn(40, "newest");
    // The cut stands though its collection did not run.
    expect(await history.prune(START + 10 * DAY)).toBe(2);
    expect((await readFile(join(root, "retention-gc-pending"), "utf8")).trim()).toBe("pending");
    for (const day of [41, 42]) {
        at(day);
        await ageObjects();
        expect(await history.prune(START + 10 * DAY)).toBe(0);
    }
    expect(await holds("old")).toBe(false);
});

test("the collection runs outside the history lock, and only it carries the budget's signal", async () => {
    const started = Promise.withResolvers<void>();
    const held = Promise.withResolvers<void>();
    const { work, history, turn, labels, signalled } = await dated(async () => {
        started.resolve();
        await held.promise;
    });
    await turn(0, "old");
    await turn(1, "base");
    await turn(40, "newest");
    const pruning = history.prune(START + 10 * DAY);
    await started.promise;
    // A snapshot (what every git action of the owner's takes first) is not held behind the gc.
    await write(work, { "a.txt": "during the gc\n" });
    expect(await history.snapshot("user", "during")).toEqual(expect.any(String));
    held.resolve();
    expect(await pruning).toBe(2);
    expect(await labels()).toEqual(["during", "newest"]);
    expect(signalled).toEqual([true]);
});
