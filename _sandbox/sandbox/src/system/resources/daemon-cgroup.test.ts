import { advanceTimersByTimeAsync, stubEnv, unstubAllEnvs } from "@intentic/testing/bun";
import {
    checkDaemonLeaf,
    checkWorkloadLeaf,
    type CgroupFiles,
    daemonLeafOf,
    startDaemonCgroupKeeper,
    workloadBounds,
    workloadLeafOf,
} from "./daemon-cgroup.js";
import { SWAP_ENV, WORKLOAD_BOUNDS_OVERRIDE } from "./memory-records.js";

// A cgroup filesystem in a map: a missing key is a file this kernel lacks, a `refuse` entry a write the kernel turns down.
const fakeFiles = (texts: Record<string, string>, refuse: ReadonlySet<string> = new Set()) => {
    const writes: [string, string][] = [];
    const io: CgroupFiles = {
        read: async (path) => texts[path],
        write: async (path, value) => {
            if (refuse.has(path)) { throw new Error("EBUSY"); }
            writes.push([path, value]);
            texts[path] = `${value}\n`;
        },
    };
    return { io, writes };
};

const LEAF = "/sys/fs/cgroup/daemon";

test("only the entrypoint's daemon leaf is the daemon's to keep", () => {
    expect(daemonLeafOf("0::/daemon\n")).toBe(LEAF);
    expect(daemonLeafOf("0::/docker/abc/daemon\n")).toBe("/sys/fs/cgroup/docker/abc/daemon");
    expect(daemonLeafOf("0::/workload\n")).toBeUndefined();
    expect(daemonLeafOf("0::/daemons\n")).toBeUndefined();
    expect(daemonLeafOf("12:cpu:/daemon\n")).toBeUndefined();
});

// 2026-10-13: a day's run with the leaf at the kernel's defaults, 559 MiB of the daemon's heap in swap.
test("a leaf at the kernel's defaults gets the entrypoint's settings back, and one already right is left alone", async () => {
    const { io, writes } = fakeFiles({ [`${LEAF}/memory.swap.max`]: "max\n", [`${LEAF}/cpu.weight`]: "100\n", [`${LEAF}/io.weight`]: "default 1000\n8:0 200\n" });
    const check = await checkDaemonLeaf(LEAF, io);
    expect(check.restored).toEqual([{ file: "memory.swap.max", was: "max", now: "0" }, { file: "cpu.weight", was: "100", now: "1000" }]);
    expect(writes).toEqual([[`${LEAF}/memory.swap.max`, "0"], [`${LEAF}/cpu.weight`, "1000"]]);
    expect((await checkDaemonLeaf(LEAF, io)).restored).toEqual([]);
});

test("a write the kernel refuses and a controller the leaf lacks are reported, never thrown", async () => {
    const { io } = fakeFiles({ [`${LEAF}/cpu.weight`]: "100\n" }, new Set([`${LEAF}/cpu.weight`]));
    expect(await checkDaemonLeaf(LEAF, io)).toEqual({
        restored: [],
        refused: [{ file: "cpu.weight", reason: "EBUSY" }],
        missing: ["memory.swap.max", "io.weight"],
    });
});

// 2026-10-27: a compose sandbox's cgroup filesystem was read-only, the entrypoint made no leaf, and the daemon said nothing.
const COMPOSE_MOUNTS = "proc /proc proc rw,nosuid 0 0\ncgroup /sys/fs/cgroup cgroup2 ro,nosuid,nodev,noexec,relatime,nsdelegate 0 0\n";

/* THE WORKLOAD LEAF'S BOUNDS (2026-11-05): a runaway grew to 17.6 GB resident and 33 GB of swap in a leaf bounded by
   neither, and the daemon it froze sat in that same leaf. */
const GIB = 1024 ** 3;
const ROOT = "/sys/fs/cgroup";
const WORKLOAD = `${ROOT}/workload`;

test("the workload leaf sits beside the daemon's, whichever of the two a process is in", () => {
    expect(workloadLeafOf("0::/daemon\n")).toBe(WORKLOAD);
    expect(workloadLeafOf("0::/workload\n")).toBe(WORKLOAD);
    expect(workloadLeafOf("0::/docker/abc/daemon\n")).toBe("/sys/fs/cgroup/docker/abc/workload");
    // The workload's two halves, which an image that limits processes makes.
    expect(workloadLeafOf("0::/workload/own\n")).toBe(WORKLOAD);
    expect(workloadLeafOf("0::/docker/abc/workload/agents\n")).toBe("/sys/fs/cgroup/docker/abc/workload");
    expect(workloadLeafOf("0::/helpers\n")).toBe(WORKLOAD);
    expect(workloadLeafOf("0::/\n")).toBeUndefined();
    expect(workloadLeafOf("0::/workload/nested\n")).toBeUndefined();
});

describe("the workload leaf's bounds", () => {
    const bounds = (inputs: Partial<Parameters<typeof workloadBounds>[0]>) =>
        Object.fromEntries(workloadBounds({ capBytes: undefined, machineBytes: undefined, swapEnv: undefined, override: undefined, ...inputs }).map(({ file, value }) => [file, value]));

    test("the incident's 18 GiB box: a wall 3.5 GiB under the cap, 4 GiB of swap, and no group kill", () => {
        expect(bounds({ capBytes: 18 * GIB })).toEqual({ "memory.max": String(14.5 * GIB), "memory.swap.max": String(4 * GIB), "memory.oom.group": "0" });
    });

    test("the swap ic wrote on a live reshape wins over the one it set on the container, which wins over the default", () => {
        expect(bounds({ capBytes: 16 * GIB, swapEnv: "2g" })["memory.swap.max"]).toBe(String(2 * GIB));
        expect(bounds({ capBytes: 16 * GIB, swapEnv: "2g", override: '{"swapGib": 6}' })["memory.swap.max"]).toBe(String(6 * GIB));
        // Neither is ever zero, and a torn file or a word for a size is no bound at all.
        expect(bounds({ capBytes: 16 * GIB, swapEnv: "0g", override: '{"swapGib": 0}' })["memory.swap.max"]).toBe(String(4 * GIB));
        expect(bounds({ capBytes: 16 * GIB, swapEnv: "lots", override: '{"swapG' })["memory.swap.max"]).toBe(String(4 * GIB));
    });

    test("a sandbox with no cap has no wall, and the machine's memory sizes its swap", () => {
        expect(bounds({ machineBytes: 8 * GIB })).toEqual({ "memory.max": "max", "memory.swap.max": String(2 * GIB), "memory.oom.group": "0" });
    });

    test("a pass writes only what differs, and reads the cap, the machine and the override fresh", async () => {
        const { io, writes } = fakeFiles({
            [`${ROOT}/memory.max`]: `${16 * GIB}\n`,
            "/proc/meminfo": "MemTotal:       20479632 kB\n",
            [`${WORKLOAD}/memory.max`]: "max\n",
            [`${WORKLOAD}/memory.swap.max`]: "max\n",
            [`${WORKLOAD}/memory.oom.group`]: "0\n",
            [`${ROOT}/helpers/memory.max`]: "max\n",
        });
        const check = await checkWorkloadLeaf(ROOT, undefined, io);
        expect(check.restored).toEqual([
            { file: "memory.max", was: "max", now: String(12.5 * GIB) },
            { file: "memory.swap.max", was: "max", now: String(4 * GIB) },
        ]);
        expect(writes).toEqual([
            [`${WORKLOAD}/memory.max`, String(12.5 * GIB)],
            [`${WORKLOAD}/memory.swap.max`, String(4 * GIB)],
            [`${ROOT}/helpers/memory.max`, String(12.5 * GIB)],
        ]);
        expect((await checkWorkloadLeaf(ROOT, undefined, io)).restored).toEqual([]);
    });
});

describe("the keeper", () => {
    const MINUTE = 60_000;
    beforeEach(() => {
        jest.useFakeTimers();
        stubEnv(SWAP_ENV, undefined);
    });
    afterEach(() => {
        jest.useRealTimers();
        unstubAllEnvs();
    });

    // The keeper over a fake cgroup, its first pass done; each later one is a minute on.
    const keep = async (texts: Record<string, string>, { refuse, container = true }: { readonly refuse?: ReadonlySet<string>; readonly container?: boolean } = {}) => {
        const { io, writes } = fakeFiles(texts, refuse);
        const said: { level: "warn" | "info"; fields: unknown }[] = [];
        const keeper = startDaemonCgroupKeeper(
            { warn: (fields: unknown) => void said.push({ level: "warn", fields }), info: (fields: unknown) => void said.push({ level: "info", fields }) },
            { io, container },
        );
        await advanceTimersByTimeAsync(0);
        const saidAt = (level: "warn" | "info") => said.filter((line) => line.level === level).map((line) => line.fields);
        return { writes, texts, saidAt, pass: () => advanceTimersByTimeAsync(MINUTE), stop: keeper.stop };
    };
    const leaves = (self: string) =>
        ({
            "/proc/self/cgroup": `0::${self}\n`,
            [`${ROOT}/memory.max`]: `${18 * GIB}\n`,
            [`${LEAF}/memory.swap.max`]: "0\n",
            [`${LEAF}/cpu.weight`]: "1000\n",
            [`${LEAF}/cgroup.procs`]: "7\n",
            [`${WORKLOAD}/cgroup.procs`]: "64\n",
            [`${WORKLOAD}/memory.max`]: "max\n",
            [`${WORKLOAD}/memory.swap.max`]: "max\n",
            [`${WORKLOAD}/memory.oom.group`]: "0\n",
        }) satisfies Record<string, string>;

    test("puts the daemon's swap bound back each minute, and says so once a daemon life", async () => {
        const run = await keep({ "/proc/self/cgroup": "0::/daemon\n", [`${LEAF}/memory.swap.max`]: "max\n", [`${LEAF}/cpu.weight`]: "1000\n" });
        run.texts[`${LEAF}/memory.swap.max`] = "max\n";
        await run.pass();
        run.stop();
        expect(run.texts[`${LEAF}/memory.swap.max`]).toBe("0\n");
        expect(run.saidAt("warn")).toEqual([{ leaf: LEAF, file: "memory.swap.max", was: "max", now: "0" }]);
    });

    test("a container with no daemon leaf is said once, with the mount that kept it from one; a local daemon and a guest say nothing", async () => {
        const bare = { "/proc/self/cgroup": "0::/\n", "/proc/mounts": COMPOSE_MOUNTS };
        const run = await keep({ ...bare });
        await run.pass();
        run.stop();
        expect(run.saidAt("warn")).toEqual([{ mount: "ro,nosuid,nodev,noexec,relatime,nsdelegate" }]);
        const local = await keep({ ...bare }, { container: false });
        const guest = await keep({ "/proc/self/cgroup": "0::/workload\n", "/sys/fs/cgroup/daemon/cgroup.procs": "9\n" });
        local.stop();
        guest.stop();
        expect([...local.saidAt("warn"), ...guest.saidAt("warn")]).toEqual([]);
    });

    // Observed live on 2026-11-05: the daemon (pid 64) in `workload`, beside the runaway and under its bounds. netd moves
    // it back and says so (netd cgroup.blood `keep_in`); the daemon is no second mover, and says nothing of its own.
    test("a daemon found in the workload leaf moves nothing and says nothing, and keeps both leaves once netd puts it back", async () => {
        const run = await keep(leaves("/workload"));
        expect([run.writes, run.saidAt("warn"), run.saidAt("info")]).toEqual([[], [], []]);
        // netd's tick: the daemon is in its own leaf again, and the next pass keeps the workload leaf's bounds.
        run.texts["/proc/self/cgroup"] = "0::/daemon\n";
        await run.pass();
        run.stop();
        expect(run.writes).toEqual([[`${WORKLOAD}/memory.max`, String(14.5 * GIB)], [`${WORKLOAD}/memory.swap.max`, String(4 * GIB)]]);
    });

    test("each bound a live reshape sets is said once, and a bound reset to the same wrong value is not said again", async () => {
        const run = await keep(leaves("/daemon"));
        const boot = [
            { leaf: WORKLOAD, file: "memory.max", was: "max", now: String(14.5 * GIB) },
            { leaf: WORKLOAD, file: "memory.swap.max", was: "max", now: String(4 * GIB) },
        ];
        expect(run.saidAt("info")).toEqual(boot);
        // Something resets the swap: put back, not said a second time.
        run.texts[`${WORKLOAD}/memory.swap.max`] = "max\n";
        await run.pass();
        expect(run.texts[`${WORKLOAD}/memory.swap.max`]).toBe(`${4 * GIB}\n`);
        expect(run.saidAt("info")).toEqual(boot);
        // ic reshapes it live to 6 GiB: a new bound, a line of its own.
        run.texts[WORKLOAD_BOUNDS_OVERRIDE] = '{"swapGib": 6}\n';
        await run.pass();
        run.stop();
        expect(run.saidAt("info")).toEqual([...boot, { leaf: WORKLOAD, file: "memory.swap.max", was: String(4 * GIB), now: String(6 * GIB) }]);
    });

    test("a swap bound the leaf refuses is said once as a warning", async () => {
        const run = await keep(leaves("/daemon"), { refuse: new Set([`${WORKLOAD}/memory.swap.max`]) });
        await run.pass();
        run.stop();
        expect(run.saidAt("warn")).toEqual([{ leaf: WORKLOAD, file: "memory.swap.max", reason: "EBUSY" }]);
    });

    // An image older than the workload's halves, under this daemon: one leaf, limited as a whole.
    const counted = {
        [`${ROOT}/cgroup.controllers`]: "cpu io memory pids\n",
        [`${ROOT}/cgroup.subtree_control`]: "cpu io memory\n",
        [`${ROOT}/pids.max`]: "309356\n",
        [`${WORKLOAD}/pids.max`]: "max\n",
        "/proc/cpuinfo": "processor\t: 0\n\nprocessor\t: 1\n",
    };

    test("limits how many processes the workload runs, telling the root to count them first", async () => {
        const run = await keep({ ...leaves("/daemon"), ...counted });
        run.stop();
        expect(run.writes.slice(2)).toEqual([[`${ROOT}/cgroup.subtree_control`, "+pids"], [`${WORKLOAD}/pids.max`, "8192"]]);
    });

    test("limits the agents' half and nested containers too, and bounds both halves' memory as the whole's", async () => {
        const run = await keep({
            ...leaves("/daemon"),
            ...counted,
            [`${ROOT}/cgroup.subtree_control`]: "cpu io memory pids\n",
            [`${ROOT}/docker/cgroup.procs`]: "",
            [`${ROOT}/docker/pids.max`]: "max\n",
            [`${WORKLOAD}/cgroup.subtree_control`]: "memory pids\n",
            [`${WORKLOAD}/agents/cgroup.procs`]: "",
            [`${WORKLOAD}/agents/pids.max`]: "max\n",
            [`${WORKLOAD}/agents/memory.max`]: "max\n",
            [`${WORKLOAD}/own/memory.max`]: "max\n",
        });
        run.stop();
        expect(run.texts[`${WORKLOAD}/pids.max`]).toBe("8192\n");
        expect(run.texts[`${WORKLOAD}/agents/pids.max`]).toBe("6144\n");
        expect(run.texts[`${ROOT}/docker/pids.max`]).toBe("8192\n");
        expect(run.texts[`${WORKLOAD}/agents/memory.max`]).toBe(`${14.5 * GIB}\n`);
        expect(run.texts[`${WORKLOAD}/own/memory.max`]).toBe(`${14.5 * GIB}\n`);
    });

    test("limits nothing where no cgroup can count processes, and says so once where the limit is refused", async () => {
        const without = await keep({ ...leaves("/daemon"), ...counted, [`${ROOT}/cgroup.controllers`]: "cpu io memory\n" });
        without.stop();
        expect(without.texts[`${WORKLOAD}/pids.max`]).toBe("max\n");
        const refused = await keep({ ...leaves("/daemon"), ...counted }, { refuse: new Set([`${WORKLOAD}/pids.max`]) });
        await refused.pass();
        refused.stop();
        expect(refused.saidAt("warn")).toEqual([{ file: `${WORKLOAD}/pids.max`, reason: "EBUSY" }]);
    });
});
