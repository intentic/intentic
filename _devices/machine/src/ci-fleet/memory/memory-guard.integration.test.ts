import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { type CiRunner, CiRunnerSchema } from "@intentic/sandbox-contract/schemas/ci-fleet";
import { join } from "node:path";
import { runProcess } from "../../sync/exec.js";
import { exec, fakeSys, tempDir, testContext } from "../ci-fleet-testing.js";
import { ceilingBytesFor, GUARD_IMAGE, GUARD_NAME, GUARD_SCRIPT, guardEnv, guardKey, guardKills, lookAtGuard, newGuardState, swapBytesFor } from "./memory-guard.js";
import { MemoryConfigSchema } from "./memory-config.js";

/* The guard's figures; its script run against a cgroup tree made of plain files; and the round that keeps it running:
   started when missing, replaced when its settings change, left alone under the systemd driver, its kills relayed once. */

const GIB = 1024 ** 3;
const defaults = MemoryConfigSchema.parse({});
// omen's WSL VM as `docker info` reads it.
const OMEN_ENGINE = 23_087_403_008;
const NOW = Date.parse("2026-12-09T04:00:00Z");

test("the ceiling is the engine less 15%, never less than 3 GiB, in whole MiB", () => {
    expect(ceilingBytesFor(OMEN_ENGINE, defaults) / GIB).toBeCloseTo(18.28, 2);
    expect(ceilingBytesFor(OMEN_ENGINE, defaults) % (1024 * 1024)).toBe(0);
    expect(ceilingBytesFor(16 * GIB, defaults)).toBe(13 * GIB);
    expect(ceilingBytesFor(2 * GIB, defaults)).toBe(0);
    expect(ceilingBytesFor(64 * GIB, MemoryConfigSchema.parse({ headroomPercent: 25, headroomMinGb: 0 }))).toBe(48 * GIB);
    expect(swapBytesFor(defaults)).toBe(GIB);
});

test("a kill line reads back; anything else the guard printed is left out", () => {
    const logs = "sh: can't create /sys/fs/cgroup/docker/memory.max: Permission denied\n2026-12-09T04:00:10Z killed a86bc2da07ba 10389704704 92\n";
    expect(guardKills(logs)).toEqual([{ at: "2026-12-09T04:00:10Z", container: "a86bc2da07ba", bytes: 10_389_704_704, full: 92 }]);
});

// A /docker made of files, and a /proc beside it: each container's processes and what they run. A CI job's has one
// running "tail -f /dev/null", never its lowest pid; `buildx` is a group of builders, not one container.
interface FakeContainer {
    readonly bytes: number;
    readonly job?: boolean;
    readonly members?: Readonly<Record<string, number>>;
}

// The two folders a run of the guard reads in place of /sys/fs/cgroup/docker and /proc.
interface FakeTrees {
    readonly root: string;
    readonly proc: string;
}

const fakeTree = (full: number, containers: Readonly<Record<string, FakeContainer>>): FakeTrees => {
    const root = tempDir("memory-guard-");
    const proc = tempDir("memory-guard-proc-");
    writeFileSync(join(root, "memory.max"), "max\n");
    writeFileSync(join(root, "memory.swap.max"), "max\n");
    writeFileSync(join(root, "memory.pressure"), `some avg10=99.00 avg60=90.00 avg300=80.00 total=1\nfull avg10=${full}.50 avg60=80.00 avg300=70.00 total=1\n`);
    let pid = 100;
    const cgroup = (dir: string, bytes: number, cmdline: string): void => {
        mkdirSync(dir, { recursive: true });
        writeFileSync(join(dir, "memory.current"), `${bytes}\n`);
        writeFileSync(join(dir, "cgroup.kill"), "");
        // Its own process, and a step's started after the host's pids wrapped: lower-numbered, listed first.
        pid += 1;
        const step = pid - 90;
        writeFileSync(join(dir, "cgroup.procs"), `${step}\n${pid}\n`);
        for (const [each, line] of [
            [pid, cmdline],
            [step, "node step.js"],
        ] as const) {
            mkdirSync(join(proc, String(each)));
            writeFileSync(join(proc, String(each), "cmdline"), `${line.split(" ").join("\0")}\0`);
        }
    };
    for (const [id, container] of Object.entries(containers)) {
        cgroup(join(root, id), container.bytes, container.job === true ? "tail -f /dev/null" : "node server.js");
        for (const [member, bytes] of Object.entries(container.members ?? {})) {
            cgroup(join(root, id, member), bytes, "buildkitd");
        }
    }
    return { root, proc };
};

const killed = (root: string, ...path: string[]): boolean => readFileSync(join(root, ...path, "cgroup.kill"), "utf8").trim() === "1";

const runGuard = async (tree: FakeTrees, overrides: Record<string, string> = {}): Promise<string> => {
    const env = { ...guardEnv(OMEN_ENGINE, defaults), EVERY: "0", QUIET: "0", HOLD: "0", ...overrides };
    const result = await runProcess("sh", ["-c", GUARD_SCRIPT], { timeoutMs: 10_000, env: { ...process.env, ...env, CGROUP: tree.root, PROC: tree.proc, ROUNDS: "1" } });
    expect(result.status).toBe(0);
    return result.stdout;
};

const JOB = 9 * GIB;
const twoJobs = { small: { bytes: 600 * 1024 ** 2, job: true }, large: { bytes: JOB, job: true } };

test("the script writes the ceiling and, past the pressure limit, kills the largest of the CI jobs when nothing else is big", async () => {
    const tree = fakeTree(92, { ...twoJobs, sandbox: { bytes: 700 * 1024 ** 2 } });
    const said = await runGuard(tree);
    expect(readFileSync(join(tree.root, "memory.max"), "utf8").trim()).toBe(String(ceilingBytesFor(OMEN_ENGINE, defaults)));
    expect(readFileSync(join(tree.root, "memory.swap.max"), "utf8").trim()).toBe(String(GIB));
    expect([killed(tree.root, "large"), killed(tree.root, "small"), killed(tree.root, "sandbox")]).toEqual([true, false, false]);
    expect(guardKills(said)).toMatchObject([{ container: "large", bytes: JOB, full: 92 }]);
});

test("a container that is not a CI job's goes first once it holds a GiB, however much larger a job is", async () => {
    const tree = fakeTree(92, { ...twoJobs, sandbox: { bytes: 2 * GIB } });
    expect(guardKills(await runGuard(tree))).toMatchObject([{ container: "sandbox", bytes: 2 * GIB }]);
    expect([killed(tree.root, "sandbox"), killed(tree.root, "large")]).toEqual([true, false]);
});

test("of the builders' group, only its largest builder is killed", async () => {
    const tree = fakeTree(92, { ...twoJobs, buildx: { bytes: 4 * GIB, members: { cache0: GIB, shinobi0: 3 * GIB } } });
    expect(guardKills(await runGuard(tree))).toMatchObject([{ container: "shinobi0", bytes: 3 * GIB }]);
    expect([killed(tree.root, "buildx", "shinobi0"), killed(tree.root, "buildx", "cache0"), killed(tree.root, "buildx"), killed(tree.root, "large")]).toEqual([true, false, false, false]);
});

test("under the limit, or not for long enough, it kills nothing", async () => {
    const calm = fakeTree(12, twoJobs);
    expect(guardKills(await runGuard(calm))).toEqual([]);
    expect(killed(calm.root, "large")).toBe(false);
    const brief = fakeTree(92, twoJobs);
    expect(guardKills(await runGuard(brief, { EVERY: "1", HOLD: "20" }))).toEqual([]);
    expect(killed(brief.root, "large")).toBe(false);
});

interface Engine {
    driver?: string;
    guard?: string;
    logs?: string;
    // `docker container ls` and `docker container inspect` of the running job containers.
    listed?: string;
    inspected?: string;
}

const engineSys = (engine: Engine) =>
    fakeSys({
        now: NOW,
        programs: (command, args) => {
            if (command !== "docker") {
                return undefined;
            }
            switch (args[0]) {
                case "info":
                    return exec(`${OMEN_ENGINE} ${engine.driver ?? "cgroupfs"}\n`);
                case "ps":
                    return exec(engine.guard ?? "");
                case "logs":
                    return exec(engine.logs ?? "");
                case "container":
                    return exec(args[1] === "ls" ? (engine.listed ?? "") : (engine.inspected ?? ""));
                default:
                    return exec("");
            }
        },
    });

const key = guardKey(guardEnv(OMEN_ENGINE, defaults));

test("a missing guard is started privileged, in the engine's cgroup namespace and outside /docker", async () => {
    const sys = engineSys({});
    const { context, lines } = await testContext(sys);
    await lookAtGuard(context, newGuardState(NOW));
    const run = sys.calls.find((call) => call[1] === "run") ?? [];
    expect(run).toEqual(expect.arrayContaining(["--name", GUARD_NAME, "--restart=always", "--privileged", "--cgroupns=host", "--pid=host", "--cgroup-parent=/intentic-guard", GUARD_IMAGE]));
    expect(run).toContain(`dev.intentic.memory-guard=${key}`);
    expect(run).toContain(`CEILING=${ceilingBytesFor(OMEN_ENGINE, defaults)}`);
    expect(lines).toEqual([
        "ci-fleet memory: guarding the containers: together at most 18.3 GiB of the engine's 21.5 GiB and 1.0 GiB of swap; after 30s at 60% full memory pressure or more, the largest container that is not a CI job is killed, else the largest CI job",
    ]);
});

test("a running guard with these settings is left alone; one with others is replaced; a stopped one is started", async () => {
    const same = engineSys({ guard: `running ${key}\n` });
    await lookAtGuard((await testContext(same)).context, newGuardState(NOW));
    expect(same.calls.filter((call) => ["run", "rm", "start"].includes(call[1] ?? ""))).toEqual([]);

    const old = engineSys({ guard: "running 0123456789abcdef\n" });
    await lookAtGuard((await testContext(old)).context, newGuardState(NOW));
    expect(old.calls.map((call) => call[1])).toEqual(expect.arrayContaining(["rm", "run"]));

    const stopped = engineSys({ guard: `exited ${key}\n` });
    await lookAtGuard((await testContext(stopped)).context, newGuardState(NOW));
    expect(stopped.calls.find((call) => call[1] === "start")).toEqual(["docker", "start", GUARD_NAME]);
});

test("each kill is said once, and kills from before the service started are not", async () => {
    const engine: Engine = { guard: `running ${key}\n`, logs: "2026-12-09T03:50:00Z killed 0f152e18d413aaaa 8000000000 95\n" };
    const { context, lines } = await testContext(engineSys(engine));
    const state = newGuardState(NOW);
    await lookAtGuard(context, state);
    engine.logs += "2026-12-09T04:01:00Z killed a86bc2da07ba44f9 10389704704 92\n";
    await lookAtGuard(context, state);
    await lookAtGuard(context, state);
    expect(lines.filter((line) => line.includes(": killed "))).toEqual([
        "ci-fleet memory: every process in the containers was waiting on memory (92% full pressure) for 30s: killed container a86bc2da07ba, not a CI job, at 9.7 GiB",
    ]);
});

test("under the systemd driver it starts nothing and says why once", async () => {
    const sys = engineSys({ driver: "systemd" });
    const { context, lines } = await testContext(sys);
    const state = newGuardState(NOW);
    await lookAtGuard(context, state);
    await lookAtGuard(context, state);
    expect(sys.calls.some((call) => call[1] === "run" || call[1] === "ps")).toBe(false);
    expect(lines).toEqual(["ci-fleet memory: the engine's cgroup driver is systemd, so its containers share no parent to guard; left alone"]);
});

test("a killed CI job's container is named by the job and runner it was, from the look before", async () => {
    const id = "e08d92ade0bc016fb16a64c723795b57d362e5bb6390576cb343bf16b9c3bdc2";
    const name = "6124796dca8f430fbfc04f207821b4a4_ghcriointenticcibaselatest_14238b";
    const engine: Engine = { guard: `running ${key}\n`, listed: `${id}\t${name}\n`, inspected: `${id}\t/${name}\t/home/radarsu/actions-runner-6/_work|/ci-cache|\n` };
    const { context, lines } = await testContext(engineSys(engine));
    const runner: CiRunner = CiRunnerSchema.parse({
        name: "radarsu-worker-6",
        unit: "actions.runner.intentic-intentic.radarsu-worker-6.service",
        dir: "/home/radarsu/actions-runner-6",
        user: "radarsu",
        light: false,
        state: "active",
        busy: true,
        job: "verify-platform / verify",
        draining: false,
    });
    const withRunner = { ...context, discover: async () => await Promise.resolve({ runners: [runner], workerPids: new Map<string, number>() }) };
    const state = newGuardState(NOW);
    await lookAtGuard(withRunner, state);
    engine.logs = `2026-12-09T04:01:00Z killed ${id} 9253855232 78\n`;
    engine.listed = "";
    await lookAtGuard(withRunner, state);
    expect(lines.at(-1)).toBe(
        "ci-fleet memory: every process in the containers was waiting on memory (78% full pressure) for 30s: killed the CI job verify-platform / verify on radarsu-worker-6 (e08d92ade0bc; it fails with exit 137, not from its code), at 8.6 GiB",
    );
});
