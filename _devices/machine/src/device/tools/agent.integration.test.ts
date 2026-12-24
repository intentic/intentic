import { appendFile, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { advanceTimersByTimeAsync, SETTLES, waitFor } from "@intentic/testing/bun";
import { followLog, type LogFollow, type LogFollowTiming } from "./agent.js";

/* FOLLOWING THE DETACHED RUN'S LOG (2026-10-20): its lines are read as they land (fs.watch), and once its pid is gone the
   follow ends when the log has gone quiet, the old fixed 1.5 s drain kept only as the cap. Short timings, real files. */

const FAST: LogFollowTiming = { aliveCheckMs: 10, drainQuietMs: 60, drainMaxMs: 400, fallbackReadMs: 5_000, timeoutMs: 5_000 };

let dir: string;
let log: string;
let lines: string[];
beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "agent-log-"));
    log = join(dir, "agent.log");
    lines = [];
});
afterEach(async () => await rm(dir, { recursive: true, force: true }));

const follow = async (overrides: Partial<LogFollow> = {}): Promise<void> =>
    await followLog({ path: log, from: 0, isAlive: () => false, onLine: (line) => lines.push(line), timing: FAST, ...overrides });

describe("log wake and drain boundaries", () => {
    beforeEach(() => {
        jest.useFakeTimers();
        jest.spyOn(performance, "now").mockImplementation(Date.now);
    });
    afterEach(() => {
        jest.restoreAllMocks();
        jest.useRealTimers();
    });

    test("file events deliver new lines and a quiet log ends after the run exits", async () => {
        await writeFile(log, "old line\n");
        let alive = true;
        let looks = 0;
        let finished = false;
        const isAlive = (): boolean => {
            looks += 1;
            return alive;
        };
        const following = follow({ from: Buffer.byteLength("old line\n"), isAlive }).then(() => void (finished = true));
        await advanceTimersByTimeAsync(10);
        await waitFor(() => expect(looks).toBe(1), SETTLES);
        await appendFile(log, "downloading\n");
        // No clock advances: the watch must deliver this without the 5 s fallback.
        await waitFor(() => expect(lines).toEqual(["downloading"]), SETTLES);
        await advanceTimersByTimeAsync(20);
        await appendFile(log, "installed\n");
        await waitFor(() => expect(lines).toEqual(["downloading", "installed"]), SETTLES);
        alive = false;
        await advanceTimersByTimeAsync(10);
        await waitFor(() => expect(looks).toBe(4), SETTLES);
        await advanceTimersByTimeAsync(FAST.drainQuietMs - 1);
        expect(finished).toBe(false);
        await advanceTimersByTimeAsync(1);
        await following;
    });

    // The new agent writes to the same log, which may never go quiet.
    test("the drain cap ends a follow even when the log has not gone quiet", async () => {
        await writeFile(log, "");
        let looks = 0;
        const isAlive = (): boolean => {
            looks += 1;
            return false;
        };
        const following = follow({ isAlive, timing: { ...FAST, drainQuietMs: FAST.drainMaxMs + 500 } });
        await advanceTimersByTimeAsync(10);
        await waitFor(() => expect(looks).toBe(1), SETTLES);
        await advanceTimersByTimeAsync(FAST.drainMaxMs);
        await following;
    });
});

test("a log rotated before the run started is read from its start", async () => {
    await writeFile(log, "fresh\n");
    await follow({ from: 10_000 });
    expect(lines).toEqual(["fresh"]);
});

test("a line written in pieces is handed on whole", async () => {
    await writeFile(log, "error: The agent was not up");
    let alive = true;
    const following = follow({ isAlive: () => alive });
    await appendFile(log, "dated.\n");
    alive = false;
    await following;
    expect(lines).toEqual(["error: The agent was not updated."]);
});

test("the starting offset counts bytes in a log with non-ASCII history", async () => {
    const old = "previous: 日本語\n";
    await writeFile(log, `${old}error: failed\n`);
    await follow({ from: Buffer.byteLength(old) });
    expect(lines).toEqual(["error: failed"]);
});

test("a read that fails, or a consumer that throws, rejects the follow instead of escaping from its timer", async () => {
    await expect(follow({ path: dir, isAlive: () => true })).rejects.toThrow();
    await writeFile(log, "line\n");
    const error = new Error("connection closed");
    const onLine = (): void => {
        throw error;
    };
    await expect(follow({ onLine })).rejects.toBe(error);
});
