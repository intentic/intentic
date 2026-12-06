import { existsSync, mkdirSync, mkdtempSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createTreePool, measureTree, recordTreeBytes, treeBytesOf, TreeSpaceRefused, treeSlotPath } from "./offload-trees.js";

// A new offload tree is a whole new build, so a runner makes one only where its disk holds what the same work grew to
// before, above the floor a checkout keeps; short of that a line takes a tree its repo already has, and with none it
// goes back to its parent. A warm tree is never refused.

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

// A disk of `totalGb` with `freeGb` free: its floor is 2% of the total between 5 and 20 GiB (checkout-space.ts).
const disk = (freeGb: number, totalGb = 1000) => ({ space: async () => ({ freeBytes: freeGb * GB, totalBytes: totalGb * GB }) });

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
        await expect(refused).rejects.toThrow(/90 GB free, too little for another tree of root \(about 80 GB/u);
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
        expect(lines.join("\n")).toMatch(/too little for another tree of root \(about 81 GB.*waiting for one of the trees it already has here/u);
        first.release();
        expect((await second).tree).toBe(treeSlotPath(root, "root", 0));
    });

    test("on a Windows drive, keeps a twentieth of the drive free, so omen's 1 TB C: refuses another 81 GB tree at 100 GB of room", async () => {
        // The reading as omen's runner took it on 2026-12-05: 100.8 GB of room, C: 1 TB. The checkout floor alone is 8 GB.
        const omen = {
            space: async () => ({
                freeBytes: 100.8 * GB,
                totalBytes: 404.9 * GB,
                limitedBy: { drive: "C:\\", driveFreeBytes: 70.1 * GB },
                hostDriveTotalBytes: 1023 * GB,
            }),
        };
        const refused = createTreePool(rootWith(), 3, omen).acquire("root", never, said().say, 81 * GB);
        await expect(refused).rejects.toThrow(/100\.8 GB free \(Windows drive C:\\ under it has 70\.1 GB free\), too little for another tree of root \(about 81 GB, keeping 51\.1 GB free\)/u);
        // 40 GB leaves 60.8, above the 51.1 GB the drive keeps.
        const roomy = rootWith();
        expect((await createTreePool(roomy, 3, omen).acquire("root", never, said().say, 40 * GB)).tree).toBe(treeSlotPath(roomy, "root", 0));
    });

    test("never refuses a warm tree, however full the disk", async () => {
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
        await new Promise((resolve) => setTimeout(resolve, 10));
        expect(lines.join("\n")).toMatch(/has been measured yet.*waiting for one of the trees it already has here/u);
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
        const pool = createTreePool(root, 3, { space: async () => await Promise.reject(new Error("statfs failed")) });
        await pool.acquire("root", never, said().say);
        expect((await pool.acquire("root", never, said().say)).tree).toBe(treeSlotPath(root, "root", 1));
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
