import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SafetyLogEntry } from "@intentic/sandbox-contract/policy/safety-policy";
import { fileSafetyLog } from "./safety-log.js";

const log = async () => {
    const dir = await mkdtemp(join(tmpdir(), "safety-log-"));
    const path = join(dir, "safety-log.json");
    return { path, log: fileSafetyLog(path) };
};

const entry = (over: Partial<SafetyLogEntry> = {}): SafetyLogEntry => ({
    at: 1_000,
    program: "rm -rf build",
    classes: ["files.destructive"],
    decision: "allow",
    sentence: "Deletes the build directory.",
    outcome: "allowed",
    ...over,
});

// `Date.now()` repeats routinely within one turn; amending by timestamp alone would rewrite a neighbour as though the
// owner had declined a command that actually ran.
test("an answer amends only the card, never a neighbour judged in the same millisecond", async () => {
    const { log: safety } = await log();
    const neighbour = entry({ at: 7, decision: "allow", outcome: "allowed", program: "rm -rf dist" });
    await safety.record(neighbour);
    await safety.record(entry({ at: 7, decision: "ask", outcome: "asked", program: "rm -rf build" }));
    await safety.answered(7, "declined", "refused");
    const rows = await safety.recent();
    // Whole-object equality: the neighbour must come back with `answer` absent, not merely undefined, or it would read
    // as declined.
    expect(rows.find((row) => row.program === "rm -rf dist")).toEqual(neighbour);
    expect(rows.find((row) => row.program === "rm -rf build")).toEqual(
        entry({ at: 7, decision: "ask", outcome: "refused", answer: "declined", program: "rm -rf build" }),
    );
});

// Written when reached, amended when answered; a queued call keeps reading as queued, so the log tells it from one a turn
// waited on.
test("a queued entry takes the owner's answer and stays queued", async () => {
    const { log: safety } = await log();
    await safety.record(entry({ at: 6, decision: "ask", outcome: "queued" }));
    await safety.answered(6, "allowed", "queued");
    expect(await safety.recent()).toMatchObject([{ at: 6, outcome: "queued", answer: "allowed" }]);
});

test("reads back newest first, the 200 most recent alone", async () => {
    const { path, log: safety } = await log();
    await writeFile(path, JSON.stringify(Array.from({ length: 200 }, (_unused, index) => entry({ at: index + 1 }))), "utf8");
    await safety.record(entry({ at: 201 }));
    const rows = await safety.recent();
    expect([rows.length, rows.at(0)?.at, rows.at(-1)?.at]).toEqual([200, 201, 2]);
});

// Evidence, so a row from a newer build drops itself rather than taking a week of the log with it.
test("one row this build cannot read drops alone, and the rest survive the next write", async () => {
    const { path, log: safety } = await log();
    await writeFile(path, JSON.stringify([entry({ at: 1 }), { ...entry({ at: 2 }), decision: "defer-to-newer-build" }, entry({ at: 3 })]), "utf8");
    expect((await safety.recent()).map((row) => row.at)).toEqual([3, 1]);
    await safety.record(entry({ at: 4 }));
    expect((await safety.recent()).map((row) => row.at)).toEqual([4, 3, 1]);
});
