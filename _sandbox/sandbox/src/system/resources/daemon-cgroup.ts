import { readFile, writeFile } from "node:fs/promises";
import type { Logger } from "pino";
import { errorMessage } from "@intentic/base/errors";
import { defaultSandboxSwapGib } from "@intentic/sandbox-run";
import { cgroupNumber } from "./cgroup.js";
import { processLimitSettings } from "./limits/process-limits.js";
import { SWAP_ENV, WORKLOAD_BOUNDS_OVERRIDE, WorkloadBoundsOverrideSchema, workloadMemoryMax } from "./memory-records.js";

// THE DAEMON'S OWN CGROUP, KEPT AS THE ENTRYPOINT MEANT IT. docker-entrypoint.sh puts the daemon in a `daemon` leaf with
// no swap and the top cpu and io weight, so that a box short of memory swaps out a build rather than the heap every
// request waits on. On 2026-10-13 a sandbox had run all day with that leaf at the kernel's defaults (swap max, weight
// 100): the entrypoint's writes are silent on refusal, and the leaf had no controller files when it wrote, its root
// enabling them (all six, where the entrypoint asks for three) only later. 559 MiB of the daemon's heap sat in swap,
// 3.6 M pages had come back in, and its event loop froze for up to 20 s, once for long enough to fail a turn's setup.
// So the daemon checks its own leaf at boot and every minute after, writes what differs, and says so.

const CGROUP_ROOT = "/sys/fs/cgroup";

// What the entrypoint writes into the daemon's leaf, by file, as each file reads back.
const DAEMON_LEAF_SETTINGS: readonly LeafSetting[] = [
    { file: "memory.swap.max", value: "0" },
    { file: "cpu.weight", value: "1000" },
    // Absent on a kernel without an io weight scheduler (no iocost or BFQ): then there is nothing to keep.
    { file: "io.weight", value: "default 1000" },
];

// The one setting worth a word when its file is missing: without it nothing keeps the heap out of swap.
const PROTECTION = "memory.swap.max";

export interface CgroupFiles {
    readonly read: (path: string) => Promise<string | undefined>;
    readonly write: (path: string, value: string) => Promise<void>;
}

const files: CgroupFiles = {
    // a file this kernel or cgroup lacks is the absent value every caller handles.
    read: (path) => readFile(path, "utf8").catch(() => undefined),
    write: (path, value) => writeFile(path, value),
};

// A process's cgroup2 path, from its `/proc/<pid>/cgroup`: the `0::` line, or undefined on a host without cgroup2.
const cgroupPathOf = (procCgroup: string): string | undefined => procCgroup.split("\n").find((line) => line.startsWith("0::"))?.slice(3).trim();

/** The daemon's leaf, when the entrypoint put it in one: `/proc/self/cgroup`'s path ending in `/daemon` (netd's rule). */
export const daemonLeafOf = (procSelfCgroup: string): string | undefined => {
    const path = cgroupPathOf(procSelfCgroup);
    return path !== undefined && path.endsWith("/daemon") ? `${CGROUP_ROOT}${path}` : undefined;
};

// `/daemon`, `/helpers`, `/workload`, or the workload's two halves (process-limits.ts).
const LEAF_PATH = /^(.*)\/(?:daemon|helpers|workload|workload\/(?:own|agents))$/u;

/** The entrypoint's `workload` cgroup beside the daemon's, for a process in any of its cgroups; undefined anywhere else. */
export const workloadLeafOf = (procSelfCgroup: string): string | undefined => {
    const parent = LEAF_PATH.exec(cgroupPathOf(procSelfCgroup) ?? "")?.[1];
    return parent === undefined ? undefined : `${CGROUP_ROOT}${parent}/workload`;
};

// A cgroup file's value as written: its first line, trimmed (io.weight lists per-device overrides after the default).
const valueOf = (text: string): string => (text.split("\n")[0] ?? "").trim();

interface LeafSetting {
    readonly file: string;
    readonly value: string;
}

interface LeafCheck {
    readonly restored: readonly { readonly file: string; readonly was: string; readonly now: string }[];
    readonly refused: readonly { readonly file: string; readonly reason: string }[];
    readonly missing: readonly string[];
}

// One pass over a leaf: each setting read, and written where it differs.
const checkLeaf = async (leaf: string, settings: readonly LeafSetting[], io: CgroupFiles): Promise<LeafCheck> => {
    const restored: { file: string; was: string; now: string }[] = [];
    const refused: { file: string; reason: string }[] = [];
    const missing: string[] = [];
    for (const { file, value } of settings) {
        const path = `${leaf}/${file}`;
        const text = await io.read(path);
        if (text === undefined) {
            missing.push(file);
            continue;
        }
        const was = valueOf(text);
        if (was === value) {
            continue;
        }
        try {
            await io.write(path, value);
            restored.push({ file, was, now: value });
        } catch (error) {
            refused.push({ file, reason: errorMessage(error) });
        }
    }
    return { restored, refused, missing };
};

/** One pass over the daemon's leaf. */
export const checkDaemonLeaf = (leaf: string, io: CgroupFiles): Promise<LeafCheck> => checkLeaf(leaf, DAEMON_LEAF_SETTINGS, io);

/* THE WORKLOAD LEAF'S BOUNDS (2026-11-05). Everything an agent starts runs in the `workload` leaf beside the daemon's, and
   it ran there with no bound of its own: a game client grew to 17.6 GB resident and 33 GB of swap, because the engine
   silently drops `--memory-swap`, and the WSL VM paged for 1 h 48 m until netd killed the frozen daemon and five turns came
   back interrupted. The entrypoint bounds the leaf as the container starts; the daemon keeps the same bounds every minute
   after, by the same precedence and formulas (memory-records.ts's wall, @intentic/sandbox-run's default swap), which is
   also how a live reshape reaches it: ic writes the new swap into WORKLOAD_BOUNDS_OVERRIDE (or changes the container's
   cap) and the next pass writes what differs. */

const GIB = 1024 ** 3;

// What the bounds are worked out from, read fresh on every pass: the sandbox's cap (the root's memory.max, undefined for
// `max`), the machine's own memory standing in for a cap the sandbox has none of, ic's env var and its override file.
interface WorkloadBoundsInputs {
    readonly capBytes: number | undefined;
    readonly machineBytes: number | undefined;
    readonly swapEnv: string | undefined;
    readonly override: string | undefined;
}

// Whole GiB from ic's `<n>g`, at least 1: a leaf with no swap livelocks reclaiming file pages instead of reaching its OOM.
const swapEnvGib = (value: string | undefined): number | undefined => {
    const gib = Number(/^(\d+)g$/u.exec(value?.trim() ?? "")?.[1] ?? Number.NaN);
    return Number.isSafeInteger(gib) && gib >= 1 ? gib : undefined;
};

const overrideGib = (text: string | undefined): number | undefined => {
    if (text === undefined) {
        return undefined;
    }
    try {
        return WorkloadBoundsOverrideSchema.safeParse(JSON.parse(text)).data?.swapGib;
    } catch {
        // a file ic was still writing, or one nobody should have written, is no bound; the env and the default stand.
        return undefined;
    }
};

/** The workload leaf's swap bound in whole GiB: the override file, else ic's env var, else the run contract's share of the cap. */
const workloadSwapGib = (inputs: WorkloadBoundsInputs): number =>
    overrideGib(inputs.override) ?? swapEnvGib(inputs.swapEnv) ?? defaultSandboxSwapGib((inputs.capBytes ?? inputs.machineBytes ?? GIB) / GIB);

/** The three bounds by file, as each reads back: a wall below the cap (none without one), the swap, no group kill. */
export const workloadBounds = (inputs: WorkloadBoundsInputs): readonly LeafSetting[] => [
    { file: "memory.max", value: inputs.capBytes === undefined ? "max" : String(workloadMemoryMax(inputs.capBytes)) },
    { file: "memory.swap.max", value: String(workloadSwapGib(inputs) * GIB) },
    // 0: the kernel kills the process it scores worst, never every process in the leaf with it, which would take the
    // owner's dev server and every other conversation's build down with one runaway.
    { file: "memory.oom.group", value: "0" },
];

const capOf = (text: string | undefined): number | undefined => {
    const bytes = cgroupNumber(text);
    return bytes !== undefined && Number.isSafeInteger(bytes) && bytes > 0 ? bytes : undefined;
};

const machineBytesOf = (meminfo: string | undefined): number | undefined => {
    const kib = Number(/^MemTotal:\s+(\d+) kB$/mu.exec(meminfo ?? "")?.[1] ?? Number.NaN);
    return Number.isFinite(kib) && kib > 0 ? kib * 1024 : undefined;
};

/** One pass over the workload leaf. `root` holds both leaves. */
export const checkWorkloadLeaf = async (root: string, swapEnv: string | undefined, io: CgroupFiles): Promise<LeafCheck> => {
    const [cap, meminfo, override] = await Promise.all([io.read(`${root}/memory.max`), io.read("/proc/meminfo"), io.read(WORKLOAD_BOUNDS_OVERRIDE)]);
    const bounds = workloadBounds({ capBytes: capOf(cap), machineBytes: machineBytesOf(meminfo), swapEnv, override });
    const checked = await checkLeaf(`${root}/workload`, bounds, io);
    // The same bounds on its halves, where it has them: what sizes itself from its own cgroup reads the half it runs in.
    // The parent's are the ones that decide, so only theirs are said.
    const sizes = bounds.filter(({ file }) => file !== "memory.oom.group");
    // And on the helpers beside it (workload-class.ts), so that one of theirs that runs away meets a wall below the cap too.
    await Promise.all(["workload/own", "workload/agents", "helpers"].map((part) => checkLeaf(`${root}/${part}`, sizes, io)));
    return checked;
};

/** One pass over the limits on how many processes the workload may run (limits/process-limits.ts). */
const checkProcessLimits = async (root: string, io: CgroupFiles): Promise<LeafCheck> => checkLeaf(root, await processLimitSettings(root, io.read), io);

/* THE DAEMON IN ITS OWN LEAF IS NETD'S TO KEEP. The entrypoint puts the shell it execs netd from into the daemon leaf,
   and netd's child, this daemon, is born there. Observed live on 2026-11-05: the daemon (pid 64) in `workload` instead,
   under the bounds above and beside the runaway, swapping with it, because netd's stray sweep had moved it out before
   it knew the new pid. netd closes that race and, every tick, moves the daemon it supervises back in wherever it finds
   it, saying so once per daemon in its own log (netd cgroup.blood `due` and `keep_in`). The daemon moves nothing itself: a
   second mover was a second set of rules for which daemon is netd's, and a second line for the same move. A daemon
   outside its leaf keeps nothing until netd has put it back (the entrypoint bounded both leaves as the container
   started), and one an agent started from its shell, which belongs in `workload`, never keeps anything. */

interface DaemonCgroupKeeper {
    readonly stop: () => void;
}

// The cgroup2 mount's options (`ro,nosuid,…`) as /proc/mounts lists them, or undefined where none is at the root.
const cgroupMountOptions = (mounts: string): string | undefined =>
    mounts
        .split("\n")
        .map((line) => line.split(" "))
        .find((fields) => fields[1] === CGROUP_ROOT && fields[2] === "cgroup2")?.[3];

// Told after each pass over the cgroups: a reader of what they count that need not keep a clock of its own.
const afterPass = new Set<() => void>();

/** Calls `listener` after each minute's pass; answers the unsubscriber. */
export const onCgroupPass = (listener: () => void): (() => void) => {
    afterPass.add(listener);
    return () => afterPass.delete(listener);
};

/** Keeps the daemon's leaf as the entrypoint meant it, and the workload leaf beside it bounded, from inside the daemon
 * leaf: at boot and every minute, said once per file each way (once per bound a reshape sets).
 * `container` is whether this daemon runs as a sandbox's container: there a container with no daemon leaf at all is said
 * once, since nothing then keeps the heap out of swap (a compose sandbox's read-only cgroup filesystem, 2026-10-27);
 * a local daemon, and a daemon in `workload` beside a daemon leaf (netd's own, until netd moves it back, or a guest an
 * agent started), have none to keep and say nothing. */
export const startDaemonCgroupKeeper = (
    logger: Pick<Logger, "warn" | "info">,
    options: {
        readonly io?: CgroupFiles;
        readonly container?: boolean;
    } = {},
): DaemonCgroupKeeper => {
    const io = options.io ?? files;
    const swapEnv = process.env[SWAP_ENV];
    // Said once a daemon life per file and outcome: a leaf something keeps resetting would otherwise say it every minute.
    const said = new Set<string>();
    const once = (key: string, say: () => void): void => {
        if (!said.has(key)) {
            said.add(key);
            say();
        }
    };
    const pass = async (): Promise<void> => {
        const leaf = daemonLeafOf((await io.read("/proc/self/cgroup")) ?? "");
        if (leaf === undefined) {
            if (options.container === true && !said.has("no-leaf") && (await io.read(`${CGROUP_ROOT}/daemon/cgroup.procs`)) === undefined) {
                const mount = cgroupMountOptions((await io.read("/proc/mounts")) ?? "");
                once("no-leaf", () => {
                    logger.warn(
                        { mount: mount ?? "none" },
                        "daemon cgroup: this container has no daemon leaf, so nothing keeps the daemon's heap out of swap and the first requests after a long idle can wait while it pages back in",
                    );
                });
            }
            return;
        }
        const check = await checkDaemonLeaf(leaf, io);
        for (const { file, was, now } of check.restored) {
            once(`restored:${file}`, () => {
                logger.warn({ leaf, file, was, now }, "daemon cgroup: a setting the entrypoint makes was not in place, restored it");
            });
        }
        for (const { file, reason } of check.refused) {
            once(`refused:${file}`, () => {
                logger.warn({ leaf, file, reason }, "daemon cgroup: a setting the entrypoint makes is not in place, and writing it was refused");
            });
        }
        if (check.missing.includes(PROTECTION)) {
            once("missing", () => {
                logger.warn({ leaf }, "daemon cgroup: the leaf has no memory controller, so nothing keeps the daemon's heap out of swap");
            });
        }
        const root = leaf.slice(0, leaf.lastIndexOf("/"));
        await keepWorkload(root);
        await keepProcessLimits(root);
        for (const listener of afterPass) {
            listener();
        }
    };
    // Said once per bound and value: a live reshape that changes the swap is a line of its own, a bound something keeps
    // resetting to the same wrong value is one line, not sixty an hour.
    const keepWorkload = async (root: string): Promise<void> => {
        const leaf = `${root}/workload`;
        const check = await checkWorkloadLeaf(root, swapEnv, io);
        for (const { file, was, now } of check.restored) {
            once(`workload:${file}:${now}`, () => {
                logger.info({ leaf, file, was, now }, "workload cgroup: a bound every agent process is held to was not as the sandbox's size asks, set it");
            });
        }
        for (const { file, reason } of check.refused) {
            once(`workload-refused:${file}`, () => {
                logger.warn({ leaf, file, reason }, "workload cgroup: a bound every agent process is held to is not in place, and writing it was refused");
            });
        }
        // Only where the leaf itself is there: one the entrypoint never made has nothing in it to bound.
        if (check.missing.includes("memory.swap.max") && !said.has("workload-missing") && (await io.read(`${leaf}/cgroup.procs`)) !== undefined) {
            once("workload-missing", () => {
                logger.warn({ leaf }, "workload cgroup: the leaf has no swap bound to keep, so a runaway agent process can page the whole machine");
            });
        }
    };
    const keepProcessLimits = async (root: string): Promise<void> => {
        const check = await checkProcessLimits(root, io);
        for (const { file, was, now } of check.restored) {
            once(`processes:${file}:${now}`, () => {
                logger.info({ file: `${root}/${file}`, was, now }, "workload cgroup: the number of processes the sandbox's work may run was not limited as its size asks, set it");
            });
        }
        for (const { file, reason } of check.refused) {
            once(`processes-refused:${file}`, () => {
                logger.warn(
                    { file: `${root}/${file}`, reason },
                    "workload cgroup: the number of processes the sandbox's work may run is not limited, and writing the limit was refused; a fork loop can take every process the daemon needs",
                );
            });
        }
    };
    // a pass that cannot read its own cgroup has nothing to keep; the next one tries again.
    const run = (): void => void pass().catch(() => undefined);
    run();
    // allow(product-polling): cgroupfs announces no change to these files (only cgroup.events and memory.events notify), and a root enables controllers late.
    const timer = setInterval(run, 60_000);
    timer.unref();
    return { stop: () => clearInterval(timer) };
};
