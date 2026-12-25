import pino from "pino";
import { advanceTimersByTimeAsync, realYield } from "@intentic/testing/bun";
import { createInvariantRegistry, type InvariantCheck } from "./invariants.js";

/* The registry's own promise: a check may say the daemon is wrong, and a check may itself be wrong, and NEITHER of those is allowed to reach the daemon. */

const silent = () => pino({ level: "silent" });

const check = (name: string, run: InvariantCheck["run"], on: InvariantCheck["on"] = ["sweep"]): InvariantCheck => ({ name, on, run });

test("a pass reports each promise its armed checks find broken, tells a check that could not run apart, and throws neither", async () => {
    const registry = createInvariantRegistry(silent());
    const missed = jest.fn();
    registry.register("platform", [
        check("claim", ({ fail }) => fail("claim names pid 42")),
        check("holds", () => {}),
        check("boot-only", missed, ["boot"]),
    ]);
    registry.register("agent", [
        check("journal", () => {
            throw new TypeError("cannot read properties of undefined");
        }),
    ]);

    const broken = await registry.run("sweep");

    expect(broken).toEqual([
        { owner: "platform", check: "claim", moment: "sweep", message: "claim names pid 42", at: expect.any(Number), checkFailed: false },
        // Nothing was learned about the subject: reading this as a violation is how a diagnostic starts lying.
        { owner: "agent", check: "journal", moment: "sweep", message: "cannot read properties of undefined", at: expect.any(Number), checkFailed: true },
    ]);
    expect(registry.violations()).toEqual(broken);
    expect(missed).not.toHaveBeenCalled();
});

// Fake timers keep their own clock, so moving the system time without advancing them is an event loop that was away:
// the deadline timer then fires that much later than it was due.
const stall = (ms: number): void => jest.setSystemTime(Date.now() + ms);

// Under load the loop stalls for 24-40s; the check's read finished meanwhile, but its callback queues behind timers.
test("a check held up by a stalled event loop gets its time back rather than being reported broken", async () => {
    jest.useFakeTimers();
    try {
        const registry = createInvariantRegistry(silent());
        let finish: () => void = () => {};
        registry.register("agents", [check("reads", () => new Promise<void>((resolve) => (finish = resolve)))]);

        const pass = registry.run("sweep");
        await realYield();
        stall(30_000);
        await advanceTimersByTimeAsync(5_000);
        finish();

        expect(await pass).toEqual([]);
    } finally {
        jest.useRealTimers();
    }
});

test("a check that hangs through stall after stall still expires", async () => {
    jest.useFakeTimers();
    try {
        const registry = createInvariantRegistry(silent());
        registry.register("agents", [check("hangs", () => new Promise<void>(() => {}))]);

        const pass = registry.run("sweep");
        await realYield();
        for (let stalls = 0; stalls < 10; stalls += 1) {
            stall(30_000);
            await advanceTimersByTimeAsync(5_000);
        }

        expect((await pass)[0]).toMatchObject({ owner: "agents", checkFailed: true });
    } finally {
        jest.useRealTimers();
    }
});

test("passes are serialized, so two moments landing together cannot read one state twice", async () => {
    const registry = createInvariantRegistry(silent());
    let inFlight = 0;
    let overlapped = false;
    registry.register("agent", [
        check(
            "counts",
            async () => {
                inFlight += 1;
                overlapped ||= inFlight > 1;
                await Promise.resolve();
                inFlight -= 1;
            },
            ["sweep", "turn-settled"],
        ),
    ]);

    await Promise.all([registry.run("sweep"), registry.run("turn-settled"), registry.run("sweep")]);

    expect(overlapped).toBe(false);
});

// A pass can still throw past the per-check guard (here the log line itself fails); that pass is lost, but the queue
// that serializes passes must not stay rejected and take every later sweep down with it.
test("a pass that throws loses only itself: the next pass still runs", async () => {
    let writes = 0;
    const registry = createInvariantRegistry(
        pino(
            { level: "info" },
            {
                write: () => {
                    writes += 1;
                    if (writes === 1) {
                        throw new Error("disk full");
                    }
                },
            },
        ),
    );
    let runs = 0;
    registry.register("platform", [
        check("claim", ({ fail }) => {
            runs += 1;
            fail("claim names pid 42");
        }),
    ]);

    await expect(registry.run("sweep")).rejects.toThrow("disk full");
    const [violation] = await registry.run("sweep");

    expect(runs).toBe(2);
    expect(violation).toMatchObject({ owner: "platform", check: "claim", message: "claim names pid 42", checkFailed: false });
});

// A sweep runs every five minutes; a violation nobody has fixed yet is the same fact each time, and logging it each time
// filled the log and pushed every other violation out of the bounded list.
test("a violation standing unchanged is recorded once, and again once it has cleared and come back", async () => {
    const lines: { msg: string; level: number; checkFailed?: boolean }[] = [];
    const registry = createInvariantRegistry(pino({ level: "info" }, { write: (line: string) => lines.push(JSON.parse(line) as { msg: string; level: number; checkFailed?: boolean }) }));
    let state: "broken" | "worse" | "fine" = "broken";
    registry.register("peers", [
        check("cards", ({ fail }) => {
            if (state !== "fine") {
                fail(state === "broken" ? "2 enrollments held by no card" : "3 enrollments held by no card");
            }
        }),
    ]);

    for (const next of ["broken", "broken", "worse", "fine", "fine", "broken"] as const) {
        state = next;
        const broken = await registry.run("sweep");
        // Every pass still answers with what is broken right now.
        expect(broken.map((violation) => violation.message)).toEqual(
            next === "fine" ? [] : [next === "broken" ? "2 enrollments held by no card" : "3 enrollments held by no card"],
        );
    }

    expect(registry.violations().map((violation) => violation.message)).toEqual([
        "2 enrollments held by no card",
        "3 enrollments held by no card",
        "2 enrollments held by no card",
    ]);
    expect(lines.map((line) => line.msg)).toEqual([
        "invariant violated: 2 enrollments held by no card",
        "invariant violated: 3 enrollments held by no card",
        "invariant holds again",
        "invariant violated: 2 enrollments held by no card",
    ]);
    // A reported violation says so in its fields too: warn, and the check itself ran.
    expect(lines[0]).toMatchObject({ level: 40, checkFailed: false });
});

// One check timed out on a busy disk and wrote its failure 35 times in a week, flapping between running and not.
test("a check that cannot run is left out of the passes after it and written once", async () => {
    const lines: string[] = [];
    const registry = createInvariantRegistry(pino({ level: "info" }, { write: (line: string) => lines.push(line) }));
    let runs = 0;
    registry.register("agents", [
        check("strays", () => {
            runs += 1;
            throw new Error("check did not settle within 5000ms");
        }),
    ]);

    for (let pass = 0; pass < 3; pass += 1) {
        await registry.run("sweep");
    }

    expect(runs).toBe(1);
    expect(lines).toEqual([expect.stringContaining(`"msg":"invariant check failed to run: check did not settle within 5000ms"`)]);
});
