import type { ScannedProcess } from "../process-scan.js";
import { largestHolder, type LimitMeeting, startLimitWatch } from "./limit-watch.js";

// Which limit a refusal met and who held the most of it, off a cgroup tree in memory: the kernels that count a refusal where
// the process was and the ones that count it at the limit, a container's that nobody announces, and how often it is said.

const process = (over: Partial<ScannedProcess>): ScannedProcess => ({
    pid: 1,
    comm: "x",
    ppid: 1,
    pgrp: 1,
    owner: undefined,
    role: "other",
    program: undefined,
    ...over,
});

const tree = (over: Record<string, string> = {}) => {
    const files = new Map<string, string>();
    for (const [dir, running, allowed] of [
        ["workload/agents", 50, 100],
        ["workload/own", 10, undefined],
        ["workload", 60, 200],
        ["docker", 0, 100],
    ] as const) {
        files.set(`/c/${dir}/pids.events`, "max 0\n");
        files.set(`/c/${dir}/pids.current`, `${String(running)}\n`);
        files.set(`/c/${dir}/pids.max`, `${allowed === undefined ? "max" : String(allowed)}\n`);
    }
    for (const [file, value] of Object.entries(over)) {
        files.set(`/c/${file}`, `${value}\n`);
    }
    return files;
};

const watching = async (files: Map<string, string>, scanned: readonly ScannedProcess[] = []) => {
    const told: LimitMeeting[] = [];
    const clock = { now: 1_000_000, scans: 0 };
    const armed = new Map<string, () => void>();
    const watch = startLimitWatch({
        root: "/c",
        read: async (path) => files.get(path),
        scan: async () => {
            clock.scans += 1;
            return scanned;
        },
        now: () => clock.now,
        settleMs: 0,
        watchFile: (path, changed) => {
            armed.set(path, changed);
            return () => armed.delete(path);
        },
        tell: async (meeting) => void told.push(meeting),
        logger: { warn: () => undefined },
    });
    await watch.look();
    return { told, clock, armed, watch };
};

// Where the process was, or at the limit it met.
test.each(["workload/agents", "workload"])("a refusal counted in %s names the agents' share and the command that holds it", async (counter) => {
    const files = tree();
    const { told, armed, watch } = await watching(files, [
        process({ pid: 2, owner: "conv-a", runDir: "/tmp/run-a", argv: "bash loop.sh", threads: 80, jobId: "job-1" }),
        process({ pid: 3, owner: "conv-b", runDir: "/tmp/run-b", argv: "tsc", threads: 11 }),
    ]);
    expect(told).toEqual([]);
    files.set(`/c/${counter}/pids.events`, "max 3\n");
    files.set("/c/workload/agents/pids.current", "98\n");
    armed.get(`/c/${counter}/pids.events`)?.();
    await Bun.sleep(5);
    await watch.look();
    expect(told).toEqual([
        {
            part: "agents",
            running: 98,
            allowed: 100,
            holder: { owner: "conv-a", ofOwner: 80, ofCommand: 80, jobId: "job-1", runDir: "/tmp/run-a", argv: "bash loop.sh" },
        },
    ]);
    watch.stop();
    expect(armed.size).toBe(0);
});

test("a refusal among the owner's own processes is the whole workload's limit, not the agents'", async () => {
    const files = tree({ "workload/pids.current": "199" });
    const { told, watch } = await watching(files);
    files.set("/c/workload/own/pids.events", "max 1\n");
    await watch.look();
    expect(told.map(({ part }) => part)).toEqual(["workload"]);
    watch.stop();
});

test("only what the limit counts is counted, not the engine's or the daemon's own, which no conversation started either", async () => {
    const files = tree({ "workload/agents/cgroup.procs": "4\n5" });
    const { told, watch } = await watching(files, [
        process({ pid: 2, argv: "dockerd", threads: 90 }),
        process({ pid: 3, owner: "conv-a", argv: "claude", threads: 85 }),
        process({ pid: 4, argv: "sleep 600", threads: 70 }),
        process({ pid: 5, owner: "conv-a", argv: "tsc", threads: 20 }),
    ]);
    files.set("/c/workload/agents/pids.current", "100\n");
    await watch.look();
    expect(told[0]?.holder).toMatchObject({ owner: undefined, ofOwner: 70, ofCommand: 70, argv: "sleep 600" });
    watch.stop();
});

test("containers at their limit are found by the minute's look, which counts no process of theirs", async () => {
    const files = tree();
    const { told, clock, watch } = await watching(files);
    files.set("/c/docker/pids.current", "100\n");
    await watch.look();
    expect(told).toEqual([{ part: "engine", running: 100, allowed: 100, holder: undefined }]);
    expect(clock.scans).toBe(0);
    watch.stop();
});

test("a loop that goes on being refused is counted once a minute at most and said again only ten minutes on", async () => {
    const files = tree({ "workload/agents/pids.current": "100" });
    const { told, clock, watch } = await watching(files, [process({ owner: "conv-a", threads: 90 })]);
    expect(told).toHaveLength(1);
    for (let second = 1; second <= 12 * 60; second += 1) {
        files.set("/c/workload/agents/pids.events", `max ${String(second)}\n`);
        clock.now += 1_000;
        await watch.look();
    }
    expect(told).toHaveLength(2);
    expect(clock.scans).toBeLessThanOrEqual(13);
    watch.stop();
});

test("a host that counts no processes has nothing to look at", async () => {
    const { told, clock, watch } = await watching(new Map());
    await watch.look();
    expect(told).toEqual([]);
    expect(clock.scans).toBe(0);
    watch.stop();
});

test("the holder is the conversation running the most threads, and the command that runs the most of those", () => {
    const holder = largestHolder([
        process({ pid: 2, owner: "conv-a", runDir: "/tmp/one", threads: 3, argv: "node a" }),
        process({ pid: 3, owner: "conv-a", runDir: "/tmp/two", threads: 40, argv: "node b" }),
        process({ pid: 4, owner: "conv-a", runDir: "/tmp/two", threads: 1, argv: "sh" }),
        process({ pid: 5, owner: "conv-b", threads: 30, argv: "chrome" }),
        // Whose its parent is, where its own stamp is gone.
        process({ pid: 6, inherited: { owner: "conv-b" }, threads: 20, argv: "chrome" }),
    ]);
    expect(holder).toEqual({ owner: "conv-b", ofOwner: 50, ofCommand: 50, jobId: undefined, runDir: undefined, argv: "chrome" });
    expect(largestHolder([])).toBeUndefined();
});
