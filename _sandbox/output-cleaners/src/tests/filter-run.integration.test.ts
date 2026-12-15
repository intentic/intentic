import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { filterRun, retainIn } from "../agent-output-filter.mjs";
import { CACHE_MARKER } from "../cleaners.mjs";
import { parseStatsFile, summarizeStats } from "../stats/filter-stats.mjs";
import { estimateTokens } from "../token-estimate.mjs";

// filterRun is the sandbox pane pipeline's whole pass, so these
// pin what it keeps under logsDir and that a keeping failure never costs the trim itself.

const dirs: string[] = [];
const tempDir = (): string => {
    const dir = mkdtempSync(join(tmpdir(), "output-cleaners-"));
    dirs.push(dir);
    return dir;
};

afterEach(() => {
    for (const dir of dirs.splice(0)) {
        rmSync(dir, { recursive: true, force: true });
    }
});

// Past the generic cap (30 head, an elision marker and 50 tail of anything over 100 lines), so the footer names the
// retained raw text.
const LONG = `${Array.from({ length: 300 }, (_, index) => `progress ${index % 2 === 0 ? "started" : "finished"} ${index}`).join("\n")}\n`;

test("keeps the raw text a footer names and ledgers one row per command", () => {
    const logsDir = tempDir();
    const { out, heldOut } = filterRun(LONG, { command: "./build.sh", logsDir, runName: "s1-call1.log", sessionKey: "s1", now: () => 1234 });
    expect(heldOut).toBe(false);
    const retained = join(logsDir, "raw-output", "s1-call1.log");
    expect(out).toContain(`300 lines filtered to 81 · full: retrieve-output ${retained} [pattern]`);
    expect(readFileSync(retained, "utf8")).toBe(LONG.trimEnd());
    const rows = parseStatsFile(readFileSync(join(logsDir, "filter-stats.jsonl"), "utf8"));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ ts: 1234, command: "./build.sh", exit: "0", rawBytes: LONG.length, emittedBytes: out.length, heldOut: false });
    // Tokens as the estimate counts them, so the savings report weighs padding and base64 at what they cost.
    expect(rows[0]).toMatchObject({ rawTokens: estimateTokens(LONG), emittedTokens: estimateTokens(out) });
});

test("a held-out command reaches the model untrimmed, keeps no raw copy, and is ledgered as the control", () => {
    const logsDir = tempDir();
    const { out, heldOut, stages } = filterRun(LONG, { command: "./build.sh", logsDir, runName: "s1-call2.log", holdout: 0.5, random: () => 0.1 });
    expect(heldOut).toBe(true);
    expect(out).toBe(LONG);
    expect(stages).toEqual([]);
    expect(existsSync(join(logsDir, "raw-output"))).toBe(false);
    const rows = parseStatsFile(readFileSync(join(logsDir, "filter-stats.jsonl"), "utf8"));
    expect(rows[0]).toMatchObject({ heldOut: true, rawBytes: LONG.length, emittedBytes: LONG.length, stageBytes: {} });
});

test("a ledger that cannot be written costs the ledger, never the trim", () => {
    const blocker = join(tempDir(), "not-a-dir");
    writeFileSync(blocker, "a file where the logs directory should be");
    const { out } = filterRun(LONG, { command: "./build.sh", logsDir: join(blocker, "logs"), runName: "s1-call3.log" });
    expect(out).toContain("300 lines filtered to 81");
    expect(out).not.toContain("retrieve-output");
});

test("the same output twice in one session collapses to a pointer at the first", () => {
    const logsDir = tempDir();
    const body = `${Array.from({ length: 60 }, (_, index) => `row ${index} of a report that repeats verbatim`).join("\n")}\n`;
    const first = filterRun(body, { command: "cat report.txt", logsDir, runName: "s2-a.log", sessionKey: "s2" });
    const second = filterRun(body, { command: "cat report.txt", logsDir, runName: "s2-b.log", sessionKey: "s2" });
    expect(first.out).toBe(body);
    expect(second.out).toBe(`${CACHE_MARKER}a previous run this session · retrieve-output ${join(logsDir, "raw-output", "s2-b.log")})\n`);
    expect(readdirSync(join(logsDir, "output-cache"))).toEqual(["s2.json"]);
});

// #72: in-process subagents share their parent's session id, so the pane log names the same session for all of them.
// Each agent's first run of a command is its own to see; a repeat collapses only for the agent that already saw it.
test("two subagents of one session each see a shared command's output in full the first time", () => {
    const logsDir = tempDir();
    const terminals = join(logsDir, "terminals");
    const filter = fileURLToPath(new URL("../agent-output-filter.mjs", import.meta.url));
    const body = `${Array.from({ length: 60 }, (_, index) => `rule ${index} of the setup every subagent was told to read`).join("\n")}\n`;
    const run = (pane: string, agent: string): string =>
        spawnSync("node", [filter, "cat rules.md", "0", "0", join(terminals, `agent-s3-${pane}.log`), "", agent], {
            input: body,
            encoding: "utf8",
            env: { PATH: process.env["PATH"] ?? "", INTENTIC_TERMINAL_LOGS_DIR: terminals },
        }).stdout;
    expect(run("%1", "a1")).toBe(body);
    expect(run("%2", "a2")).toBe(body);
    // The parent, with no agent id, has not seen it either.
    expect(run("%3", "")).toBe(body);
    // Each agent's own repeat still collapses.
    expect(run("%4", "a1")).toContain(CACHE_MARKER);
    expect(readdirSync(join(logsDir, "output-cache")).toSorted()).toEqual(["agent-s3.json", "agent-s3~a1.json", "agent-s3~a2.json"]);
});

test("reading a pointer's kept output is never collapsed, however often it is read", () => {
    const logsDir = tempDir();
    const body = `${Array.from({ length: 60 }, (_, index) => `kept line ${index} that a pointer named`).join("\n")}\n`;
    const kept = join(logsDir, "raw-output", "s4-a.log");
    for (const command of [`retrieve-output ${kept}`, `retrieve-output ${kept}`, `cat ${kept}`, `cat ${kept}`]) {
        expect(filterRun(body, { command, logsDir, runName: "s4-b.log", sessionKey: "s4" }).out).not.toContain(CACHE_MARKER);
    }
});

test("without a logs directory nothing is kept and the trim still happens", () => {
    const { out } = filterRun(LONG, { command: "./build.sh" });
    expect(out).toContain("--- [exit 0, 0s] 300 lines filtered to 81\n");
});

test("new stages ledger their own savings and remain absent from holdout rows", () => {
    const logsDir = tempDir();
    const samples = [
        {
            id: "templates",
            command: "node worker.js",
            raw: Array.from({ length: 30 }, (_, index) => `INFO worker processed job ${index} in ${index}ms`).join("\n"),
        },
        {
            id: "csv-schema",
            command: "gh api",
            raw: JSON.stringify(Array.from({ length: 20 }, (_, identifier) => ({ identifier, description: "ready", enabled: true }))),
        },
        {
            id: "search",
            command: "rg -n match",
            raw: Array.from({ length: 200 }, (_, index) => `src/file${index % 4}.ts:${index + 1}:match text`).join("\n"),
        },
    ];
    for (const sample of samples) {
        const options = { command: sample.command, enabled: new Set([sample.id]), logsDir, runName: `${sample.id}.log`, now: () => 1234 };
        const cleaned = filterRun(sample.raw, options);
        expect(cleaned.stages.find((stage) => stage.id === sample.id)?.saved).toBeGreaterThan(0);
        const held = filterRun(sample.raw, { ...options, holdout: 1, random: () => 0 });
        expect(held.out).toBe(sample.raw);
        expect(held.stages).toEqual([]);
    }
    const rows = parseStatsFile(readFileSync(join(logsDir, "filter-stats.jsonl"), "utf8"));
    expect(rows).toHaveLength(6);
    for (const [index, sample] of samples.entries()) {
        expect(rows[index * 2]?.stageBytes?.[sample.id]).toBeGreaterThan(0);
        expect(rows[index * 2 + 1]?.stageBytes).toEqual({});
    }
    const summary = summarizeStats(rows);
    expect(summary.holdout).toEqual({ cleaned: 3, heldOut: 3 });
    for (const sample of samples) {
        expect(summary.perCleaner.find((stage) => stage.id === sample.id)?.savedTokens).toBeGreaterThan(0);
    }
});

// What a command declares of its own output is ledgered in both arms, so the holdout can compare re-reads with and
// without the bounded pass (bounded-output.mjs).
test("ledgers whether a command bounded its own output, in both arms", () => {
    const logsDir = tempDir();
    const forty = `${Array.from({ length: 40 }, (_, index) => `src/a.ts:${index}:match`).join("\n")}\n`;
    filterRun(forty, { command: "rg -n match | head -40", logsDir, runName: "b1.log" });
    filterRun(LONG, { command: "cargo build | head -20", logsDir, runName: "b2.log" });
    filterRun(LONG, { command: "./build.sh", logsDir, runName: "b3.log" });
    filterRun(forty, { command: "rg -n match | head -40", logsDir, runName: "b4.log", holdout: 1, random: () => 0 });
    const rows = parseStatsFile(readFileSync(join(logsDir, "filter-stats.jsonl"), "utf8"));
    expect(rows.map((row) => row.bounded)).toEqual([true, false, undefined, true]);
    expect(rows[3]).toMatchObject({ heldOut: true });
});

// One raw-output directory serves the whole sandbox: 30 files were minutes of a busy fleet's commands, and a footer's
// path was gone before the agent followed it (the shinobi-society audit, 2026-11-17).
test("raw-output retention keeps the newest 500 files, the one just written among them", () => {
    const dir = tempDir();
    for (let index = 0; index < 505; index += 1) {
        writeFileSync(join(dir, `old-${index}.log`), "x");
        utimesSync(join(dir, `old-${index}.log`), index + 1, index + 1);
    }
    expect(retainIn(dir, "new.log", [])("fresh")).toBe(join(dir, "new.log"));
    const kept = readdirSync(dir);
    expect(kept.length).toBe(500);
    expect(kept).toContain("new.log");
    expect(kept).not.toContain("old-5.log");
    expect(kept).toContain("old-6.log");
});

// Under node, as the sandbox runs the bin: V8's regex engine ran out of stack on the wide-run pattern over a run of a few
// million characters (bun's never does, so an in-process test could not see it), and the whole 8 MB went to the agent.
test("an unbroken run of millions of characters comes back cut under node, not raw", () => {
    const filter = fileURLToPath(new URL("../agent-output-filter.mjs", import.meta.url));
    const ran = spawnSync("node", [filter, "cat dist/app.js.map", "0", "0"], {
        input: `${"x".repeat(8_000_000)}\n`,
        encoding: "utf8",
        env: { PATH: process.env["PATH"] ?? "" },
        maxBuffer: 64 * 1024 * 1024,
    });
    expect(ran.status).toBe(0);
    expect(ran.stdout).toMatch(/… \d+ chars elided …/);
    expect(ran.stdout.length).toBeLessThan(1_000);
});
