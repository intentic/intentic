import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { busyBetween, calmVerdict, cargoParallelism, type CpuLook, idlestCpus, parseArgs, parseProcStat, waitForIdle } from "./heavy-launch.cjs";

const GIB = 1024 ** 3;
// A look at the CPUs: `busy` of 16 cores busy, `own` of them this sandbox's.
const look = (busy: number, own?: number): CpuLook => ({ busy, count: 16, own, perCpu: Array.from({ length: 16 }, (_, cpu) => ({ cpu, busy: busy / 16 })) });

describe("cargo's jobs", () => {
    let home: string;
    beforeEach(async () => {
        home = await mkdtemp(join(tmpdir(), "heavy-launch-"));
    });
    afterEach(async () => {
        await rm(home, { recursive: true, force: true });
    });
    const chosen = (args: string[], over: Partial<Parameters<typeof cargoParallelism>[0]> = {}) =>
        cargoParallelism({ args, env: { HOME: home }, cwd: home, cores: 16, slots: 2, look: look(0), roomBytes: undefined, ...over })?.set;

    test.each([
        ["its share of the cores the slots split", {}, "8"],
        ["every core when the slot is the only one", { slots: 1 }, "16"],
        ["what its memory fits at a job's worth each", { roomBytes: 3.5 * GIB }, "3"],
        ["the idle cores when others are busy", { look: look(10) }, "6"],
        ["never under half its share", { look: look(16) }, "4"],
        ["never under one", { roomBytes: 0.2 * GIB }, "1"],
    ])("are %s", (_what, over, jobs) => {
        expect(chosen(["build"], over)).toEqual({ CARGO_BUILD_JOBS: jobs });
        expect(chosen(["+nightly", "test", "-p", "engine"], over)).toEqual({ CARGO_BUILD_JOBS: jobs, RUST_TEST_THREADS: jobs });
    });

    test("the command's own flags, its environment and the project's cargo config always win", async () => {
        expect(chosen(["build", "-j", "2"])).toBeUndefined();
        expect(chosen(["test", "-j2"])).toEqual({ RUST_TEST_THREADS: "8" });
        expect(chosen(["test", "--jobs=3", "--", "--test-threads=1"])).toBeUndefined();
        expect(chosen(["test"], { env: { HOME: home, CARGO_BUILD_JOBS: "4", RUST_TEST_THREADS: "2" } })).toBeUndefined();
        expect(chosen(["test", "--", "--test-threads", "1"])).toEqual({ CARGO_BUILD_JOBS: "8" });
        await mkdir(join(home, ".cargo"));
        await writeFile(join(home, ".cargo", "config.toml"), "[build]\njobs = 4\n");
        expect(chosen(["build"], { env: { HOME: "/nonexistent" }, cwd: join(home, "crates", "engine") })).toBeUndefined();
    });
});

test("two looks at /proc/stat say how many cores were busy between them, and which were idlest", () => {
    const stat = (perCpu: [busy: number, idle: number][]) =>
        parseProcStat(["cpu  0 0 0 0 0 0 0 0", ...perCpu.map(([busy, idle], cpu) => `cpu${cpu} ${busy} 0 0 ${idle} 0 0 0 0 0 0`), "intr 1 2 3"].join("\n"));
    const between = busyBetween(stat([[100, 100], [100, 100], [100, 100]]), stat([[200, 100], [150, 150], [100, 200]]));
    expect(between).toEqual({ count: 3, busy: 1.5, perCpu: [{ cpu: 0, busy: 1 }, { cpu: 1, busy: 0.5 }, { cpu: 2, busy: 0 }] });
    expect(idlestCpus(between, 2, new Set([0, 1, 2]))).toEqual([1, 2]);
    expect(idlestCpus(between, 2, new Set([0, 1]))).toEqual([0, 1]);
});

describe("a wait for idle cores", () => {
    let said: string[];
    beforeEach(() => {
        said = [];
        jest.spyOn(process.stderr, "write").mockImplementation((line) => said.push(String(line)) > 0);
    });
    afterEach(() => {
        jest.restoreAllMocks();
    });
    // A clock only a pause moves, and looks taken in turn, the last one repeating.
    const wait = (need: number, looks: CpuLook[], over: Partial<Parameters<typeof waitForIdle>[0]> = {}) => {
        let clock = 0;
        const last = looks.at(-1) ?? look(0);
        return waitForIdle({
            need,
            ceilingSeconds: 600,
            prefix: "quiet",
            why: "",
            look: async () => looks.shift() ?? last,
            now: () => clock,
            pause: async (ms) => void (clock += ms),
            ...over,
        });
    };

    test("ends the moment they are idle, saying so while it waits", async () => {
        expect(await wait(8, [look(15), look(14), look(4)])).toMatchObject({ calm: true, waitedMs: 2000 });
        expect(said).toEqual([expect.stringContaining("waiting for 8 idle cores: 15.0 of 16 cores busy")]);
    });

    // (2026-11-24) A quiet run counted down to its 10-minute ceiling whatever the load did, then ran NOT calm anyway.
    test("gives up on a load that stops easing, waits out one that keeps easing, and never past its ceiling", async () => {
        expect(await wait(8, [look(15)])).toMatchObject({ calm: false, stopped: "stuck", waitedMs: 30_000 });
        expect(await wait(8, Array.from({ length: 8 }, (_, step) => look(15 - step)).concat(look(8)), { stuckMs: 1500 })).toMatchObject({ calm: true });
        expect(await wait(8, Array.from({ length: 20 }, (_, step) => look(15 - step / 20)), { ceilingSeconds: 5 })).toMatchObject({ calm: false, stopped: "ceiling" });
    });

    test("counts only the load outside this sandbox for a quiet run, and every busy core where its own share is unknown", async () => {
        const outside = { outside: true };
        expect(await wait(12, [look(15, 12)], outside)).toMatchObject({ calm: true, waitedMs: 0 });
        expect(await wait(12, [look(10, 1)], outside)).toMatchObject({ calm: false });
        expect(await wait(12, [look(15)], outside)).toMatchObject({ calm: false });
    });
});

test("a verdict is calm, how long that took, or why it went on not calm", () => {
    expect(calmVerdict({ calm: true, look: look(2), waitedMs: 300 }, true)).toBe("calm");
    expect(calmVerdict({ calm: true, look: look(2), waitedMs: 42_000 }, true)).toBe("calm after 42s");
    // Rounded once: never 9m60s.
    expect(calmVerdict({ calm: false, look: look(10, 1), waitedMs: 599_600, stopped: "stuck" }, true)).toBe(
        "NOT calm (9.0 of 16 cores busy outside this sandbox (1.0 in it), not easing after 10m00s of waiting)",
    );
});

test("its flags come before `--`, and the command after it is untouched", () => {
    expect(parseArgs(["--calm-first", "--idle", "0"])).toMatchObject({ calmFirst: true, idle: 0 });
    expect(parseArgs(["--parallel", "cargo", "--slots", "2", "--cpus", "4", "--pin", "--quiet", "--label", "x", "--", "cargo", "--calm-first", "-j"])).toMatchObject({
        command: ["cargo", "--calm-first", "-j"],
        parallel: "cargo",
        slots: 2,
        cpus: 4,
        pin: true,
        quiet: true,
        calmFirst: false,
        label: "x",
    });
});
