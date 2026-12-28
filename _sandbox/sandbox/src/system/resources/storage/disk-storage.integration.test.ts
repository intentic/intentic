import { stat, truncate } from "node:fs/promises";
import { join } from "node:path";
import { unstubbed } from "@intentic/testing";
import type { Logger } from "pino";
import { createDiskStorage, type DiskStorageOptions } from "./disk-storage.js";
import { scanStorage } from "./storage-scan.js";
import type { RunningProgram } from "./running-programs.js";
import type { StorageRoots } from "./storage-catalog.js";
import { plant, removeStorageTrees, storageTree } from "./storage.testing.js";

// The one scan and the one clean a daemon runs at a time, over a real temp tree. A scan reads the process table once
// its walk is done, which is where these hold it, so the order of what happens next is the test's and not the disk's.

const NOW = Date.now();
const OLD = 30 * 24 * 60 * 60 * 1000;

afterEach(removeStorageTrees);

const storageOver = (roots: StorageRoots, over: Partial<DiskStorageOptions> = {}) =>
    createDiskStorage({
        workspaceRoot: roots.workspace,
        historyRoot: roots.history,
        logger: unstubbed<Logger>("logger", { info: () => {} }),
        programs: async () => [],
        prune: async () => false,
        ...over,
    });

// A process table that answers only when the test says so, counting how often it was read.
const heldPrograms = () => {
    const gate = Promise.withResolvers<readonly RunningProgram[]>();
    let reads = 0;
    return {
        programs: () => {
            reads += 1;
            return gate.promise;
        },
        release: () => gate.resolve([]),
        reads: () => reads,
    };
};

test("two scans asked for at once are one scan, and the report says one is running until it ends", async () => {
    const { roots } = await storageTree();
    await plant(join(roots.history, "trash", "site-1789157842097", "index.html"), 500, NOW, OLD);
    const held = heldPrograms();
    const storage = storageOver(roots, { programs: held.programs });

    const first = storage.scan();
    const second = storage.scan();
    expect(second).toBe(first);
    expect(await storage.report()).toEqual({ scanning: true });

    held.release();
    const report = await first;
    expect(report.scanning).toBe(false);
    expect(report.scan?.categories.map((category) => [category.id, category.bytes])).toEqual([["trash", 500]]);
    expect(held.reads()).toBe(1);
});

test("a background scan is not said to be running, and gives way to the one a person asks for", async () => {
    const { roots } = await storageTree();
    await plant(join(roots.history, "trash", "site-1789157842097", "index.html"), 500, NOW, OLD);
    const held = heldPrograms();
    let reads = 0;
    const storage = storageOver(roots, { programs: () => (++reads === 1 ? held.programs() : Promise.resolve([])) });

    const background = storage.scan({ gentle: true });
    expect(await storage.report()).toEqual({ scanning: false });
    // Asked for again in the background, it is the same one.
    expect(storage.scan({ gentle: true })).toBe(background);

    const pressed = storage.scan();
    expect(pressed).not.toBe(background);
    expect((await storage.report()).scanning).toBe(true);
    held.release();
    expect((await background).scan).toBeUndefined();
    expect((await pressed).scan?.categories.map((category) => [category.id, category.bytes])).toEqual([["trash", 500]]);
    expect((await storage.report()).scanning).toBe(false);
});

test("a cancelled scan leaves the last finished one standing", async () => {
    const { roots } = await storageTree();
    await plant(join(roots.history, "trash", "site-1789157842097", "index.html"), 500, NOW, OLD);
    const held = heldPrograms();
    let reads = 0;
    const storage = storageOver(roots, { programs: async () => (++reads === 1 ? [] : held.programs()) });
    const finished = await storage.scan();

    await plant(join(roots.history, "trash", "site-1789157842098", "index.html"), 900, NOW, OLD);
    const rescan = storage.scan();
    storage.cancel();
    held.release();
    // The rescan never lands: what the finished scan measured is still the answer, and nothing is running.
    expect(await rescan).toEqual(finished);
    expect(finished.scan?.categories.map((category) => [category.id, category.bytes])).toEqual([["trash", 500]]);
});

test("the last scan outlives the daemon: a fresh one over the same volumes answers with it until it scans again", async () => {
    const { roots } = await storageTree();
    await plant(join(roots.history, "trash", "site-1789157842097", "index.html"), 500, NOW, OLD);
    const finished = await storageOver(roots).scan();

    const restarted = storageOver(roots);
    expect(await restarted.report()).toEqual({ scan: finished.scan, scanning: false });
});

test("one clean at a time: a second one asked for meanwhile is refused, not queued", async () => {
    const { roots } = await storageTree();
    await plant(join(roots.history, ".pnpm-store", "v11", "files", "00", "a"), 1000, NOW, OLD);
    const pruning = Promise.withResolvers<boolean>();
    const storage = storageOver(roots, { prune: () => pruning.promise });

    const first = storage.clean("packageStores");
    expect(await storage.clean("trash")).toBe("already cleaning");
    pruning.resolve(true);
    expect(await first).toEqual({ category: "packageStores", freedBytes: 0, removed: 1, kept: 0, failed: 0 });
    expect(await storage.clean("workspace")).toBe("not cleanable");
});

test("a clean asked for just after a scan took a background one's place stops both and still runs", async () => {
    const { roots } = await storageTree();
    await plant(join(roots.history, "trash", "site-1789157842097", "index.html"), 500, NOW, OLD);
    const held = heldPrograms();
    const storage = storageOver(roots, { programs: held.programs });

    const background = storage.scan({ gentle: true });
    const scanning = storage.scan();
    const cleaning = storage.clean("trash");
    held.release();
    expect(await cleaning).toEqual({ category: "trash", freedBytes: 500, removed: 1, kept: 0, failed: 0 });
    await background;
    expect(await scanning).toEqual({ scanning: false });
    expect(await storage.report()).toEqual({ scanning: false });
});

// Build output inside conversation checkouts: carved out of "checkouts" by the folder the lookup recognises, sized as
// cleanable only where its conversation is settled, and cleaned by handing the press to the reaper.
test("build output inside a checkout is its own category, cleanable where its conversation has nothing running", async () => {
    const { roots } = await storageTree();
    const settled = join(roots.history, "worktrees", "settled", "integra", "target");
    const busy = join(roots.history, "worktrees", "busy", "integra", "target");
    await plant(join(settled, "debug", "app"), 700, NOW, OLD);
    await plant(join(busy, "debug", "app"), 300, NOW, OLD);
    await plant(join(roots.history, "worktrees", "settled", "integra", "src", "main.rs"), 40, NOW, OLD);
    const reaped: string[] = [];
    const storage = storageOver(roots, {
        buildOutputs: {
            detect: async (dir) => dir.endsWith("/target"),
            reapable: (path) => path === settled,
            reap: async () => {
                reaped.push("pressed");
                return { removed: 1, failed: 0 };
            },
        },
    });
    const report = await storage.scan();
    const byId = new Map(report.scan?.categories.map((category) => [category.id, category]));
    expect(byId.get("buildOutputs")).toMatchObject({ bytes: 1000, cleanableBytes: 700, cleanability: "safe" });
    expect(byId.get("buildOutputs")?.items.map((item) => item.path).toSorted()).toEqual([busy, settled]);
    expect(byId.get("checkouts")).toMatchObject({ bytes: 40 });
    expect(await storage.clean("buildOutputs")).toMatchObject({ category: "buildOutputs", removed: 1, failed: 0 });
    expect(reaped).toEqual(["pressed"]);
});

test("the agents' Docker joins the scan as its engine measures it, and its clean is the engine's", async () => {
    const { roots } = await storageTree();
    await plant(join(roots.history, "trash", "site-1789157842097", "index.html"), 500, NOW, OLD);
    const cleaned: string[] = [];
    const storage = storageOver(roots, {
        docker: {
            measure: async () => ({ bytes: 9000, cleanableBytes: 6000, items: [{ path: "image sandbox:1.369.0", bytes: 5000 }] }),
            clean: async () => {
                cleaned.push("docker");
                return { freedBytes: 6000, removed: 3, kept: 2, failed: 0 };
            },
        },
    });

    const report = await storage.scan();
    expect(report.scan?.categories.map((category) => category.id)).toEqual(["docker", "trash"]);
    expect(report.scan?.categories[0]).toEqual({
        id: "docker",
        cleanability: "confirm",
        bytes: 9000,
        files: 0,
        cleanableBytes: 6000,
        items: [{ path: "image sandbox:1.369.0", bytes: 5000 }],
    });
    expect(await storage.clean("docker")).toEqual({ category: "docker", freedBytes: 6000, removed: 3, kept: 2, failed: 0 });
    expect(cleaned).toEqual(["docker"]);
});

test("a hosted volume's walked Docker keeps its walked size and takes only the engine's cleanable figure", async () => {
    const { roots } = await storageTree();
    // A hosted machine's layout: the workspace and history inside one volume, the nested Docker's data root beside them.
    const volume = join(roots.history, "..");
    await plant(join(volume, "docker", "overlay2", "abc", "diff", "bin"), 800, NOW, OLD);
    const scan = await scanStorage({
        roots: { ...roots, volume },
        shown: roots,
        now: () => NOW,
        budgetMs: 60_000,
        signal: new AbortController().signal,
        programs: async () => [],
        docker: async () => ({ bytes: 1, cleanableBytes: 300, items: [] }),
    });
    expect(scan.categories.find((category) => category.id === "docker")).toEqual({
        id: "docker",
        cleanability: "confirm",
        bytes: 800,
        files: 1,
        cleanableBytes: 300,
        items: [{ path: join(volume, "docker"), bytes: 800 }],
    });
});

test("the container's /tmp is sized as scratch beside the volumes, and a clean takes nothing from it", async () => {
    const { roots, outside } = await storageTree();
    await plant(join(roots.history, "logs", "daemon.log"), 50, NOW);
    const built = await plant(join(outside, "arr6", "xc", "a.o"), 4000, NOW, OLD);
    const storage = storageOver(roots, { tmpRoot: outside });

    const { scan } = await storage.scan();
    expect(scan?.categories.find((category) => category.id === "scratch")).toMatchObject({
        bytes: 4000,
        cleanableBytes: 0,
        items: [{ path: join(outside, "arr6"), bytes: 4000 }],
    });
    expect(await storage.clean("scratch")).toMatchObject({ freedBytes: 0, removed: 0 });
    expect((await stat(built)).size).toBe(4000);
});

test("a file with holes counts what it takes of the disk, not its length", async () => {
    const { roots } = await storageTree();
    const image = await plant(join(roots.workspace, ".intentic", "local", "vm", "disk.img"), 10, NOW);
    await truncate(image, 64 * 1024 * 1024);

    const { scan } = await storageOver(roots).scan();
    const vm = scan?.categories.find((category) => category.id === "other");
    expect(vm?.items.map((item) => item.path)).toEqual([join(roots.workspace, ".intentic", "local", "vm")]);
    expect(vm?.bytes).toBeLessThan(1024 * 1024);
});
