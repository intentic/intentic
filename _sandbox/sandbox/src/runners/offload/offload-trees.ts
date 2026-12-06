import { existsSync, readFileSync } from "node:fs";
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { totalmem } from "node:os";
import { join } from "node:path";
import { readHistorySpace } from "../../system/resources/storage/checkout-admission.js";
import { type HistorySpace, historySpaceFloor, hostDriveCritical } from "../../system/resources/storage/checkout-space.js";
import { runCheck } from "../../workload/run-check.js";

/* THE TREES OFFLOADED LINES RUN IN, a few per repo on one runner. A tree is kept between runs with everything git
   ignores (node_modules, a Rust target/ of tens of gigabytes), which is what makes the second run of a build cheap. Two
   lines in one tree at once would check out over each other mid-build, so each run leases a tree of its own: the
   warmest free one (the one used last, its build outputs closest to the next snapshot), a new one while the pool has
   room, else it waits for one to come free. The first tree keeps the path a runner always used, so its warm outputs
   survive this pool's arrival.

   A NEW TREE IS A WHOLE NEW BUILD, AND IT NEEDS THE DISK FOR ONE (2026-12-04). Every tree of a repo grows to the size of
   its build: on omen the shinobi-society runner held /history/offload/root at 81 GB (integra's target/ alone 78 GB) and
   was 21 GB into a second copy beside it, with the intentic runner's trees at 28 GB more on the same Windows drive. C:
   reached 0 that afternoon, and Docker Desktop died with every job and turn on it. So a tree is made only where the disk
   holds what the same work grew to before, above the floor a checkout keeps (checkout-space.ts) and, on a Windows drive,
   a twentieth of that drive (HOST_DRIVE_TREE_SHARE): the biggest tree of the
   repo here, or what the parent's command profile measured on its last runs (RunnerCommand `diskMb`), whichever is
   more. Short of that, a line waits for a tree the repo already has, which only grows by what changed; where there is
   none, the runner refuses it and the line runs on its parent instead. A warm tree is never refused: reusing it is the
   cheap case this pool exists for.

   UNTIL A TREE OF THE REPO HAS SAID ITS SIZE, ONE NEW TREE AT A TIME. With no tree measured here and no figure from the
   parent (a runner just emptied, or one whose trees predate the measuring), a new tree can only be judged as empty. The
   first is made that way; a second waits for it, which measures itself when its run ends. Two such trees at once, each
   growing to 81 GB, were how /history/offload/root~2 began beside root on 2026-12-03.

   AND A RUNNER NOBODY USES GIVES ITS TREES BACK (2026-12-06). The rules above only stop a tree being made; nothing ever
   removed one, so a runner kept every tree it had grown for good: on omen that day the intentic runner held 37 GB of
   them (intentic 26.7, intentic~2 8.2) and shinobi-society's 21 GB, on a C: drive that had already run out. A tree is
   a cache, so the runner's own idle reclaim (runners/reclaim/runner-reclaim.ts) asks the pool what it holds (`trees`)
   and drops what an idle runner does not need (`drop`): never a tree a line holds, which the pool marks busy while
   it goes, so no line can lease it half removed. */

// On a Windows drive a new tree leaves a twentieth of that drive free, besides the checkout floor. The drive is the
// person's whole computer and the disk Docker Desktop stops answering on as it fills (omen's, at 7.9 GB free on
// 2026-12-04), and a tree is a cache its line can do without: the line runs on its parent instead. The checkout floor
// alone (2% of the engine's room, 8 GB on omen) let an 81 GB tree take that 1 TB drive down to 20 GB.
const HOST_DRIVE_TREE_SHARE = 0.05;

const treeSpace = (space: HistorySpace, bytes: number) => {
    const floorBytes = Math.max(historySpaceFloor(space.totalBytes), (space.hostDriveTotalBytes ?? 0) * HOST_DRIVE_TREE_SHARE);
    return { floorBytes, allowed: !hostDriveCritical(space) && space.freeBytes >= floorBytes && space.freeBytes - bytes >= floorBytes };
};

// The tree's size after its last run, kept in its own git dir beside the install and prepare stamps.
const TREE_BYTES_STAMP = "intentic-offload-bytes";
// A measurement that takes longer than this is skipped: a tree that big is read again after its next run.
const MEASURE_MS = 60_000;

// One tree per this much of the runner's memory, between one and MAX_TREES: a heavy build is what a tree is for, and
// the runner's own queue holds the next one back anyway when memory is short.
const BYTES_PER_TREE = 8 * 1024 ** 3;
const MAX_TREES = 3;

export const treeSlotPath = (offloadRoot: string, repo: string, slot: number): string =>
    join(offloadRoot, slot === 0 ? encodeURIComponent(repo) : `${encodeURIComponent(repo)}~${String(slot + 1)}`);

// The memory this container may use (cgroup v2's memory.max), else the machine's.
const memoryCeiling = (): number => {
    try {
        const limit = readFileSync("/sys/fs/cgroup/memory.max", "utf8").trim();
        if (/^\d+$/u.test(limit)) {
            return Number(limit);
        }
    } catch {
        // allow(silent-catch): no cgroup v2 file means no container limit; the machine's memory is the ceiling
    }
    return totalmem();
};

export const treesFor = (memoryBytes: number = memoryCeiling()): number => Math.max(1, Math.min(MAX_TREES, Math.floor(memoryBytes / BYTES_PER_TREE)));

export interface TreeLease {
    readonly tree: string;
    readonly release: () => void;
}

// One tree on disk, as the reclaim judges it.
export interface TreeState {
    readonly repo: string;
    readonly tree: string;
    // When a line last used it: its release in this daemon, else the files every run writes in its git dir (the checkout
    // of the snapshot, the size measured after it), so a restart does not make every tree look unused.
    readonly lastUsedAt: number;
    // A line holds it right now.
    readonly busy: boolean;
}

export interface TreePool {
    // `needBytes` is what the parent expects a tree of this work to grow to (RunnerCommand `diskMb`), when it knows.
    readonly acquire: (repo: string, signal: AbortSignal, say: (text: string) => void, needBytes?: number) => Promise<TreeLease>;
    // Every tree on disk, whichever slot it is in.
    readonly trees: () => Promise<TreeState[]>;
    // Removes a tree no line holds, and answers whether it did; one a line holds stays. Held busy while it is moved
    // aside, so a line starting meanwhile takes another or makes it anew, never one half removed.
    readonly drop: (tree: string) => Promise<boolean>;
}

// Where the trees' disk is read. Without one, a pool makes trees as memory allows, as it always did.
export interface TreeRoom {
    readonly space: () => Promise<HistorySpace>;
}

// The disk a runner's trees take, read as a checkout reads it, through the Windows drive under the engine where that is
// tighter.
export const offloadTreeRoom = (offloadRoot: string): TreeRoom => ({
    space: async () => {
        await mkdir(offloadRoot, { recursive: true });
        return await readHistorySpace(offloadRoot);
    },
});

// A tree moved aside to be removed: named so the listing skips it and a later pass finishes one a restart cut short.
const DROPPED_PREFIX = ".dropped-";

// The repo and slot a tree's folder name stands for (treeSlotPath's inverse), or undefined for a name it never makes.
const slotOfName = (offloadRoot: string, name: string): { readonly repo: string; readonly slot: number } | undefined => {
    if (name.startsWith(".")) {
        return undefined;
    }
    const numbered = /^(.+)~(\d+)$/u.exec(name);
    const candidates = [{ encoded: name, slot: 0 }, ...(numbered === null ? [] : [{ encoded: numbered[1] ?? "", slot: Number(numbered[2]) - 1 }])];
    for (const { encoded, slot } of candidates.toReversed()) {
        try {
            const repo = decodeURIComponent(encoded);
            if (slot >= 0 && treeSlotPath(offloadRoot, repo, slot) === join(offloadRoot, name)) {
                return { repo, slot };
            }
        } catch {
            // allow(silent-catch): a name that is not percent-encoding is no tree this pool made
        }
    }
    return undefined;
};

// When a tree was last used, by the files every run writes in its git dir; 0 where none can be read.
const usedOnDisk = async (tree: string): Promise<number> => {
    const times = await Promise.all(
        // allow(silent-catch): a file a tree lacks says nothing of its use
        ["index", "HEAD", TREE_BYTES_STAMP].map(async (file) => (await stat(join(tree, ".git", file)).catch(() => undefined))?.mtimeMs ?? 0),
    );
    return Math.max(0, ...times);
};

// No tree of the repo here, and no room for a new one: the line goes back to run on its parent (`ran: false`).
export class TreeSpaceRefused extends Error {
    constructor(message: string) {
        super(message);
        this.name = "TreeSpaceRefused";
    }
}

const gigabytes = (bytes: number): string => `${Number((bytes / 1_000_000_000).toFixed(1))} GB`;

/** What a tree took after its last run, as recordTreeBytes kept it; undefined for a tree never measured. */
export const treeBytesOf = async (tree: string): Promise<number | undefined> => {
    // allow(silent-catch): a tree with no stamp was never measured, which is what undefined says
    const text = await readFile(join(tree, ".git", TREE_BYTES_STAMP), "utf8").catch(() => "");
    return /^\d+$/u.test(text.trim()) ? Number(text.trim()) : undefined;
};

/** How much disk a tree takes, checkout and build outputs together; undefined when `du` cannot say within MEASURE_MS. */
export const measureTree = async (tree: string, timeoutMs: number = MEASURE_MS): Promise<number | undefined> => {
    const ran = await runCheck({ argv: ["du", "-sxk", tree], timeoutMs, workload: { class: "command" }, kind: "probe", captureBytes: 4096 });
    // A file a build removed mid-walk makes du exit 1 with the total still printed; a timeout's partial count is no total.
    const kib = ran.ended === undefined ? /^(\d+)\s/u.exec(ran.stdout)?.[1] : undefined;
    return kib === undefined ? undefined : Number(kib) * 1024;
};

/** Keeps a tree's measured size beside it, for the next tree of its repo to be judged by. */
export const recordTreeBytes = async (tree: string, bytes: number): Promise<void> => {
    // allow(silent-catch): an unwritten stamp only leaves the next new tree judged by the parent's figure alone
    await writeFile(join(tree, ".git", TREE_BYTES_STAMP), String(Math.round(bytes))).catch(() => undefined);
};

interface RepoTrees {
    readonly busy: Set<number>;
    readonly lastUsed: Map<number, number>;
    readonly waiters: Array<() => void>;
}

// Why the disk cannot take a new tree of `bytes` (what the parent measured, or the biggest tree of the repo here), or
// undefined when it can, or when it cannot be read: a pool that cannot see its disk behaves as it did before it looked.
// `unsized`: nothing says what a tree of this repo grows to, and it already has one here or being made.
const shortOfRoom = async (room: TreeRoom | undefined, repo: string, bytes: number, reservedBytes: number, unsized: boolean): Promise<string | undefined> => {
    // allow(silent-catch): an unreadable disk does not hold a line back; the checkout floor still guards its fetch
    const space = room === undefined ? undefined : await room.space().catch(() => undefined);
    if (space === undefined) {
        return undefined;
    }
    if (unsized) {
        return `no tree of ${repo} here has been measured yet, and the parent knows no size for this work, so another is made only once the one it has finishes and says how big it grew`;
    }
    const left = { ...space, freeBytes: Math.max(0, space.freeBytes - reservedBytes) };
    const verdict = treeSpace(left, bytes);
    if (verdict.allowed) {
        return undefined;
    }
    const drive = space.limitedBy === undefined ? "" : ` (Windows drive ${space.limitedBy.drive} under it has ${gigabytes(space.limitedBy.driveFreeBytes)} free)`;
    const size = bytes > 0 ? `about ${gigabytes(bytes)}` : "its checkout and build";
    return `this runner's disk has ${gigabytes(left.freeBytes)} free${drive}, too little for another tree of ${repo} (${size}, keeping ${gigabytes(verdict.floorBytes)} free)`;
};

// What a new tree of this work is judged by, the parent's figure or the biggest tree measured here, and whether either said one.
const workSize = async (trees: readonly string[], needBytes: number | undefined): Promise<{ bytes: number; sized: boolean }> => {
    const sizes = (await Promise.all(trees.map(treeBytesOf))).filter((size) => size !== undefined);
    return { bytes: Math.max(needBytes ?? 0, ...sizes), sized: needBytes !== undefined || sizes.length > 0 };
};

type LeaseTry = { readonly kind: "lease"; readonly lease: TreeLease } | { readonly kind: "short"; readonly why: string } | { readonly kind: "busy" };

const waitForTree = async (state: RepoTrees, signal: AbortSignal): Promise<void> => {
    await new Promise<void>((resolve) => {
        const wake = (): void => {
            signal.removeEventListener("abort", wake);
            resolve();
        };
        state.waiters.push(wake);
        signal.addEventListener("abort", wake, { once: true });
    });
};

const repoStateOf = (repos: Map<string, RepoTrees>, repo: string): RepoTrees => {
    let state = repos.get(repo);
    if (state === undefined) {
        state = { busy: new Set(), lastUsed: new Map(), waiters: [] };
        repos.set(repo, state);
    }
    return state;
};

const madeTree = (offloadRoot: string, repo: string, slot: number): boolean => existsSync(join(treeSlotPath(offloadRoot, repo, slot), ".git"));

// allow(silent-catch): no offload folder is a runner that never ran a line, which holds no tree
const namesIn = async (offloadRoot: string): Promise<string[]> => await readdir(offloadRoot).catch((): string[] => []);

const listTrees = async (offloadRoot: string, repos: ReadonlyMap<string, RepoTrees>): Promise<TreeState[]> => {
    const found: TreeState[] = [];
    for (const name of await namesIn(offloadRoot)) {
        const at = slotOfName(offloadRoot, name);
        if (at === undefined || !madeTree(offloadRoot, at.repo, at.slot)) {
            continue;
        }
        const state = repos.get(at.repo);
        const tree = treeSlotPath(offloadRoot, at.repo, at.slot);
        const lastUsedAt = Math.max(state?.lastUsed.get(at.slot) ?? 0, await usedOnDisk(tree));
        found.push({ repo: at.repo, tree, lastUsedAt, busy: state?.busy.has(at.slot) ?? false });
    }
    return found;
};

// Whatever an earlier drop moved aside and did not finish removing (a restart mid-way) goes with this one's.
const removeDropped = async (offloadRoot: string): Promise<void> => {
    const dropped = (await namesIn(offloadRoot)).filter((name) => name.startsWith(DROPPED_PREFIX));
    await Promise.all(dropped.map((name) => rm(join(offloadRoot, name), { recursive: true, force: true })));
};

const dropTree = async (offloadRoot: string, repos: Map<string, RepoTrees>, tree: string): Promise<boolean> => {
    const name = tree.slice(offloadRoot.length + 1);
    const at = tree.startsWith(`${offloadRoot}/`) ? slotOfName(offloadRoot, name) : undefined;
    if (at === undefined || !madeTree(offloadRoot, at.repo, at.slot)) {
        return false;
    }
    const state = repoStateOf(repos, at.repo);
    if (state.busy.has(at.slot)) {
        return false;
    }
    state.busy.add(at.slot);
    try {
        await rename(tree, join(offloadRoot, `${DROPPED_PREFIX}${name}-${String(Date.now())}`));
    } finally {
        state.busy.delete(at.slot);
        state.lastUsed.delete(at.slot);
        state.waiters.shift()?.();
    }
    await removeDropped(offloadRoot);
    return true;
};

export const createTreePool = (offloadRoot: string, maxTrees: number, room?: TreeRoom): TreePool => {
    const repos = new Map<string, RepoTrees>();
    // What the new trees being made right now are expected to take, so two lines starting at once cannot both spend the
    // same free space (checkout-admission.ts reserves a first checkout the same way).
    let reservedBytes = 0;
    const stateOf = (repo: string): RepoTrees => repoStateOf(repos, repo);
    const slots = Array.from({ length: maxTrees }, (_, slot) => slot);
    const made = (repo: string, slot: number): boolean => madeTree(offloadRoot, repo, slot);

    // The free tree to use: one already made over a new one (its outputs are warm), the most recently used of those, then
    // the lowest slot. Only made ones when `warmOnly`. Undefined when every slot it may use is busy.
    const pick = (repo: string, state: RepoTrees, warmOnly: boolean): number | undefined =>
        slots
            .filter((slot) => !state.busy.has(slot) && (!warmOnly || made(repo, slot)))
            .toSorted(
                (left, right) =>
                    Number(made(repo, right)) - Number(made(repo, left)) ||
                    (state.lastUsed.get(right) ?? 0) - (state.lastUsed.get(left) ?? 0) ||
                    left - right,
            )[0];

    const leaseOf = (repo: string, state: RepoTrees, slot: number, reserved: number): TreeLease => {
        reservedBytes += reserved;
        let released = false;
        return {
            tree: treeSlotPath(offloadRoot, repo, slot),
            release: () => {
                if (released) {
                    return;
                }
                released = true;
                reservedBytes -= reserved;
                state.busy.delete(slot);
                state.lastUsed.set(slot, Date.now());
                state.waiters.shift()?.();
            },
        };
    };

    // One try at a tree: the warmest free one, a new one where the disk holds what the repo's work grew to before, or why
    // neither. The slot is held before the disk is read, so a line starting meanwhile cannot take it, and given back on
    // a refusal.
    const tryLease = async (repo: string, state: RepoTrees, warmOnly: boolean, needBytes: number | undefined): Promise<LeaseTry> => {
        const slot = pick(repo, state, warmOnly);
        if (slot === undefined) {
            return { kind: "busy" };
        }
        state.busy.add(slot);
        if (made(repo, slot)) {
            return { kind: "lease", lease: leaseOf(repo, state, slot, 0) };
        }
        const { bytes, sized } = await workSize(slots.filter((other) => made(repo, other)).map((other) => treeSlotPath(offloadRoot, repo, other)), needBytes);
        const sibling = slots.some((other) => other !== slot && (made(repo, other) || state.busy.has(other)));
        const short = await shortOfRoom(room, repo, bytes, reservedBytes, !sized && sibling);
        if (short === undefined) {
            return { kind: "lease", lease: leaseOf(repo, state, slot, bytes) };
        }
        state.busy.delete(slot);
        state.waiters.shift()?.();
        return { kind: "short", why: short };
    };

    const acquire = async (repo: string, signal: AbortSignal, say: (text: string) => void, needBytes?: number): Promise<TreeLease> => {
        const state = stateOf(repo);
        let warmOnly = false;
        let told = false;
        for (;;) {
            signal.throwIfAborted();
            const next = await tryLease(repo, state, warmOnly, needBytes);
            if (next.kind === "lease") {
                return next.lease;
            }
            if (next.kind === "short" && !slots.some((slot) => made(repo, slot))) {
                throw new TreeSpaceRefused(next.why);
            }
            if (next.kind === "short") {
                // No room for a new tree: the line waits for one the repo already has, which grows only by what changed.
                say(`${next.why}; waiting for one of the trees it already has here`);
                warmOnly = true;
                told = true;
                continue;
            }
            if (!told) {
                say(`every offload tree of ${repo} here is busy (${String(maxTrees)}); waiting for one to come free`);
                told = true;
            }
            await waitForTree(state, signal);
        }
    };

    return { acquire, trees: () => listTrees(offloadRoot, repos), drop: (tree) => dropTree(offloadRoot, repos, tree) };
};
