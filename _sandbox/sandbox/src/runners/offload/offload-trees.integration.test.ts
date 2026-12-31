import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { waitFor } from "@intentic/testing/bun";
import { createDiskLedger } from "../../system/resources/storage/disk-room/disk-ledger.js";
import type { DiskRoom } from "../../system/resources/storage/disk-room/disk-room.js";
import type { GrowthBook, GrowthKind } from "../../system/resources/storage/disk-room/job-growth.js";
import { percentile } from "../../system/resources/storage/disk-room/job-growth.js";
import { opt } from "../../opt.js";
import { createTreePool, measureTree, treeSlotPath } from "./offload-trees.js";

// A new offload tree is a whole new build, so a runner makes one only where its disk holds what the same work grew to
// before: above the floor a checkout keeps on its own disk, within the room its host leaves runners under a reserve.
// Short of that a line takes a tree its repo already has, and with none it goes back to its parent.

const GB = 1_000_000_000;
const never = new AbortController().signal;
const mute = (): void => undefined;

const rootWith = (made: Readonly<Record<number, number | undefined>> = {}): string => {
    const root = mkdtempSync(join(tmpdir(), "offload-trees-"));
    for (const [slot, bytes] of Object.entries(made)) {
        const git = join(treeSlotPath(root, "root", Number(slot)), ".git");
        mkdirSync(git, { recursive: true });
        if (bytes !== undefined) {
            writeFileSync(join(git, "intentic-offload-bytes"), String(bytes));
        }
    }
    return root;
};

// A disk of `totalGb` with `freeGb` free, judged as its own: its floor is 2% of the total between 5 and 20 GiB
// (checkout-space.ts). Each pool its own ledger; the daemon's is one for the whole process.
const disk = (freeGb: number, totalGb = 1000) => ({
    room: async (): Promise<DiskRoom> => ({ kind: "own", space: { freeBytes: freeGb * GB, totalBytes: totalGb * GB }, at: Date.now() }),
    ledger: createDiskLedger(),
});

// A runner whose host leaves runners `roomGb` above its reserve (storage/disk-room/disk-room.ts), as of now.
const reserve = (roomGb: number, reason?: string) => ({
    room: async (): Promise<DiskRoom> => ({
        kind: "reserve",
        roomBytes: roomGb * GB,
        reserveBytes: 95 * GB,
        drive: "C:\\",
        at: Date.now() + 60_000,
        ...opt("rejection", reason === undefined ? undefined : { slug: "runner-omen", since: 1, reason }),
    }),
    ledger: createDiskLedger(),
});

// The runner's book of what its jobs grew, in memory.
const book = (seeded: Partial<Record<GrowthKind, number[]>> = {}) => {
    const kept: { kind: GrowthKind; repo: string; bytes: number }[] = [];
    const growth: GrowthBook = {
        expected: async (kind) => percentile(seeded[kind] ?? []),
        record: async (kind, repo, bytes) => void kept.push({ kind, repo, bytes }),
    };
    return { kept, growth };
};

// A line asking for a tree, and what it was told while it waited.
const waiting = (pool: ReturnType<typeof createTreePool>, signal = never) => {
    const lines: string[] = [];
    return { lease: pool.acquire("root", signal, (text) => void lines.push(text)), told: (what: RegExp) => waitFor(() => expect(lines.join("\n")).toMatch(what)) };
};

describe("a runner's offload trees and its disk", () => {
    test("a new tree is made where the disk holds what the parent says the work grows to, and refused where it does not, so the line runs on its parent", async () => {
        const root = rootWith();
        expect((await createTreePool(root, 3, disk(200)).acquire("root", never, mute, 80 * GB)).tree).toBe(treeSlotPath(root, "root", 0));
        await expect(createTreePool(rootWith(), 3, disk(90)).acquire("root", never, mute, 80 * GB)).rejects.toThrow(
            /no room for another tree of root \(about 80 GB\): its disk has 90 GB free, keeping 20 GB free/u,
        );
    });

    test("a new tree is judged by the biggest one the repo already has here, and a line waits for that warm one instead, however full the disk", async () => {
        // The shinobi-society case: an 81 GB tree busy, 90 GB free, and a second line starting.
        const root = rootWith({ 0: 81 * GB });
        const pool = createTreePool(root, 3, disk(90));
        const first = await pool.acquire("root", never, mute);
        const second = waiting(pool);
        await second.told(/no room for another tree of root \(about 81 GB\).*waiting for one of the trees it already has here/u);
        first.release();
        expect((await second.lease).tree).toBe(first.tree);
        expect((await createTreePool(root, 3, disk(1)).acquire("root", never, mute, 81 * GB)).tree).toBe(first.tree);
    });

    test("the new trees already being made are counted, so two lines cannot spend the same free space", async () => {
        const pool = createTreePool(rootWith(), 3, disk(60, 100));
        // Floor 5 GiB: the first 30 GB tree leaves 30, the second would leave none.
        await pool.acquire("root", never, mute, 30 * GB);
        await expect(pool.acquire("other", never, mute, 30 * GB)).rejects.toThrow("no room for another tree of other");
    });

    test("one tree at a time is made of a repo no tree has measured yet, so two cannot grow blind at once", async () => {
        // A runner just emptied: plenty free, no tree here, no figure from the parent.
        const pool = createTreePool(rootWith(), 3, disk(200));
        const first = await pool.acquire("root", never, mute);
        // Before the first tree's checkout stands, a second line has no tree to wait for and runs on its parent.
        await expect(pool.acquire("root", never, mute)).rejects.toThrow(/no tree of root here has been measured yet/u);
        mkdirSync(join(first.tree, ".git"), { recursive: true });
        const second = waiting(pool);
        await second.told(/has been measured yet.*waiting for one of the trees it already has here/u);
        // A size from the parent makes one beside it, where the disk holds it.
        expect((await pool.acquire("root", never, mute, 30 * GB)).tree).toEndWith("root~2");
        await first.measured(81 * GB);
        first.release();
        expect((await second.lease).tree).toBe(first.tree);
    });

    test("trees are made as memory allows where the disk cannot be read", async () => {
        const root = rootWith({ 0: 81 * GB });
        const pool = createTreePool(root, 3, { room: async () => await Promise.reject(new Error("statfs failed")) });
        await pool.acquire("root", never, mute);
        expect((await pool.acquire("root", never, mute)).tree).toBe(treeSlotPath(root, "root", 1));
    });

    // The tree used to be offered to the stopped line alone, and stood free while the next line waited for it.
    test("a tree given back goes to the next line still waiting when the one before it was stopped", async () => {
        const pool = createTreePool(rootWith({ 0: GB }), 1);
        const held = await pool.acquire("root", never, mute);
        const stop = new AbortController();
        const stopped = waiting(pool, stop.signal);
        const next = waiting(pool);
        await Promise.all([stopped.told(/busy/u), next.told(/busy/u)]);
        stop.abort(new Error("cancelled"));
        await expect(stopped.lease).rejects.toThrow("cancelled");
        held.release();
        expect((await next.lease).tree).toBe(held.tree);
    });
});

describe("a runner's offload trees under its host's reserve", () => {
    test("a new tree is made only within the room its host leaves, less what the trees being made were promised", async () => {
        const pool = createTreePool(rootWith(), 3, reserve(60));
        await pool.acquire("root", never, mute, 30 * GB);
        // No floor of its own under a reserve: 30 of 60 left takes a 30 GB tree, and nothing more.
        await pool.acquire("other", never, mute, 30 * GB);
        await expect(pool.acquire("third", never, mute, GB)).rejects.toThrow(
            /no room for another tree of third \(about 1 GB\): C:\\ keeps 95 GB free for its owner and CI, and this runner may add 0 GB more/u,
        );
    });

    test("a tree of a repo never seen is sized by a cautious default, and one seen by what its trees really grew here", async () => {
        await expect(createTreePool(rootWith(), 3, { ...reserve(15), ...book() }).acquire("root", never, mute)).rejects.toThrow("about 21.5 GB");
        // Eight light trees and two of 81 GB: the high percentile keeps the heavy ones in view.
        const seen = { ...reserve(70), ...book({ tree: [5, 5, 5, 5, 5, 5, 5, 5, 81, 81].map((gb) => gb * GB) }) };
        await expect(createTreePool(rootWith(), 3, seen).acquire("root", never, mute)).rejects.toThrow("about 81 GB");
    });

    test("a warm run is judged by what warm runs of the repo grew, and nothing is leased while the host wants the disk back", async () => {
        const root = rootWith({ 0: 30 * GB });
        const { growth } = book({ "tree-run": [3 * GB] });
        expect((await createTreePool(root, 3, { ...reserve(4), growth }).acquire("root", never, mute)).tree).toBe(treeSlotPath(root, "root", 0));
        await expect(createTreePool(root, 3, { ...reserve(2), growth }).acquire("root", never, mute)).rejects.toThrow(/no room for another run in its tree of root \(about 3 GB\)/u);
        for (const at of [root, rootWith()]) {
            await expect(createTreePool(at, 3, reserve(500, "the drive is full")).acquire("root", never, mute, GB)).rejects.toThrow("wants its disk back: the drive is full");
        }
    });

    test("what a run grew its tree to, and by, is kept, and its promise is let go only once the tree is given back", async () => {
        const { kept, growth } = book();
        const room = { ...reserve(25), growth };
        const warm = await createTreePool(rootWith({ 1: 10 * GB }), 3, room).acquire("root", never, mute);
        await warm.measured(12 * GB);
        expect(kept).toEqual([
            { kind: "tree", repo: "root", bytes: 12 * GB },
            { kind: "tree-run", repo: "root", bytes: 2 * GB },
        ]);
        expect(room.ledger.promised(0)).toBeGreaterThan(0);
        warm.release();
        expect(room.ledger.standing()).toEqual([]);
    });
});

test("a tree is measured by du's total", async () => {
    const tree = treeSlotPath(rootWith({ 0: undefined }), "root", 0);
    writeFileSync(join(tree, "big.bin"), Buffer.alloc(3 * 1024 * 1024, 1));
    expect(await measureTree(tree)).toBeGreaterThanOrEqual(3 * 1024 * 1024);
});

// 2026-12-31: vitest failed on a runner for every nested repo, in a tree at `extensions%2Fdeployments`.
test("a nested repo's trees are where Node imports by path, each told from the other's and from a repo of a like name", async () => {
    const root = rootWith();
    const pool = createTreePool(root, 2);
    const repos = ["extensions/deployments", "extensions/deployments", "extensions-deployments"];
    for (const repo of repos) {
        const { tree } = await pool.acquire(repo, never, mute);
        mkdirSync(join(tree, ".git"), { recursive: true });
        writeFileSync(join(tree, "module.mjs"), "export default 'imported';");
        const script = "console.log((await import(process.argv[1])).default)";
        expect(execFileSync("node", ["--input-type=module", "-e", script, join(tree, "module.mjs")], { encoding: "utf8" })).toBe("imported\n");
    }
    expect((await pool.trees()).map(({ repo }) => repo).toSorted()).toEqual(repos.toSorted());
});

// What a runner's idle reclaim reads and drops (runners/reclaim/runner-reclaim.ts): a removal never takes a tree a line
// holds, nor lets a line lease one half removed.
describe("a runner's trees, listed and dropped", () => {
    test("a tree a line holds is listed as busy and never dropped, and goes once the line lets go", async () => {
        const root = rootWith({ 0: GB, 1: GB });
        mkdirSync(join(root, "elsewhere"));
        const pool = createTreePool(root, 3);
        const lease = await pool.acquire("root", never, mute);
        const trees = (await pool.trees()).toSorted((left, right) => left.tree.localeCompare(right.tree));
        expect(trees.map(({ repo, tree, busy }) => ({ repo, tree, busy }))).toEqual([
            { repo: "root", tree: lease.tree, busy: true },
            { repo: "root", tree: treeSlotPath(root, "root", 1), busy: false },
        ]);
        expect(await pool.drop(lease.tree)).toBe(false);
        lease.release();
        expect(await pool.drop(lease.tree)).toBe(true);
        // Nothing set aside is left behind.
        expect(readdirSync(root).toSorted()).toEqual(["elsewhere", "root~2"]);
    });

    test("a line asking while a tree is dropped makes it anew rather than taking it half removed", async () => {
        const root = rootWith({ 0: GB });
        const pool = createTreePool(root, 1);
        const dropping = pool.drop(treeSlotPath(root, "root", 0));
        const lease = await pool.acquire("root", never, mute);
        expect(await dropping).toBe(true);
        expect(lease.tree).toBe(treeSlotPath(root, "root", 0));
        expect(existsSync(join(lease.tree, ".git"))).toBe(false);
    });

    test("a tree under a nested repo's earlier name, and one a drop left half removed, go as the trees are listed", async () => {
        const root = rootWith({ 0: GB });
        for (const name of ["extensions%2Fdeployments", "extensions%2Fdeployments~2", ".dropped-root~2-1", "extensions+deployments"]) {
            mkdirSync(join(root, name, ".git"), { recursive: true });
        }
        expect((await createTreePool(root, 3).trees()).map(({ repo }) => repo).toSorted()).toEqual(["extensions/deployments", "root"]);
        expect(readdirSync(root).toSorted()).toEqual(["extensions+deployments", "root"]);
    });

    test("nothing outside the pool's folder, or of a name it never makes, is dropped", async () => {
        const root = rootWith({ 0: GB });
        const pool = createTreePool(root, 3);
        expect(await pool.drop(join(root, "..", "root"))).toBe(false);
        expect(await pool.drop(join(root, ".dropped-root-1"))).toBe(false);
        expect(existsSync(treeSlotPath(root, "root", 0))).toBe(true);
    });
});
