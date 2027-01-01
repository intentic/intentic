import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HISTORY_ROOT, WORKSPACE_ROOT } from "@intentic/constants";
import { pino } from "pino";
import { AGENT_SESSION_ENV, claimContainer } from "./container-owner.js";
import { type LastingIdentity, lastingIdentity } from "@intentic/base/proc-stat";

const CONTAINER = { workspaceRoot: WORKSPACE_ROOT, historyRoot: HISTORY_ROOT };
const DEV_RUN = { workspaceRoot: "/tmp/sbx/work", historyRoot: "/tmp/sbx/history" };

const logger = pino({ level: "silent" });
const setup = (): Promise<string> => mkdtemp(join(tmpdir(), "container-owner-"));

const claimFile = (home: string): string => join(home, ".intentic-daemon.json");
const claimOf = async (home: string): Promise<object> => JSON.parse(await readFile(claimFile(home), "utf8")) as object;
const self = (): LastingIdentity => {
    const identity = lastingIdentity();
    if (identity === undefined) {
        throw new Error("procfs did not identify the test process");
    }
    return identity;
};
// This test process stands in as the live owner wherever a claim has to be one nobody may take.
const heldBy = async (home: string, roots: object): Promise<void> => writeFile(claimFile(home), JSON.stringify({ ...self(), ...roots }));

// A pid that is certainly gone: a process that has already exited. `pid: 0`/a made-up number would test the
// same branch by accident rather than by construction.
const deadPid = (): number => spawnSync(process.execPath, ["-e", ""]).pid;

test("a fresh container is claimed whole", async () => {
    const home = await setup();

    expect(await claimContainer(CONTAINER, logger, { home, env: {} })).toEqual({ container: true, roots: true });
    expect(await claimOf(home)).toEqual({ ...self(), ...CONTAINER });
});

test("a live daemon on other roots keeps the container: the guest still owns the roots it was given", async () => {
    const home = await setup();
    await heldBy(home, CONTAINER);

    expect(await claimContainer(DEV_RUN, logger, { home, env: {}, graceMs: 0 })).toEqual({ container: false, roots: true });

    // Refused means UNTOUCHED: the owner still holds the claim, so its next boot still converges HOME.
    expect(await claimOf(home)).toEqual({ ...self(), ...CONTAINER });
});

test("a live daemon on THESE roots keeps both: nothing of its state is this run's to converge", async () => {
    const home = await setup();
    await heldBy(home, CONTAINER);

    expect(await claimContainer(CONTAINER, logger, { home, env: {}, graceMs: 0 })).toEqual({ container: false, roots: false });
});

test("a predecessor still shutting down is waited out rather than taken for a co-tenant", async () => {
    const home = await setup();
    await heldBy(home, CONTAINER);
    // What a restart looks like from here: the claim goes when the previous process finally exits.
    setTimeout(() => void rm(claimFile(home)).catch(() => undefined), 150);

    expect(await claimContainer(CONTAINER, logger, { home, env: {}, graceMs: 5_000 })).toEqual({ container: true, roots: true });
    expect(await claimOf(home)).toEqual({ ...self(), ...CONTAINER });
});

test("a daemon started from inside an agent session is a guest even with nobody to collide with", async () => {
    const home = await setup();

    const role = await claimContainer(DEV_RUN, logger, { home, env: { [AGENT_SESSION_ENV]: "a1d1e787" } });

    // A run of the code, not a replacement sandbox: it owns its own roots and claims nothing container-wide:
    // and takes no claim, so the real daemon's next boot still finds the container free.
    expect(role).toEqual({ container: false, roots: true });
    await expect(claimOf(home)).rejects.toThrow();
});

test.each([
    ["left by a daemon that is gone", () => ({ pid: deadPid(), startTimeTicks: 1, ...DEV_RUN })],
    ["whose pid was recycled, as this process's", () => ({ ...self(), startTimeTicks: self().startTimeTicks - 1, ...CONTAINER })],
    // 2027-01-01: after a reboot a thread of netd's had the old daemon's pid and start, and the sandbox stayed down.
    ["from before the machine's restart, whose pid and start another process has now", () => ({ ...self(), bootId: "an earlier run", ...CONTAINER })],
    ["that cannot be read", () => "{ not json"],
])("a claim %s is taken over", async (_what, claim) => {
    const home = await setup();
    const left = claim();
    await writeFile(claimFile(home), typeof left === "string" ? left : JSON.stringify(left));

    expect(await claimContainer(CONTAINER, logger, { home, env: {} })).toEqual({ container: true, roots: true });
    expect(await claimOf(home)).toEqual({ ...self(), ...CONTAINER });
});

test("a HOME that cannot hold the claim converges nothing container-wide", async () => {
    const role = await claimContainer(CONTAINER, logger, { home: join(tmpdir(), "container-owner-missing", "nope"), env: {} });

    expect(role).toEqual({ container: false, roots: true });
});
