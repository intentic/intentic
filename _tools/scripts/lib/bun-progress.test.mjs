// A run that printed its summary and stayed keeps its verdict. A run that stopped printing before its summary
// fails at the silence limit, even if every file's heading appeared.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { Writable } from "node:stream";
import { test } from "node:test";
import { createProgress, decide, explainExit, hookLines, observe, stallFloorMs, unreported, watchProgress } from "./bun-progress.mjs";

const T0 = 1_000_000;
const MIN = 60_000;

const fed = (expected, lines) => {
    const progress = createProgress(expected, T0);
    for (const line of lines) {
        observe(progress, line, T0);
    }
    return progress;
};

test("reads file headings (plain, GitHub's group command and the runner's stored form), failures and the summary", () => {
    const progress = fed(
        ["./src/a.test.ts", "src/b.integration.test.ts", "src/c.test.ts"],
        [
            "##[group]src/a.test.ts:",
            "(pass) one [0.1ms]",
            "\u001b[31m(fail)\u001b[0m two [0.2ms]",
            "src/b.integration.test.ts:",
            "(pass) three",
            "::group::src/c.test.ts:",
            "::endgroup::",
            "Ran 3 tests across 3 files. [1.00s]",
        ],
    );
    assert.equal(progress.failures, 1);
    assert.equal(progress.summary, true);
    assert.deepEqual(unreported(progress), []);
});

// Whether a silent run goes on (undefined) or ends, and with what status.
test("a run is ended only once its summary is out or its silence is past the limit", () => {
    const unfinished = ["a.test.ts:", "(pass) x"];
    const summary = "Ran 1 tests across 1 file. [1s]";
    for (const [what, lines, silent, how, status] of [
        ["silence under the per-test timeout", unfinished, 2, {}, undefined],
        ["an idle last file may still be in setup", unfinished, 3, {}, undefined],
        ["silence without a summary, at the limit", unfinished, 10, {}, 1],
        ["a busy tree at the limit", unfinished, 10, { idle: false }, 1],
        ["a summary and no exit", [...unfinished, summary], 3, { idle: false }, 0],
        ["a summary and no exit after a failure", ["a.test.ts:", "(fail) x", summary], 3, {}, 1],
        ["three per-test timeouts past ten minutes, not reached", unfinished, 11, { timeoutMs: 5 * MIN }, undefined],
        ["three per-test timeouts past ten minutes, reached", unfinished, 15, { timeoutMs: 5 * MIN }, 1],
        ["a job's own silence allowance", unfinished, 21, { floorMs: stallFloorMs("1800000") }, undefined],
        ["past that allowance", unfinished, 30, { floorMs: stallFloorMs("1800000") }, 1],
    ]) {
        const progress = fed(["a.test.ts"], lines);
        assert.equal(decide(progress, { now: T0 + silent * MIN, timeoutMs: 2 * MIN, idle: true, ...how })?.status, status, what);
    }
    const missing = decide(fed(["a.test.ts", "never.test.ts"], unfinished), { now: T0 + 10 * MIN, timeoutMs: 2 * MIN, idle: true });
    assert.match(missing.why, /never\.test\.ts/u);
});

test("an invalid silence allowance cannot disable the watchdog", () => {
    for (const value of ["", "0", "-1", "long", "Infinity"]) {
        assert.throws(() => stallFloorMs(value));
    }
});

const sink = () => new Writable({ write: (_chunk, _encoding, done) => done() });

// A stand-in for bun: prints its files and summary, then sits on a timer forever.
const STUCK = `console.log("##[group]a.test.ts:"); console.log("(pass) x"); console.error("b.test.ts:"); console.error("(pass) y"); console.error("Ran 2 tests across 2 files. [1s]"); setInterval(() => {}, 1000);`;

test("a real process that reported everything and hangs is killed, and the run keeps its pass", { skip: process.platform !== "linux" }, async () => {
    const child = spawn(process.execPath, ["-e", STUCK], { stdio: ["ignore", "pipe", "pipe"] });
    const stop = watchProgress(child, {
        expected: ["a.test.ts", "b.test.ts"],
        timeoutMs: 100,
        padMs: 100,
        floorMs: 60_000,
        checkMs: 150,
        log: () => {},
        out: sink(),
        err: sink(),
    });
    const started = Date.now();
    await new Promise((resolve) => child.once("exit", resolve));
    const decision = stop();
    assert.equal(decision?.status, 0);
    assert.ok(Date.now() - started < 10_000);
});

test("a process that exits on its own is left alone and decides nothing", async () => {
    const child = spawn(process.execPath, ["-e", `console.log("a.test.ts:"); console.log("(fail) x");`], { stdio: ["ignore", "pipe", "pipe"] });
    // Looked at every 50ms, but allowed far more silence than a process takes to go: on a loaded runner the exited child
    // still sat in /proc, idle, past a 200ms window before its exit reached this process (run 38088630519), and was
    // ruled stuck on its way out. The case is a process ending itself, not how short a silence may be.
    const stop = watchProgress(child, { expected: ["a.test.ts"], timeoutMs: 10_000, padMs: 10_000, checkMs: 50, out: sink(), err: sink() });
    await new Promise((resolve) => child.once("exit", resolve));
    assert.equal(stop(), undefined);
});

test("a run that failed with no failing test says why, and one that has nothing to add says nothing", () => {
    const thrown = fed(
        ["toplevel.test.ts"],
        [
            "toplevel.test.ts:",
            "",
            "# Unhandled error between tests",
            "-------------------------------",
            '2 | throw new Error("module load boom");',
            "error: module load boom",
            "      at /w/toplevel.test.ts:2:11",
            "-------------------------------",
            " 1 fail",
            " 1 error",
            "Ran 1 test across 1 file. [6.00ms]",
        ],
    );
    const crashed = fed(["crash.test.ts"], ["crash.test.ts:"]);
    const failed = fed(["a.test.ts"], ["a.test.ts:", "(fail) x"]);
    for (const [exit, said] of [
        [{ code: 1, signal: null, progress: thrown }, /toplevel\.test\.ts:2:11: module load boom/u],
        [{ code: null, signal: "SIGKILL", progress: undefined }, /SIGKILL/u],
        [{ code: 3, signal: null, progress: crashed }, /before its summary.*crash\.test\.ts/u],
        [{ code: 1, signal: null, progress: fed(["a.test.ts"], []), unstarted: new Error("spawn bun ENOENT") }, /did not start.*spawn bun ENOENT/u],
        [{ code: 1, signal: null, progress: failed }, undefined],
        [{ code: null, signal: "SIGKILL", progress: undefined, killed: true }, undefined],
        [{ code: 0, signal: null, progress: undefined }, undefined],
    ]) {
        const notes = explainExit(exit);
        assert.equal(notes.length, said === undefined ? 0 : 1);
        assert.match(notes.join(""), said ?? /^$/u);
    }
});

test("an (unnamed) failure that is a hook timing out is named with its file's beforeAll/afterAll lines", () => {
    const progress = fed(["hooks.test.ts"], ["##[group]hooks.test.ts:", "(fail) (unnamed) [120004.24ms]", "  ^ a beforeEach/afterEach hook timed out for this test."]);
    const source = 'import { afterAll, beforeAll, test } from "bun:test";\nbeforeAll(async () => {});\ntest("x", () => {});\nafterAll(() => {});';
    const [note] = explainExit({ code: 1, signal: null, progress }, (file) => hookLines(file, () => source));
    assert.match(note, /hooks\.test\.ts:2, hooks\.test\.ts:4$/u);
});
