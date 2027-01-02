import { spawn } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SETTLES, waitFor } from "@intentic/testing/bun";
import {
    claimPidFile,
    holdPidFile,
    isProcessAlive,
    livePid,
    livePidRecord,
    LOG_ROTATE_BYTES,
    pidFileBody,
    releasePidFile,
    rotateIfLarge,
    spawnDetached,
    spawnThroughStub,
} from "./detached.js";

const temp = (name: string): string => join(mkdtempSync(join(tmpdir(), "detached-")), name);

// Tests that a returned pid means something is actually running under it, not which spawn flags were used (the
// runtime's job).
const logFile = (): string => temp("agent.log");

// A child that outlives the settle window without holding the test open longer than needed.
const stayAlive = ["-e", "setTimeout(() => {}, 10_000)"];

// A live process, standing in for whoever holds a recycled pid after reboot; stopped with the test that started it.
let started: number[] = [];
afterEach(() => {
    for (const pid of started) {
        try {
            process.kill(pid, "SIGKILL");
        } catch {
            // Already gone: the test ended it itself.
        }
    }
    started = [];
});
const track = (pid: number): number => {
    started.push(pid);
    return pid;
};
const alive = (): number => {
    const { pid } = spawn(process.execPath, stayAlive, { detached: true, stdio: "ignore" });
    if (pid === undefined) {
        throw new Error("the stand-in process didn't start");
    }
    return track(pid);
};
const exited = async (): Promise<number> => {
    const pid = alive();
    process.kill(pid, "SIGKILL");
    await waitFor(() => expect(isProcessAlive(pid)).toBe(false), SETTLES);
    return pid;
};

describe("spawnDetached", () => {
    // The log's folder too: Passwords' keyring on a fresh Linux install starts before anything made it.
    it("answers the pid of an agent that is still running, writing to a log in an owner-only folder it makes", async () => {
        const log = join(temp("keyring"), "keyring.log");
        const pid = track(await spawnDetached(log, [process.execPath], ["-e", "console.log('up'); setTimeout(() => {}, 10_000)"]));

        expect(isProcessAlive(pid)).toBe(true);
        expect(readFileSync(log, "utf8")).toContain("up");
        if (process.platform !== "win32") {
            expect(statSync(join(log, "..")).mode & 0o777).toBe(0o700);
        }
    });

    it("refuses to report an agent that died on startup, and names the log that says why", async () => {
        const log = logFile();

        await expect(spawnDetached(log, [process.execPath], ["-e", "console.error('boom'); process.exit(1)"])).rejects.toThrow(log);
        expect(readFileSync(log, "utf8")).toContain("boom");
    });

    // A detached child that is a TASK rather than a agent: `device forget-unreachable` with nothing to drop prints one
    // line and exits, well inside the settle window, and the caller that asked for it must read that as done.
    it("answers for a child that was meant to finish, even when it finishes at once", async () => {
        const log = logFile();

        const pid = await spawnDetached(log, [process.execPath], ["-e", "console.log('dropped nothing')"], { finishes: true });

        expect(pid).toBeGreaterThan(0);
        await waitFor(() => expect(readFileSync(log, "utf8")).toContain("dropped nothing"), SETTLES);
    });
});

// A resident agent appends to one file for as long as the machine is up, and one measured in the field had reached
// 7 MB. Rolled HERE, at the open, because the running agent writes through a handle its parent opened: renaming the
// path from inside would move a name nothing is writing to any more.
describe("rotateIfLarge", () => {
    it("sets the log aside once it is too big, keeping exactly one rollover", async () => {
        const log = logFile();
        writeFileSync(log, "x".repeat(LOG_ROTATE_BYTES));

        await rotateIfLarge(log);

        expect(existsSync(log)).toBe(false);
        expect(statSync(`${log}.1`).size).toBe(LOG_ROTATE_BYTES);
    });

    it("leaves a log that is still small alone, so a restart does not cost the run before it", async () => {
        const log = logFile();
        writeFileSync(log, "still readable");

        await rotateIfLarge(log);

        expect(readFileSync(log, "utf8")).toBe("still readable");
        expect(existsSync(`${log}.1`)).toBe(false);
    });
});

/* The stub path, which only Windows takes in production. */
describe.skipIf(process.platform === "win32")("spawnThroughStub", () => {
    const stubFile = (body: string): string => {
        const stub = temp("launch.sh");
        writeFileSync(stub, `#!/bin/sh\n${body}`);
        chmodSync(stub, 0o755);
        return stub;
    };

    // Its child inherits its stdout and stderr, as under intentic-launch.exe, and holds them past this case's own bound:
    // waiting for the pipes to end would time out here, and forever in production.
    it("answers as soon as the stub prints the pid, without waiting on the agent that holds its pipes open", async () => {
        const pid = track(await spawnThroughStub(stubFile("sleep 60 &\necho $!\n"), logFile(), [process.execPath], stayAlive));

        expect(isProcessAlive(pid)).toBe(true);
    });

    // The other half of the same rewrite: with the pid line as the success signal, a stub that fails has to be heard
    // through its exit code instead — and its stderr is the only place that says why.
    it("blames a stub that exits in failure with what it said on stderr", async () => {
        const stub = stubFile("echo 'no such program' >&2\nexit 1\n");

        await expect(spawnThroughStub(stub, logFile(), [process.execPath], stayAlive)).rejects.toThrow("no such program");
    });
});

// A pidfile's pid means nothing outside its own boot: numbers restart low and get reused, so it's paired with a boot
// stamp.
describe("livePidRecord", () => {
    it("answers what a running agent stamped: its pid, its build and who restarts it", async () => {
        const path = temp("agent.pid");
        const record = { pid: alive(), build: "1.233.0", supervisor: "windows" };
        writeFileSync(path, await pidFileBody(record));

        expect(await livePidRecord(path)).toEqual(record);
        expect(await livePid(path)).toBe(record.pid);
    });

    it("ignores a record from another boot, however alive that pid happens to be now", async () => {
        const path = temp("agent.pid");
        writeFileSync(path, JSON.stringify({ pid: alive(), boot: "id:0f9a1c3e-0000-4000-8000-000000000000" }));

        expect(await livePidRecord(path)).toBeUndefined();
    });

    it("ignores a pid that has exited, and a file that is missing, empty or half-written", async () => {
        const path = temp("agent.pid");
        expect(await livePidRecord(path)).toBeUndefined();
        for (const body of [await pidFileBody({ pid: await exited() }), "", `{"pid":`]) {
            writeFileSync(path, body);
            expect(await livePidRecord(path)).toBeUndefined();
        }
    });

    it("notices a cached pidfile whose process exits afterwards without rewriting the file", async () => {
        const path = temp("agent.pid");
        const pid = alive();
        writeFileSync(path, await pidFileBody({ pid, build: "1.0.0" }));
        expect(await livePidRecord(path)).toEqual({ pid, build: "1.0.0" });

        process.kill(pid, "SIGKILL");
        await waitFor(() => expect(isProcessAlive(pid)).toBe(false), SETTLES);
        expect(await livePidRecord(path)).toBeUndefined();
    });
});

// Two starters racing for one pidfile must never both keep it: two agents tear down each other's sessions.
describe("a pidfile's holder", () => {
    const home = (): { dir: string; path: string } => {
        const path = temp("agent.pid");
        return { dir: join(path, ".."), path };
    };
    const us = { pid: process.pid, build: "1.0.0" };

    it("claims a file nobody holds, or whose holder has exited", async () => {
        const { dir, path } = home();
        writeFileSync(path, await pidFileBody({ pid: await exited() }));

        expect(await claimPidFile(path, dir, us)).toEqual({ claimed: true });
        expect(await livePidRecord(path)).toEqual(us);
    });

    it("leaves a live holder alone and names it, and learns that its own claim is lost", async () => {
        const { dir, path } = home();
        const pid = alive();
        writeFileSync(path, await pidFileBody({ pid }));

        expect(await claimPidFile(path, dir, us)).toEqual({ claimed: false, holder: { pid } });
        expect(await holdPidFile(path, dir, us)).toBe(false);
    });

    // The race itself: whoever wrote last owns the file, and the other learns it from its own re-read.
    it("hands a concurrent pair exactly one winner", async () => {
        const { dir, path } = home();
        const claims = await Promise.all([claimPidFile(path, dir, us), claimPidFile(path, dir, { pid: alive() })]);

        expect(claims.filter((claim) => claim.claimed)).toHaveLength(1);
    });

    // A stopper's cleanup or a tidied directory is not a reason to give up the claim.
    it("writes a vanished claim back and keeps it", async () => {
        const { dir, path } = home();

        expect(await holdPidFile(path, dir, us)).toBe(true);
        expect(await livePidRecord(path)).toEqual(us);
    });

    // A supervisor may already have started the replacement: its claim is not the stopper's to delete.
    it("is released by the pid it names, and by no other", async () => {
        const { path } = home();
        writeFileSync(path, await pidFileBody({ pid: 4343 }));

        expect(await releasePidFile(path, 4242)).toBe(false);
        expect(existsSync(path)).toBe(true);
        expect(await releasePidFile(path, 4343)).toBe(true);
        expect(existsSync(path)).toBe(false);
    });
});
