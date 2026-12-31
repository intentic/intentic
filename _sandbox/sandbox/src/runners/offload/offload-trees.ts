import { readFileSync } from "node:fs";
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { totalmem } from "node:os";
import { basename, join } from "node:path";
import { keyedLock } from "@intentic/base/async";
import { pathExists } from "@intentic/base/fs";
import { readHistorySpace } from "../../system/resources/storage/checkout-admission.js";
import { GIB, gigabytes } from "../../system/resources/storage/checkout-space.js";
import { diskLedger, type DiskLedger } from "../../system/resources/storage/disk-room/disk-ledger.js";
import { type DiskRoom, type DiskVerdict, judgeWithLedger, readDiskRoom } from "../../system/resources/storage/disk-room/disk-room.js";
import type { GrowthBook } from "../../system/resources/storage/disk-room/job-growth.js";
import { runCheck } from "../../workload/run-check.js";
import { opt } from "../../opt.js";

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
   holds what the same work grew to before: what new trees of the repo grew to here (system/resources/storage/
   job-growth.ts, a high percentile of the last few), the biggest tree of it here, or what the parent's command profile
   measured on its last runs (RunnerCommand `diskMb`), whichever is more, and DEFAULT_TREE_BYTES for a repo nothing has
   sized. The disk is judged by the one rule every job on it is (disk-room.ts): on a runner whose host keeps a reserve,
   the room the host leaves runners less what this runner already promised (the same ledger its checkouts promise in,
   disk-ledger.ts); elsewhere the floor a checkout keeps. Short of that, a line waits for a tree the repo already has,
   which only grows by what changed; where there is none, the runner refuses it and the line runs on its parent instead.
   On its own disk a warm tree is never refused: reusing it is the cheap case this pool exists for. Under a host's
   reserve even a warm run is judged, by what runs in a warm tree of the repo grew it before (`tree-run`), since the
   reserve is the owner's and a run that would break it is not cheap to him; and while the host wants the runner's disk
   back, no tree is leased at all.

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

// What a new tree of a repo nothing has sized is taken to grow to, and a run in a warm tree of a repo whose runs nothing
// measured: a cautious guess, corrected by the first measurement (an intentic tree is 27 GB, shinobi-society's 81).
const DEFAULT_TREE_BYTES = 20 * GIB;
const DEFAULT_TREE_RUN_BYTES = 2 * GIB;

// The tree's size after its last run, kept in its own git dir beside the install and prepare stamps.
const TREE_BYTES_STAMP = "intentic-offload-bytes";
// A measurement that takes longer than this is skipped: a tree that big is read again after its next run.
const MEASURE_MS = 60_000;

// One tree per this much of the runner's memory, between one and MAX_TREES: a heavy build is what a tree is for, and
// the runner's own queue holds the next one back anyway when memory is short.
const BYTES_PER_TREE = 8 * 1024 ** 3;
const MAX_TREES = 3;

// A NESTED REPO'S FOLDER HOLDS NO `%2F` (2026-12-31). A line runs in this folder, and Node refuses to import an absolute path
// with an encoded slash in it, which is how vitest names every module it loads: in `extensions%2Fdeployments` 26 of that
// repo's 32 test files failed, and none of them on its parent. `+` is in no repo id, and pnpm's own folders are named with it.
const ENCODED_SLASH = "%2F";
const folderOf = (repo: string): string => encodeURIComponent(repo).replaceAll(ENCODED_SLASH, "+");

export const treeSlotPath = (offloadRoot: string, repo: string, slot: number): string =>
    join(offloadRoot, slot === 0 ? folderOf(repo) : `${folderOf(repo)}~${String(slot + 1)}`);

// The memory this container may use (cgroup v2's memory.max), else the machine's.
const memoryCeiling = (): number => {
    try {
        // allow(daemon-sync-io): one line of cgroupfs, answered from kernel memory, and once as the daemon is composed
        const limit = readFileSync("/sys/fs/cgroup/memory.max", "utf8").trim();
        if (/^\d+$/u.test(limit)) {
            return Number(limit);
        }
    } catch {
        // no cgroup v2 file means no container limit; the machine's memory is the ceiling
    }
    return totalmem();
};

export const treesFor = (): number => Math.max(1, Math.min(MAX_TREES, Math.floor(memoryCeiling() / BYTES_PER_TREE)));

export interface TreeLease {
    readonly tree: string;
    // Keeps what the tree takes after its run: beside it, for the next new tree to be judged by, and in the runner's book
    // of what its jobs grew (a new tree's size, or a warm run's growth).
    readonly measured: (bytes: number) => Promise<void>;
    // Gives the tree back, and with it the disk its run was promised.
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
    // Every tree on disk, whichever slot it is in, once what no line can lease any more is removed (removeDropped).
    readonly trees: () => Promise<TreeState[]>;
    // Removes a tree no line holds, and answers whether it did; one a line holds stays. Held busy while it is moved
    // aside, so a line starting meanwhile takes another or makes it anew, never one half removed.
    readonly drop: (tree: string) => Promise<boolean>;
}

// Where the trees' disk is read, the ledger their promises go in, and the book their growth is kept in. Without a room, a
// pool makes trees as memory allows, as it always did.
export interface TreeRoom {
    readonly room: () => Promise<DiskRoom>;
    readonly ledger?: DiskLedger;
    readonly growth?: GrowthBook;
}

// The disk a runner's trees take, judged as a checkout's is (disk-room.ts): its host's reserve where one is kept, else
// read through the Windows drive under the engine where that is tighter.
export const offloadTreeRoom = (offloadRoot: string, growth?: GrowthBook): TreeRoom => ({
    room: async () =>
        await readDiskRoom(async () => {
            await mkdir(offloadRoot, { recursive: true });
            return await readHistorySpace(offloadRoot);
        }),
    ...opt("growth", growth),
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
            const repo = decodeURIComponent(encoded.replaceAll("+", "/"));
            if (slot >= 0 && treeSlotPath(offloadRoot, repo, slot) === join(offloadRoot, name)) {
                return { repo, slot };
            }
        } catch {
            // a name that is not percent-encoding is no tree this pool made
        }
    }
    return undefined;
};

// When a tree was last used, by the files every run writes in its git dir; 0 where none can be read.
const usedOnDisk = async (tree: string): Promise<number> => {
    const times = await Promise.all(
        // a file a tree lacks says nothing of its use
        ["index", "HEAD", TREE_BYTES_STAMP].map(async (file) => (await stat(join(tree, ".git", file)).catch(() => undefined))?.mtimeMs ?? 0),
    );
    return Math.max(0, ...times);
};

// No tree of the repo here, and no room for a new one: the line goes back to run on its parent (`ran: false`).
class TreeSpaceRefused extends Error {
    constructor(message: string) {
        super(message);
        this.name = "TreeSpaceRefused";
    }
}

/** What a tree took after its last run, as recordTreeBytes kept it; undefined for a tree never measured. */
const treeBytesOf = async (tree: string): Promise<number | undefined> => {
    // a tree with no stamp was never measured, which is what undefined says
    const text = await readFile(join(tree, ".git", TREE_BYTES_STAMP), "utf8").catch(() => "");
    return /^\d+$/u.test(text.trim()) ? Number(text.trim()) : undefined;
};

/** How much disk a tree takes, checkout and build outputs together; undefined when `du` cannot say within MEASURE_MS. */
export const measureTree = async (tree: string): Promise<number | undefined> => {
    const ran = await runCheck({ argv: ["du", "-sxk", tree], timeoutMs: MEASURE_MS, workload: { class: "command" }, kind: "probe", captureBytes: 4096 });
    // A file a build removed mid-walk makes du exit 1 with the total still printed; a timeout's partial count is no total.
    const kib = ran.ended === undefined ? /^(\d+)\s/u.exec(ran.stdout)?.[1] : undefined;
    return kib === undefined ? undefined : Number(kib) * 1024;
};

/** Keeps a tree's measured size beside it, for the next tree of its repo to be judged by. */
const recordTreeBytes = async (tree: string, bytes: number): Promise<void> => {
    // an unwritten stamp only leaves the next new tree judged by the parent's figure alone
    await writeFile(join(tree, ".git", TREE_BYTES_STAMP), String(Math.round(bytes))).catch(() => undefined);
};

interface RepoTrees {
    readonly busy: Set<number>;
    readonly lastUsed: Map<number, number>;
    readonly waiters: Array<() => void>;
    // How many times a slot was given back, so a line that found every one busy knows whether one came free as it looked.
    freed: number;
}

// The disk as the pool reads it, or undefined where it cannot be read: a pool that cannot see its disk behaves as it did
// before it looked.
// an unreadable disk does not hold a line back; the checkout floor still guards its fetch
const roomOf = async (room: TreeRoom | undefined): Promise<DiskRoom | undefined> => await room?.room().catch(() => undefined);

// Why a host's reserve refuses `what`, in the words a line's status says it with.
const reserveRefusal = (verdict: Exclude<DiskVerdict, { allowed: true }>, what: string): string =>
    verdict.code === "host-rejected"
        ? `this runner takes no offloaded work while its machine wants its disk back: ${verdict.reason}`
        : `this runner has no room for ${what}: ${verdict.reason}`;

// Why the disk cannot take a new tree of `bytes`, or undefined when it can. `unsized`: nothing says what a tree of this
// repo grows to, and it already has one here or being made.
const shortOfRoom = (disk: DiskRoom | undefined, ledger: DiskLedger, repo: string, bytes: number, unsized: boolean): string | undefined => {
    if (disk === undefined) {
        return undefined;
    }
    if (unsized) {
        return `no tree of ${repo} here has been measured yet, and the parent knows no size for this work, so another is made only once the one it has finishes and says how big it grew`;
    }
    const verdict = judgeWithLedger(disk, bytes, ledger);
    if (verdict.allowed) {
        return undefined;
    }
    return reserveRefusal(verdict, `another tree of ${repo} (about ${gigabytes(bytes)})`);
};

// What a new tree of this work is judged by: the parent's figure, what new trees of the repo grew to here, or the biggest
// tree measured here, whichever is more; DEFAULT_TREE_BYTES where none says, which `sized` tells.
const workSize = async (trees: readonly string[], needBytes: number | undefined, grown: number | undefined): Promise<{ bytes: number; sized: boolean }> => {
    const sizes = (await Promise.all(trees.map(treeBytesOf))).filter((size) => size !== undefined);
    const sized = needBytes !== undefined || grown !== undefined || sizes.length > 0;
    return { bytes: sized ? Math.max(needBytes ?? 0, grown ?? 0, ...sizes) : DEFAULT_TREE_BYTES, sized };
};

// `short`: no room for a new tree, so a warm one is waited for; `refused`: no tree at all, so the line goes back to its parent.
type LeaseTry =
    | { readonly kind: "lease"; readonly lease: TreeLease }
    | { readonly kind: "short"; readonly why: string }
    | { readonly kind: "refused"; readonly why: string }
    | { readonly kind: "busy" };

const waitForTree = (state: RepoTrees, signal: AbortSignal): Promise<void> =>
    new Promise<void>((resolve) => {
        const wake = (): void => {
            signal.removeEventListener("abort", wake);
            resolve();
        };
        state.waiters.push(wake);
        signal.addEventListener("abort", wake, { once: true });
    });

const repoStateOf = (repos: Map<string, RepoTrees>, repo: string): RepoTrees => {
    let state = repos.get(repo);
    if (state === undefined) {
        state = { busy: new Set(), lastUsed: new Map(), waiters: [], freed: 0 };
        repos.set(repo, state);
    }
    return state;
};

// A slot no line holds any more. Every waiting line looks again, in the order they came: one woken alone may have been
// stopped meanwhile, and the slot would stand free with the others still waiting for it.
const giveBack = (state: RepoTrees, slot: number): void => {
    state.busy.delete(slot);
    state.freed += 1;
    for (const wake of state.waiters.splice(0)) {
        wake();
    }
};

const madeTree = async (offloadRoot: string, repo: string, slot: number): Promise<boolean> =>
    await pathExists(join(treeSlotPath(offloadRoot, repo, slot), ".git"));

// no offload folder is a runner that never ran a line, which holds no tree
const namesIn = async (offloadRoot: string): Promise<string[]> => await readdir(offloadRoot).catch((): string[] => []);

const listTrees = async (offloadRoot: string, repos: ReadonlyMap<string, RepoTrees>): Promise<TreeState[]> => {
    const found: TreeState[] = [];
    for (const name of await namesIn(offloadRoot)) {
        const at = slotOfName(offloadRoot, name);
        if (at === undefined || !(await madeTree(offloadRoot, at.repo, at.slot))) {
            continue;
        }
        const state = repos.get(at.repo);
        const tree = treeSlotPath(offloadRoot, at.repo, at.slot);
        const lastUsedAt = Math.max(state?.lastUsed.get(at.slot) ?? 0, await usedOnDisk(tree));
        found.push({ repo: at.repo, tree, lastUsedAt, busy: state?.busy.has(at.slot) ?? false });
    }
    return found;
};

// Whatever an earlier drop moved aside and did not finish removing (a restart mid-way), and the trees of nested repos under
// the name they had until 2026-12-31: no line is given one, so nothing else would ever take their disk back.
const removeDropped = async (offloadRoot: string): Promise<void> => {
    const dropped = (await namesIn(offloadRoot)).filter((name) => name.startsWith(DROPPED_PREFIX) || name.includes(ENCODED_SLASH));
    await Promise.all(dropped.map((name) => rm(join(offloadRoot, name), { recursive: true, force: true })));
};

const dropTree = async (offloadRoot: string, repos: Map<string, RepoTrees>, tree: string): Promise<boolean> => {
    const name = tree.slice(offloadRoot.length + 1);
    const at = tree.startsWith(`${offloadRoot}/`) ? slotOfName(offloadRoot, name) : undefined;
    if (at === undefined) {
        return false;
    }
    const state = repoStateOf(repos, at.repo);
    if (state.busy.has(at.slot)) {
        return false;
    }
    // Held before the disk is asked, so neither a line nor a second drop can take the tree in between.
    state.busy.add(at.slot);
    try {
        if (!(await madeTree(offloadRoot, at.repo, at.slot))) {
            return false;
        }
        await rename(tree, join(offloadRoot, `${DROPPED_PREFIX}${name}-${String(Date.now())}`));
    } finally {
        state.lastUsed.delete(at.slot);
        giveBack(state, at.slot);
    }
    await removeDropped(offloadRoot);
    return true;
};

// What every lease of one pool reads: where its trees are, its slots, its disk, the ledger it promises in and its book.
interface Pool {
    readonly offloadRoot: string;
    readonly slots: readonly number[];
    readonly room: TreeRoom | undefined;
    readonly ledger: DiskLedger;
    readonly growth: GrowthBook | undefined;
    // One look for a slot at a time per repo, so waiting lines still take their turn in the order they came.
    readonly picking: ReturnType<typeof keyedLock<string>>;
}

const madeSlots = async (pool: Pool, repo: string): Promise<ReadonlySet<number>> => {
    const made = await Promise.all(pool.slots.map(async (slot) => await madeTree(pool.offloadRoot, repo, slot)));
    return new Set(pool.slots.filter((_, at) => made[at]));
};

// a book that cannot be read sizes nothing; the tree's own stamp and the parent's figure still do
const expectedOf = async (pool: Pool, kind: "tree" | "tree-run", repo: string): Promise<number | undefined> => await pool.growth?.expected(kind, repo).catch(() => undefined);

// an unwritten observation only leaves the next job sized by the ones before it
const observe = async (pool: Pool, kind: "tree" | "tree-run", repo: string, bytes: number): Promise<void> => await pool.growth?.record(kind, repo, bytes).catch(() => undefined);

// The free tree to use: one already made over a new one (its outputs are warm), the most recently used of those, then the
// lowest slot. Only made ones when `warmOnly`. Undefined when every slot it may use is busy. The slot is held as it is
// picked, with nothing awaited in between.
const holdSlot = async (pool: Pool, repo: string, state: RepoTrees, warmOnly: boolean): Promise<number | undefined> => {
    const made = await madeSlots(pool, repo);
    const slot = pool.slots
        .filter((free) => !state.busy.has(free) && (!warmOnly || made.has(free)))
        .toSorted(
            (left, right) =>
                Number(made.has(right)) - Number(made.has(left)) || (state.lastUsed.get(right) ?? 0) - (state.lastUsed.get(left) ?? 0) || left - right,
        )[0];
    if (slot !== undefined) {
        state.busy.add(slot);
    }
    return slot;
};

// `fresh`: the tree is new, so what it measures after its run is all growth; else its growth is that less `before`, its
// size measured after its last run (none for a tree never measured, whose run's growth is unknown). The disk promised to
// the run stands until the tree is given back, after its run was measured.
interface Grows {
    readonly promised: number;
    readonly fresh: boolean;
    readonly before?: number | undefined;
}
const leaseOf = (pool: Pool, at: { readonly repo: string; readonly state: RepoTrees; readonly slot: number }, grows: Grows): TreeLease => {
    const { repo, state, slot } = at;
    const { promised, fresh, before } = grows;
    const tree = treeSlotPath(pool.offloadRoot, repo, slot);
    const letGo = pool.ledger.promise(promised, `${fresh ? "a new" : "a run in the"} offload tree ${basename(tree)}`);
    let released = false;
    return {
        tree,
        measured: async (bytes) => {
            await recordTreeBytes(tree, bytes);
            // A warm tree's size is also what a new one of the repo grows to.
            await observe(pool, "tree", repo, bytes);
            if (!fresh && before !== undefined) {
                await observe(pool, "tree-run", repo, Math.max(0, bytes - before));
            }
        },
        release: () => {
            if (!released) {
                released = true;
                letGo();
                state.lastUsed.set(slot, Date.now());
                giveBack(state, slot);
            }
        },
    };
};

// A warm tree: never refused on the runner's own disk; under a host's reserve, judged by what warm runs of the repo grew.
const tryWarm = async (pool: Pool, at: { readonly repo: string; readonly state: RepoTrees; readonly slot: number }, disk: DiskRoom | undefined): Promise<LeaseTry> => {
    const before = await treeBytesOf(treeSlotPath(pool.offloadRoot, at.repo, at.slot));
    const runBytes = (await expectedOf(pool, "tree-run", at.repo)) ?? DEFAULT_TREE_RUN_BYTES;
    const verdict = disk?.kind === "reserve" ? judgeWithLedger(disk, runBytes, pool.ledger) : undefined;
    if (verdict !== undefined && !verdict.allowed) {
        giveBack(at.state, at.slot);
        return { kind: "refused", why: reserveRefusal(verdict, `another run in its tree of ${at.repo} (about ${gigabytes(runBytes)})`) };
    }
    return { kind: "lease", lease: leaseOf(pool, at, { promised: runBytes, fresh: false, before }) };
};

// One try at a tree: the warmest free one, a new one where the disk holds what the repo's work grew to before, or why
// neither. The slot is held before the disk is read, so a line starting meanwhile cannot take it, and given back on a
// refusal.
const tryLease = async (pool: Pool, repo: string, state: RepoTrees, warmOnly: boolean, needBytes: number | undefined): Promise<LeaseTry> => {
    const slot = await pool.picking(repo, async () => await holdSlot(pool, repo, state, warmOnly));
    if (slot === undefined) {
        return { kind: "busy" };
    }
    const disk = await roomOf(pool.room);
    const made = await madeSlots(pool, repo);
    if (made.has(slot)) {
        return await tryWarm(pool, { repo, state, slot }, disk);
    }
    const others = pool.slots.filter((other) => made.has(other)).map((other) => treeSlotPath(pool.offloadRoot, repo, other));
    const { bytes, sized } = await workSize(others, needBytes, await expectedOf(pool, "tree", repo));
    const sibling = pool.slots.some((other) => other !== slot && (made.has(other) || state.busy.has(other)));
    const short = shortOfRoom(disk, pool.ledger, repo, bytes, !sized && sibling);
    if (short === undefined) {
        return { kind: "lease", lease: leaseOf(pool, { repo, state, slot }, { promised: bytes, fresh: true }) };
    }
    giveBack(state, slot);
    return disk?.kind === "reserve" && disk.rejection !== undefined ? { kind: "refused", why: short } : { kind: "short", why: short };
};

export const createTreePool = (offloadRoot: string, maxTrees: number, room?: TreeRoom): TreePool => {
    const repos = new Map<string, RepoTrees>();
    // What the trees in use are expected to grow goes in the ledger every disk job on this runner promises in, so two
    // lines starting at once, or a line and a checkout, cannot both spend the same room.
    const pool: Pool = {
        offloadRoot,
        slots: Array.from({ length: maxTrees }, (_, slot) => slot),
        room,
        ledger: room?.ledger ?? diskLedger,
        growth: room?.growth,
        picking: keyedLock<string>(),
    };

    const acquire = async (repo: string, signal: AbortSignal, say: (text: string) => void, needBytes?: number): Promise<TreeLease> => {
        const state = repoStateOf(repos, repo);
        let warmOnly = false;
        let told = false;
        for (;;) {
            signal.throwIfAborted();
            const { freed } = state;
            const next = await tryLease(pool, repo, state, warmOnly, needBytes);
            if (next.kind === "lease") {
                return next.lease;
            }
            if (next.kind === "refused" || (next.kind === "short" && (await madeSlots(pool, repo)).size === 0)) {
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
            if (state.freed === freed) {
                await waitForTree(state, signal);
            }
        }
    };

    const trees = async (): Promise<TreeState[]> => {
        // one that will not go now is tried again at the next listing, and is no reason to list nothing
        await removeDropped(offloadRoot).catch(() => undefined);
        return await listTrees(offloadRoot, repos);
    };

    return { acquire, trees, drop: (tree) => dropTree(offloadRoot, repos, tree) };
};
