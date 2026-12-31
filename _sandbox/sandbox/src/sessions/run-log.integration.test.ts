import { mkdtemp, readdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import type { TranscriptRow } from "@intentic/sandbox-contract/events/transcript";
import { TurnRun } from "../agent/run/turn/turn-runs.js";
import { openRunLog, readMarkedRunLog, readRunLog, removeRunLog, type RunMark, unrecordedRuns } from "./run-log.js";

// A running turn's rows written as they are drawn, and read back after a death as the rows a window was showing.

const opening: TranscriptRow[] = [{ role: "user", text: "port the parser", sentAt: 1 }];

// A run whose every patch goes to a log in `dir`, as startTurnRun wires a journalled one; flushed by hand here.
const loggedRun = (dir: string, id = "run-1", startedAt?: number) => {
    const run = new TurnRun(opening, 1, id);
    const warned: string[] = [];
    const log = openRunLog(dir, { run: run.id, startedAt: startedAt ?? run.startedAt, rows: [...run.rows] }, (message) => warned.push(message), 60_000);
    run.tap = log.append;
    return { run, log, warned };
};

const working: AgentEvent[] = [
    { kind: "delta", text: "Reading " },
    { kind: "delta", text: "the parser." },
    { kind: "tool_call", id: "t1", name: "Bash", category: "execute", status: "in_progress", target: "pnpm test" },
    { kind: "tool_call_update", id: "t1", status: "in_progress", content: [{ type: "text", text: "1 passed" }] },
    { kind: "tool_call_update", id: "t1", status: "completed", content: [{ type: "text", text: "12 passed" }] },
    { kind: "steer", text: "also fix the README", sentAt: 2, messageId: "m-2" },
    { kind: "delta", text: "On it." },
];

const unit = (): Promise<string> => mkdtemp(join(tmpdir(), "run-log-"));

describe("a run's log", () => {
    it("reads back exactly the rows the live run drew, whatever runtime drew them", async () => {
        const dir = await unit();
        const { run, log } = loggedRun(dir);
        for (const event of working) {
            run.push(event);
        }
        await log.flush();
        expect((await readRunLog(dir, run.id))?.rows).toEqual([...run.rows]);
        await log.close(true);
        // The record took the turn, so the log is gone.
        expect(await readdir(dir)).toEqual([]);
    });

    // A streaming command would otherwise write its whole output again on every flush.
    it("logs a running card without its output, and the output it settles with whole", async () => {
        const dir = await unit();
        const { run, log } = loggedRun(dir);
        run.push({ kind: "tool_call", id: "t1", name: "Bash", category: "execute", status: "in_progress", target: "pnpm test" });
        run.push({ kind: "tool_call_update", id: "t1", status: "in_progress", content: [{ type: "text", text: "partial" }] });
        await log.flush();
        expect((await readRunLog(dir, run.id))?.rows.at(-1)?.tools?.[0]).not.toHaveProperty("content");
        run.push({ kind: "tool_call_update", id: "t1", status: "completed", content: [{ type: "text", text: "done" }] });
        await log.flush();
        expect((await readRunLog(dir, run.id))?.rows.at(-1)?.tools?.[0]).toMatchObject({ status: "completed", content: [{ type: "text", text: "done" }] });
        await log.close(true);
    });

    it("stops at a line a crash cut mid-write, keeping everything before it", async () => {
        const dir = await unit();
        const { run, log } = loggedRun(dir);
        run.push({ kind: "delta", text: "Reading the parser." });
        await log.flush();
        const kept = [...run.rows];
        const file = join(dir, `running-${run.id}.jsonl`);
        await writeFile(file, `${await readFile(file, "utf8")}{"op":"text","ind`);
        expect((await readRunLog(dir, run.id))?.rows).toEqual(kept);
        await log.close(true);
    });

    it("answers only for the run it names: another run's log is not this one's", async () => {
        const dir = await unit();
        const { log } = loggedRun(dir, "run-1");
        await log.flush();
        expect(await readRunLog(dir, "run-2")).toBeUndefined();
        expect(await readRunLog(dir, undefined)).toBeUndefined();
        await removeRunLog(dir, "run-2");
        expect(await readRunLog(dir, "run-1")).toMatchObject({ run: "run-1" });
        await removeRunLog(dir, "run-1");
        expect(await readRunLog(dir, "run-1")).toBeUndefined();
        await log.close(true);
    });

    // ocean-bsfs, 2026-12-24: a turn that hit a usage limit ran again on another account before its own rows were on the
    // record. Its close took the re-run's log away, and the restart 26 minutes later had none to read.
    it.each([true, false])("an earlier run closing (recorded: %s) leaves the log of the run started since", async (recorded) => {
        const dir = await unit();
        const earlier = loggedRun(dir, "run-1");
        await earlier.log.flush();
        const rerun = loggedRun(dir, "run-2");
        await rerun.log.flush();
        await earlier.log.close(recorded);
        rerun.run.push({ kind: "delta", text: "Continuing." });
        await rerun.log.flush();
        expect((await readRunLog(dir, "run-2"))?.rows).toEqual([...rerun.run.rows]);
        expect((await unrecordedRuns(dir)).map(({ head }) => head.run)).toEqual(recorded ? [] : ["run-1"]);
        await rerun.log.close(true);
    });

    it("reads and removes the shared log a build before per-run logs left behind", async () => {
        const dir = await unit();
        const head = { run: "run-1", startedAt: 1, rows: opening };
        await writeFile(join(dir, "running.jsonl"), `${JSON.stringify({ head })}\n`);
        expect(await readRunLog(dir, "run-2")).toBeUndefined();
        await removeRunLog(dir, "run-2");
        expect(await readRunLog(dir, "run-1")).toEqual(head);
        await removeRunLog(dir, "run-1");
        expect(await readdir(dir)).toEqual([]);
    });

    // The record refused the settled rows: whoever writes this conversation's record next writes them first.
    it("is kept under its run's name when the record refused the turn, oldest first among those", async () => {
        const dir = await unit();
        // Distinct start times: two runs opened back to back can share a millisecond, and then age cannot order them.
        const first = loggedRun(dir, "run-a", 1_000);
        first.run.push({ kind: "delta", text: "first" });
        await first.log.close(false);
        const second = loggedRun(dir, "run-b", 2_000);
        second.run.push({ kind: "delta", text: "second" });
        await second.log.close(false);
        const kept = await unrecordedRuns(dir);
        expect(kept.map(({ head }) => [head.run, head.rows.at(-1)?.text])).toEqual([
            ["run-a", "first"],
            ["run-b", "second"],
        ]);
        await kept[0]?.remove();
        expect((await unrecordedRuns(dir)).map(({ head }) => head.run)).toEqual(["run-b"]);
    });

    it("says a write it could not make once, and the run goes on unlogged", async () => {
        const dir = join(await unit(), "file-not-dir");
        await writeFile(dir, "");
        const { run, log, warned } = loggedRun(dir);
        run.push({ kind: "delta", text: "still runs" });
        await log.close(true);
        expect(warned).toHaveLength(1);
        expect(run.rows.at(-1)?.text).toBe("still runs");
    });
});

// The log of a turn whose agent is held outside the daemon says how far into the agent's output its rows go.
describe("a run's marks", () => {
    const standing: RunMark["standing"] = { writing: false, steerRows: [], steeredRows: [], unplaced: [] };
    const markOf = (at: number, rows: number): RunMark => ({ at, rows, standing, said: { count: 0, waiting: [] } });

    // A logged run whose mark is where the test puts it, or nowhere while the rows are ahead.
    const marked = async () => {
        const dir = await unit();
        const { run, log } = loggedRun(dir);
        let at: number | undefined = 0;
        log.marked(() => (at === undefined ? undefined : markOf(at, run.rows.length)));
        return { dir, run, log, reach: (to: number | undefined) => void (at = to) };
    };

    it("reads back the rows as they stood at the last mark, not those drawn after it", async () => {
        const { dir, run, log, reach } = await marked();
        reach(10);
        run.push({ kind: "delta", text: "Reading." });
        await log.flush();
        const atTen = structuredClone([...run.rows]);
        reach(undefined);
        run.push({ kind: "delta", text: " And half of the next" });
        await log.flush();
        expect(await readMarkedRunLog(dir, run.id)).toEqual({ rows: atTen, mark: markOf(10, 2) });
        // What a boot that takes nobody over records is everything drawn, by a build that knows marks or one that does not.
        expect((await readRunLog(dir, run.id))?.rows).toEqual([...run.rows]);
        await log.close(true);
    });

    it("settles once what was drawn is on disk under a mark, and gives up waiting for one after the time given", async () => {
        const { dir, run, log, reach } = await marked();
        reach(undefined);
        run.push({ kind: "delta", text: "Reading." });
        await log.settled(5);
        expect(await readMarkedRunLog(dir, run.id)).toBeUndefined();
        const settled = log.settled(60_000);
        reach(7);
        log.moved();
        await settled;
        expect((await readMarkedRunLog(dir, run.id))?.mark.at).toBe(7);
        await log.close(true);
    });

    it("a run gone on with opens on its rows and its mark, before anything is drawn", async () => {
        const dir = await unit();
        const mark = markOf(42, 1);
        const log = openRunLog(dir, { run: "run-1", startedAt: 1, rows: opening }, () => undefined, 60_000, mark);
        await log.flush();
        expect(await readMarkedRunLog(dir, "run-1")).toEqual({ rows: opening, mark });
        expect(await readMarkedRunLog(dir, "run-2")).toBeUndefined();
        await log.close(true);
        expect(await readdir(dir)).toEqual([]);
    });

    it("takes no mark whose count of rows is not the rows there", async () => {
        const dir = await unit();
        const log = openRunLog(dir, { run: "run-1", startedAt: 1, rows: opening }, () => undefined, 60_000, markOf(42, 3));
        await log.flush();
        expect(await readMarkedRunLog(dir, "run-1")).toBeUndefined();
        await log.close(true);
    });
});
