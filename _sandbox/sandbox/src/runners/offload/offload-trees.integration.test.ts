import { existsSync, mkdirSync, mkdtempSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { waitFor } from "@intentic/testing/bun";
import { createDiskLedger } from "../../system/resources/storage/disk-room/disk-ledger.js";
import type { DiskRoom } from "../../system/resources/storage/disk-room/disk-room.js";
import type { GrowthBook, GrowthKind } from "../../system/resources/storage/disk-room/job-growth.js";
import { percentile } from "../../system/resources/storage/disk-room/job-growth.js";
import { opt } from "../../opt.js";
import { createTreePool, DEFAULT_TREE_BYTES, DEFAULT_TREE_RUN_BYTES, measureTree, recordTreeBytes, treeBytesOf, TreeSpaceRefused, treeSlotPath } from "./offload-trees.js";

// A new offload tree is a whole new build, so a runner makes one only where its disk holds what the same work grew to
// before: above the floor a checkout keeps on its own disk, within the room its host leaves runners under a reserve.
// Short of that a line takes a tree its repo already has, and with none it goes back to its parent. On its own disk a
// warm tree is never refused; under a reserve a warm run is judged too, and nothing is leased while the host wants the
// disk back.

const GB = 1_000_000_000;
const never = new AbortController().signal;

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
    const kept: Array<{ kind: GrowthKind; repo: string; bytes: number }> = [];
    const growth: GrowthBook = {
        expected: async (kind, repo) => percentile([...(seeded[kind] ?? []), ...kept.filter((entry) => entry.kind === kind && entry.repo === repo).map((entry) => entry.bytes)]),
        record: async (kind, repo, bytes) => void kept.push({ kind, repo, bytes }),
    };
    return { kept, growth };
};

const said = () => {
    const lines: string[] = [];
    return { lines, say: (text: string): void => void lines.push(text) };
};

describe("a runner's offload trees and its disk", () => {
    test("makes a new tree where the disk holds what the parent says the work grows to", async () => {
        const root = rootWith();
        const pool = createTreePool(root, 3, disk(200));
        const lease = await pool.acquire("root", never, said().say, 80 * GB);
        expect(lease.tree).toBe(treeSlotPath(root, "root", 0));
    });

    test("refuses a repo it has no tree of when the disk cannot hold one, so the line runs on its parent", async () => {
        const pool = createTreePool(rootWith(), 3, disk(90));
        const refused = pool.acquire("root", never, said().say, 80 * GB);
        await expect(refused).rejects.toBeInstanceOf(TreeSpaceRefused);
        await expect(refused).rejects.toThrow(/no room for another tree of root \(about 80 GB\): its disk has 90 GB free, keeping 20 GB free/u);
    });

    test("judges a new tree by the biggest one the repo already has here, and waits for that warm one instead", async () => {
        // The shinobi-society case: an 81 GB tree busy, 90 GB free, and a second line starting.
        const root = rootWith({ 0: 81 * GB });
        const pool = createTreePool(root, 3, disk(90));
        const first = await pool.acquire("root", never, said().say);
        const { lines, say } = said();
        const second = pool.acquire("root", never, say);
        await Promise.resolve();
        await new Promise((resolve) => setTimeout(resolve, 10));
        // The warm tree's run is promised what a warm run is taken to grow, out of the 90 GB.
        expect(lines.join("\n")).toMatch(/no room for another tree of root \(about 81 GB\): its disk has 87\.9 GB free.*waiting for one of the trees it already has here/u);
        first.release();
        expect((await second).tree).toBe(treeSlotPath(root, "root", 0));
    });

    test("on its own disk, never refuses a warm tree, however full the disk", async () => {
        const root = rootWith({ 0: 81 * GB });
        const lease = await createTreePool(root, 3, disk(1)).acquire("root", never, said().say, 81 * GB);
        expect(lease.tree).toBe(treeSlotPath(root, "root", 0));
    });

    test("counts the new trees already being made, so two lines cannot spend the same free space", async () => {
        const pool = createTreePool(rootWith(), 3, disk(60, 100));
        // Floor 5 GiB: the first 30 GB tree leaves 30, the second would leave none.
        await pool.acquire("root", never, said().say, 30 * GB);
        await expect(pool.acquire("other", never, said().say, 30 * GB)).rejects.toBeInstanceOf(TreeSpaceRefused);
    });

    test("makes one tree at a time of a repo no tree has measured yet, so two cannot grow blind at once", async () => {
        // A runner just emptied: plenty free, no tree here, no figure from the parent.
        const root = rootWith();
        const pool = createTreePool(root, 3, disk(200));
        const first = await pool.acquire("root", never, said().say);
        // Before the first tree's checkout stands, a second line has no tree to wait for and runs on its parent.
        await expect(pool.acquire("root", never, said().say)).rejects.toThrow(/no tree of root here has been measured yet/u);
        mkdirSync(join(first.tree, ".git"), { recursive: true });
        const { lines, say } = said();
        const second = pool.acquire("root", never, say);
        // The wait is said once the pool has looked at the disk, which a loaded machine takes longer than a fixed pause.
        await waitFor(() => expect(lines.join("\n")).toMatch(/has been measured yet.*waiting for one of the trees it already has here/u), { timeout: 5_000 });
        await recordTreeBytes(first.tree, 81 * GB);
        first.release();
        expect((await second).tree).toBe(first.tree);
    });

    test("a size from the parent lets a second tree be made beside an unmeasured one where the disk holds it", async () => {
        const root = rootWith({ 0: undefined });
        const pool = createTreePool(root, 3, disk(200));
        await pool.acquire("root", never, said().say, 30 * GB);
        expect((await pool.acquire("root", never, said().say, 30 * GB)).tree).toBe(treeSlotPath(root, "root", 1));
    });

    test("makes trees as memory allows where it cannot read its disk, as it did before it looked", async () => {
        const root = rootWith({ 0: 81 * GB });
        const pool = createTreePool(root, 3, { room: async () => await Promise.reject(new Error("statfs failed")) });
        await pool.acquire("root", never, said().say);
        expect((await pool.acquire("root", never, said().say)).tree).toBe(treeSlotPath(root, "root", 1));
    });
});

describe("a runner's offload trees under its host's reserve", () => {
    test("makes a new tree only within the room its host leaves, less what the trees being made were promised", async () => {
        const pool = createTreePool(rootWith(), 3, reserve(60));
        await pool.acquire("root", never, said().say, 30 * GB);
        // No floor of its own under a reserve: 30 of 60 left takes a 30 GB tree, and nothing more.
        await pool.acquire("other", never, said().say, 30 * GB);
        const refused = pool.acquire("third", never, said().say, GB);
        await expect(refused).rejects.toBeInstanceOf(TreeSpaceRefused);
        await expect(refused).rejects.toThrow(/no room for another tree of third \(about 1 GB\): C:\\ keeps 95 GB free for its owner and CI, and runners there may add 0 GB more/u);
    });

    test("sizes a tree of a repo never seen by a cautious default, and one seen by what its trees really grew here", async () => {
        const unseen = createTreePool(rootWith(), 3, { ...reserve(15), ...book() });
        await expect(unseen.acquire("root", never, said().say)).rejects.toThrow(`about ${String(Math.round((DEFAULT_TREE_BYTES / GB) * 10) / 10)} GB`);
        // Eight light trees and two of 81 GB: the high percentile keeps the heavy ones in view.
        const seen = { ...reserve(70), ...book({ tree: [5, 5, 5, 5, 5, 5, 5, 5, 81, 81].map((gb) => gb * GB) }) };
        await expect(createTreePool(rootWith(), 3, seen).acquire("root", never, said().say)).rejects.toThrow("about 81 GB");
    });

    test("judges a warm run by what warm runs of the repo grew, and sends the line home when even that does not fit", async () => {
        const root = rootWith({ 0: 30 * GB });
        const { growth } = book({ "tree-run": [3 * GB] });
        expect((await createTreePool(root, 3, { ...reserve(4), growth }).acquire("root", never, said().say)).tree).toBe(treeSlotPath(root, "root", 0));
        const refused = createTreePool(root, 3, { ...reserve(2), growth }).acquire("root", never, said().say);
        await expect(refused).rejects.toThrow(/no room for another run in its tree of root \(about 3 GB\)/u);
    });

    test("leases nothing, a warm tree included, while the host wants the disk back", async () => {
        const root = rootWith({ 0: 30 * GB });
        const refused = createTreePool(root, 3, reserve(500, "omen's C: drive is under what it keeps for its owner.")).acquire("root", never, said().say);
        await expect(refused).rejects.toThrow("this runner takes no offloaded work while its machine wants its disk back: omen's C: drive is under what it keeps for its owner.");
        await expect(createTreePool(rootWith(), 3, reserve(500, "full")).acquire("root", never, said().say, GB)).rejects.toBeInstanceOf(TreeSpaceRefused);
    });

    test("keeps what a new tree grew to, and what a run grew a warm one by, and lets its promise go only once given back", async () => {
        const root = rootWith({ 1: 10 * GB });
        const { kept, growth } = book();
        const room = { ...reserve(25), growth };
        const pool = createTreePool(root, 3, room);
        const warm = await pool.acquire("root", never, said().say);
        await warm.measured(12 * GB);
        expect(kept).toEqual([
            { kind: "tree", repo: "root", bytes: 12 * GB },
            { kind: "tree-run", repo: "root", bytes: 2 * GB },
        ]);
        expect(await treeBytesOf(warm.tree)).toBe(12 * GB);
        // The warm run's promise (the default, no warm run of it measured before) stands until the lease is given back.
        expect(room.ledger.promised(0)).toBe(DEFAULT_TREE_RUN_BYTES);
        warm.release();
        expect(room.ledger.standing()).toEqual([]);
    });
});

describe("a tree's measured size", () => {
    test("is du's total, kept beside the tree for the next one to be judged by", async () => {
        const root = rootWith({ 0: undefined });
        const tree = treeSlotPath(root, "root", 0);
        writeFileSync(join(tree, "big.bin"), Buffer.alloc(3 * 1024 * 1024, 1));
        const bytes = await measureTree(tree);
        expect(bytes).toBeGreaterThanOrEqual(3 * 1024 * 1024);
        expect(await treeBytesOf(tree)).toBeUndefined();
        await recordTreeBytes(tree, bytes ?? 0);
        expect(await treeBytesOf(tree)).toBe(bytes);
    });
});

// What a runner's idle reclaim reads and drops (runners/reclaim/runner-reclaim.ts): every tree on disk, and a removal
// that never takes a tree a line holds, nor lets a line lease one half removed.
describe("a runner's trees, listed and dropped", () => {
    test("lists every tree on disk, the one a line holds as busy, with when each was last used", async () => {
        const root = rootWith({ 0: 1 * GB, 1: 1 * GB });
        mkdirSync(join(root, "elsewhere"), { recursive: true });
        const pool = createTreePool(root, 3);
        const lease = await pool.acquire("root", never, said().say);
        const trees = (await pool.trees()).toSorted((left, right) => left.tree.localeCompare(right.tree));
        expect(trees.map(({ repo, tree, busy }) => ({ repo, tree, busy }))).toEqual([
            { repo: "root", tree: treeSlotPath(root, "root", 0), busy: lease.tree === treeSlotPath(root, "root", 0) },
            { repo: "root", tree: treeSlotPath(root, "root", 1), busy: lease.tree === treeSlotPath(root, "root", 1) },
        ]);
        // Its measured-size stamp was written just now.
        expect(trees.every((tree) => Date.now() - tree.lastUsedAt < 60_000)).toBe(true);
    });

    test("never drops a tree a line holds, and drops it once the line lets go", async () => {
        const root = rootWith({ 0: 1 * GB });
        const pool = createTreePool(root, 3);
        const lease = await pool.acquire("root", never, said().say);
        expect(await pool.drop(lease.tree)).toBe(false);
        expect(existsSync(join(lease.tree, ".git"))).toBe(true);
        lease.release();
        expect(await pool.drop(lease.tree)).toBe(true);
        expect(existsSync(lease.tree)).toBe(false);
        expect(await pool.trees()).toEqual([]);
        // Nothing set aside is left behind.
        expect(readdirSync(root)).toEqual([]);
    });

    test("a line asking while a tree is dropped makes it anew rather than taking it half removed", async () => {
        const root = rootWith({ 0: 1 * GB });
        const pool = createTreePool(root, 1);
        const dropping = pool.drop(treeSlotPath(root, "root", 0));
        const lease = await pool.acquire("root", never, said().say);
        expect(await dropping).toBe(true);
        expect(lease.tree).toBe(treeSlotPath(root, "root", 0));
        expect(existsSync(join(lease.tree, ".git"))).toBe(false);
    });

    test("drops nothing outside the pool's folder or of a name it never makes", async () => {
        const root = rootWith({ 0: 1 * GB });
        const pool = createTreePool(root, 3);
        expect(await pool.drop(join(root, "..", "root"))).toBe(false);
        expect(await pool.drop(join(root, ".dropped-root-1"))).toBe(false);
        expect(existsSync(treeSlotPath(root, "root", 0))).toBe(true);
    });
});
