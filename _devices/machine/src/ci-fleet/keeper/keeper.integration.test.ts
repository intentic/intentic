import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { CiRunner } from "@intentic/sandbox-contract/schemas/ci-fleet";
import { exec, type FakeRunner, fakeSys, runnerFiles, runnerPrograms, tempDir, testContext } from "../ci-fleet-testing.js";
import { keeperRound, keeperVerdict, newKeeperState } from "./fleet-keeper.js";

/* The keeper on a fake computer: which units it starts, which it leaves, how long it waits after a start that did not
   bring a runner back, and that a standing verdict reaches the log once. */

const WORKER_1 = "actions.runner.intentic-intentic.z440-worker-1.service";
const WORKER_2 = "actions.runner.intentic-intentic.z440-worker-2.service";
const T0 = Date.parse("2026-11-24T12:00:00Z");
const MIN = 60_000;

const unitCalls = (verb: string) => (calls: readonly string[][]) => calls.filter((call) => call[0] === "systemctl" && call[1] === verb).map((call) => call[2]);
const starts = unitCalls("start");
const stops = unitCalls("stop");

const runner = (over: Partial<CiRunner>): CiRunner => ({ name: "w1", unit: WORKER_1, dir: "/r/1", user: "runner", light: false, state: "failed", busy: false, draining: false, ...over });

test("only a down runner nobody holds, drains or runs a job on is started", () => {
    expect(keeperVerdict(runner({}), undefined, T0)).toEqual({ kind: "start" });
    expect(keeperVerdict(runner({ state: "inactive" }), undefined, T0)).toEqual({ kind: "start" });
    expect(keeperVerdict(runner({ state: "active" }), undefined, T0)).toEqual({ kind: "up" });
    expect(keeperVerdict(runner({ busy: true }), undefined, T0)).toEqual({ kind: "up" });
    for (const held of ["board", "drain", "smoke"] as const) {
        expect(keeperVerdict(runner({ held }), undefined, T0).kind).toBe("leave");
    }
    expect(keeperVerdict(runner({ draining: true }), undefined, T0).kind).toBe("leave");
    expect(keeperVerdict(runner({ state: "not-installed" }), undefined, T0)).toMatchObject({ kind: "leave", why: expect.stringMatching(/gone from systemd.*svc\.sh install/u) });
    expect(keeperVerdict(runner({}), { tries: 1, retryAt: T0 + MIN }, T0)).toEqual({ kind: "wait", until: T0 + MIN });
});

test("a start that does not bring the runner back waits 10 minutes, then 20, and the runner coming back clears it", async () => {
    const runners: FakeRunner[] = [{ unit: WORKER_1, dir: "/r/1", name: "z440-worker-1", state: "failed" }];
    const sys = fakeSys({ programs: runnerPrograms(runners), files: runnerFiles(runners), now: T0 });
    const { context, lines } = await testContext(sys);
    const state = newKeeperState();
    const at = async (minutes: number) => {
        sys.computer.now = T0 + minutes * MIN;
        return await keeperRound(context, state);
    };
    await at(0);
    await at(1);
    await at(9);
    expect(starts(sys.calls)).toEqual([WORKER_1]);
    await at(10);
    expect(starts(sys.calls)).toEqual([WORKER_1, WORKER_1]);
    await at(29);
    expect(starts(sys.calls)).toHaveLength(2);
    await at(30);
    expect(starts(sys.calls)).toHaveLength(3);
    runners[0] = { unit: WORKER_1, dir: "/r/1", name: "z440-worker-1", state: "active" };
    const up = await at(31);
    expect(up.lines).toEqual([]);
    expect(lines.at(-1)).toBe("keeper: z440-worker-1 is back up");
    // The waiting verdict was said once between the starts, not every round.
    expect(lines.filter((line) => line.includes("the next start waits"))).toHaveLength(2);
    expect(context.status.read().keeper?.lines).toEqual([]);
});

test("a held runner and one whose unit is gone are each said once, and never started", async () => {
    const runners: FakeRunner[] = [
        { unit: WORKER_1, dir: "/r/1", name: "z440-worker-1", state: "inactive", dropIns: "/run/systemd/system/x.d/intentic-paused.conf" },
        { unit: WORKER_2, dir: "/r/2", name: "z440-worker-2", state: "inactive" },
    ];
    const files = runnerFiles(runners);
    files.set("/run/intentic-ci/workers-paused", "");
    const sys = fakeSys({ programs: runnerPrograms(runners), files, now: T0 });
    const { context, lines } = await testContext(sys);
    await context.holds.change(() => ({ "z440-worker-2": { hold: "board", at: "2026-11-24T11:00:00Z", draining: false, after: "stay" } }));
    const state = newKeeperState();
    await keeperRound(context, state);
    const pass = await keeperRound(context, state);
    expect(starts(sys.calls)).toEqual([]);
    expect(pass.lines).toEqual(["z440-worker-1 is held down (smoke); left stopped", "z440-worker-2 is held down (board); left stopped"]);
    expect(lines).toEqual(["keeper: z440-worker-1 is held down (smoke); left stopped", "keeper: z440-worker-2 is held down (board); left stopped"]);
});

test("a start systemd refuses is said with systemd's words and backed off like one that did not stay up", async () => {
    const runners: FakeRunner[] = [{ unit: WORKER_1, dir: "/r/1", name: "z440-worker-1", state: "failed" }];
    const sys = fakeSys({
        programs: runnerPrograms(runners, (command, args) => (command === "systemctl" && args[0] === "start" ? exec("", 1, "Unit not found.") : undefined)),
        files: runnerFiles(runners),
        now: T0,
    });
    const { context } = await testContext(sys);
    const state = newKeeperState();
    const pass = await keeperRound(context, state);
    expect(pass.lines[0]).toMatch(/could not start z440-worker-1 \(start 1, again in 10 min\).*Unit not found/u);
    sys.computer.now = T0 + 5 * MIN;
    await keeperRound(context, state);
    expect(starts(sys.calls)).toHaveLength(1);
});

test("a nearly full C: stops the idle runners, each busy one once its job ends, and the fleet starts again at twice the floor", async () => {
    const GIB = 1024 ** 3;
    const unit = (n: number) => `actions.runner.intentic-intentic.actions-runner-${n}.service`;
    const first: FakeRunner = { unit: unit(1), dir: "/r/1", name: "actions-runner-1", state: "active" };
    const fleet = (busy: boolean): FakeRunner[] => [
        busy ? { ...first, worker: 4101 } : first,
        { unit: unit(2), dir: "/r/2", name: "actions-runner-2", state: "active" },
        { unit: unit(3), dir: "/r/3", name: "actions-runner-3", state: "failed" },
        { unit: unit(4), dir: "/r/4", name: "actions-runner-4", state: "active" },
    ];
    const runners = fleet(true);
    const cDrive = (freeGb: number) => new Map([["/mnt/c", { freeBytes: freeGb * GIB, totalBytes: 952.7 * GIB }]]);
    // inside WSL, by its interop entry: the drive read is C:, never the distro's own /
    const sys = fakeSys({ programs: runnerPrograms(runners), files: runnerFiles(runners), dirs: new Map([["/proc/sys/fs/binfmt_misc", ["WSLInterop", "status"]]]), disks: cDrive(31), now: T0 });
    const { context, lines } = await testContext(sys);
    const flag = join(tempDir("ci-fleet-run-"), "disk-held");
    const state = newKeeperState(flag);

    const held = await keeperRound(context, state);
    expect(stops(sys.calls)).toEqual([unit(2), unit(4)]);
    expect(starts(sys.calls)).toEqual([]);
    expect(lines).toEqual([
        "keeper: C: has 31.0 GB free of 952.7 GB, under the 47.6 GB floor: actions-runner-2, actions-runner-4 stopped so they take no new job; busy: actions-runner-1, stopped when its job ends; already stopped: actions-runner-3; none is started until 95.3 GB are free",
    ]);
    expect(held.lines[0]).toBe("C: has 31.0 GB free of 952.7 GB, under the 47.6 GB floor: the keeper starts no runner until 95.3 GB are free");
    expect(held.lines).toContain("stopped actions-runner-2 so it takes no new job while C: is low on free space");
    expect(readFileSync(flag, "utf8")).toMatch(/^C: has 31\.0 GB free .*holds the runners down until 95\.3 GB are free/u);

    // the stopped ones are down now; a standing hold says nothing more
    runners.splice(0, runners.length, ...fleet(true).map((fake) => (fake.name === "actions-runner-2" || fake.name === "actions-runner-4" ? { ...fake, state: "inactive" } : fake)));
    sys.computer.now = T0 + MIN;
    await keeperRound(context, state);
    expect(lines).toHaveLength(1);
    expect(stops(sys.calls)).toHaveLength(2);

    // actions-runner-1's job ends: it is stopped on the next round
    runners[0] = first;
    sys.computer.now = T0 + 2 * MIN;
    await keeperRound(context, state);
    expect(stops(sys.calls)).toEqual([unit(2), unit(4), unit(1)]);
    expect(lines.at(-1)).toBe("keeper: C: has 31.0 GB free of 952.7 GB, under the 47.6 GB floor: actions-runner-1 stopped so it takes no new job; none is started until 95.3 GB are free");

    // 60 GB is over the floor but short of twice it: still nothing started
    runners.splice(0, runners.length, ...fleet(false).map((fake) => ({ ...fake, state: fake.state === "failed" ? "failed" : "inactive" })));
    sys.computer.disks = cDrive(60);
    sys.computer.now = T0 + 3 * MIN;
    await keeperRound(context, state);
    expect(starts(sys.calls)).toEqual([]);
    expect(context.status.read().keeper?.lines[0]).toBe("C: has 60.0 GB free of 952.7 GB, back over the 47.6 GB floor but short of what the hold lifts at: the keeper starts no runner until 95.3 GB are free");

    // a restart of the service (a self-update) finds the hold in its flag and keeps it
    const restarted = newKeeperState(flag);
    await keeperRound(context, restarted);
    expect(starts(sys.calls)).toEqual([]);
    expect(lines.at(-1)).toMatch(/^keeper: C: has 60\.0 GB free .*: already stopped: actions-runner-1, actions-runner-2, actions-runner-3, actions-runner-4; none is started until 95\.3 GB are free$/u);

    sys.computer.disks = cDrive(120);
    sys.computer.now = T0 + 4 * MIN;
    const released = await keeperRound(context, restarted);
    expect(lines).toContain("keeper: C: back to 120.0 GB free of 952.7 GB (the hold lifts at 95.3 GB): runners started again");
    expect(starts(sys.calls)).toEqual([unit(1), unit(2), unit(3), unit(4)]);
    expect(released.lines[0]).toMatch(/^started actions-runner-1/u);
    expect(existsSync(flag)).toBe(false);
});

test("a job container still running with no job on its runner is stopped on the second round it is seen, and one with a job is left", async () => {
    const JOB = "4f5b9252210441968e8273e9923e04fc_ghcriointenticcibaselatest_3d553f";
    const BUSY_JOB = "a58f1f1487dc4cb1ae664112f95435c5_ghcriointenticcibaselatest_88aa38";
    const runners: FakeRunner[] = [
        { unit: WORKER_1, dir: "/r/1", name: "z440-worker-1", state: "active" },
        { unit: WORKER_2, dir: "/r/2", name: "z440-worker-2", state: "active", worker: 4102 },
    ];
    const docker = (command: string, args: readonly string[]) => {
        if (command !== "docker") {
            return undefined;
        }
        if (args[1] === "ls") {
            return exec(`id1\t${JOB}\nid2\t${BUSY_JOB}\nid3\tintentic-turbo-cache-turbo-cache-1\n`);
        }
        if (args[1] === "inspect") {
            return exec(`id1\t/${JOB}\t/r/1/externals|/r/1/_work|\nid2\t/${BUSY_JOB}\t/r/2/externals|\n`);
        }
        return exec("");
    };
    const sys = fakeSys({ programs: runnerPrograms(runners, docker), files: runnerFiles(runners), now: T0 });
    const { context, lines } = await testContext(sys);
    const state = newKeeperState();
    const dockerStops = () => sys.calls.filter((call) => call[0] === "docker" && call[2] === "stop").map((call) => call.at(-1));
    await keeperRound(context, state);
    // only ever names job containers to docker inspect
    expect(sys.calls.find((call) => call[0] === "docker" && call[2] === "inspect")?.slice(-2)).toEqual(["id1", "id2"]);
    expect(dockerStops()).toEqual([]);
    sys.computer.now = T0 + MIN;
    const pass = await keeperRound(context, state);
    expect(dockerStops()).toEqual(["id1"]);
    expect(pass.lines).toEqual([`stopped ${JOB}, a job container of z440-worker-1 still running with no job on its runner`]);
    expect(lines).toEqual([`keeper: stopped ${JOB}, a job container of z440-worker-1 still running with no job on its runner`]);
});

test("a job container whose runner takes a job between rounds is left running", async () => {
    const JOB = "4f5b9252210441968e8273e9923e04fc_ghcriointenticcibaselatest_3d553f";
    const runners: FakeRunner[] = [{ unit: WORKER_1, dir: "/r/1", name: "z440-worker-1", state: "active" }];
    const docker = (command: string, args: readonly string[]) =>
        command !== "docker" ? undefined : args[1] === "ls" ? exec(`id1\t${JOB}\n`) : args[1] === "inspect" ? exec(`id1\t/${JOB}\t/r/1/externals|\n`) : exec("");
    const sys = fakeSys({ programs: runnerPrograms(runners, docker), files: runnerFiles(runners), now: T0 });
    const { context } = await testContext(sys);
    const state = newKeeperState();
    await keeperRound(context, state);
    runners[0] = { unit: WORKER_1, dir: "/r/1", name: "z440-worker-1", state: "active", worker: 4101 };
    sys.computer.now = T0 + MIN;
    await keeperRound(context, state);
    runners[0] = { unit: WORKER_1, dir: "/r/1", name: "z440-worker-1", state: "active" };
    sys.computer.now = T0 + 2 * MIN;
    await keeperRound(context, state);
    expect(sys.calls.filter((call) => call[0] === "docker" && call[2] === "stop")).toEqual([]);
});
