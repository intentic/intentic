import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { filterRun, retainIn, retainOffLoop } from "../agent-output-filter.mjs";
import { CACHE_MARKER } from "../cleaners.mjs";
import { parseStatsFile } from "../stats/filter-stats.mjs";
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
test.each([
    ["on the filter's own process", async (dir: string) => retainIn(dir, "new.log", [])("fresh")],
    ["off the daemon's loop", async (dir: string) => await retainOffLoop(dir, "new.log", [], "fresh")],
])("raw-output retention %s keeps the newest 500 files, the one just written among them", async (_, retained) => {
    const dir = tempDir();
    for (let index = 0; index < 505; index += 1) {
        writeFileSync(join(dir, `old-${index}.log`), "x");
        utimesSync(join(dir, `old-${index}.log`), index + 1, index + 1);
    }
    expect(await retained(dir)).toBe(join(dir, "new.log"));
    expect(readFileSync(join(dir, "new.log"), "utf8")).toBe("fresh");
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
