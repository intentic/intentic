// Pins how the ledger reads a session: which note is which check (from the code that writes it), what counts as acting
// on a note, fixing it, or finding it anyway, and how the daemon's spans become a check's wait.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { zstdCompressSync } from "node:zlib";
import { compileNotes, findingsOf, ruleParts, splitNotes } from "./catalog.mjs";
import { judgeSession, newTally, TYPECHECK, writes } from "./judge.mjs";
import { commandWords, mentionsIn, runnable, used, usesOf } from "./mentions.mjs";
import { deltaLines, markdownOf } from "./report.mjs";
import { runLedger } from "./run.mjs";
import { readSession } from "./sessions.mjs";
import { bucketValue, labelAt, longest, quantile, readRollups } from "./spans.mjs";
import { openingOf } from "./source-notes.mjs";

const root = mkdtempSync(join(tmpdir(), "ledger-test-"));
// The workspace root as the sandbox's records spell it inside a note or a call's input: text under test, not a location.
const WORK = "/work"; // path-literals: content, the records' own spelling of the root, matched as text
after(() => rmSync(root, { recursive: true, force: true }));

// The code that writes the notes, cut to the literals the catalog names.
const SOURCES = {
    "_sandbox/sandbox/src/agent/verification/agent-diagnostics.ts": [
        "// TypeScript diagnostics for this turn's changes, said once at the Stop",
        'const unavailable = "Type diagnostics are unavailable for this edit: the checker could not load.";',
        "const said = `${language} diagnostics for ${file} after ${how}:\\n${errors}`;",
        "const end = `TypeScript diagnostics for this turn's changes (${files.length} file${files.length === 1 ? \"\" : \"s\"} checked as the turn ended):\\n${errors}`;",
    ].join("\n"),
    "_sandbox/sandbox/src/rules/file-edited.ts": [
        "const ran = `\"${rule.label}\" on ${relative} after ${how}:\\n${output}`;",
        'const failed = `"${rule.label}" could not run on ${relative} after ${how} (\\`${command}\\`): ${output}. That is not a verdict on the file.`;',
    ].join("\n"),
    "_sandbox/sandbox/src/agent/run/turn-checks.ts": [
        'const found = "As this turn ends, the checks the repositories you changed declare for that moment ran once on your change, and attribute these findings to it:";',
        'const unrun = "As this turn ends, the checks the repositories you changed declare for that moment were to run once on your change, and could not:";',
    ].join("\n"),
    "_sandbox/sandbox/src/agent/run/spend/meter-line.ts": 'const PREFIX = "[harness]";\nexport const meterText = (parts) => `${PREFIX} ${parts.join(" · ")}`;',
    "_sandbox/sandbox/src/agent/prompt/guidance.ts": 'export const GUIDANCE_TITLE = "Working in this sandbox";',
    "_shared/sandbox-contract/src/events/agent-ui.ts": 'export const TURN_CHECKS_SOURCE = "turn checks";',
};
const read = (path) => SOURCES[path];
const HISTORY = [{ at: 0, checks: [{ when: "edit", run: "node _tools/oxlint/lint-edit.mjs {file}", label: "Lint the edit" }, { when: "turn", run: "node _tools/scripts/verify/verify-turn.mjs", label: "CI push checks" }] }];
const COMMANDS = new Map(HISTORY[0].checks.map((check) => [check.label, check.run]));

test("an opening is read from the literal that writes it: placeholders become captures, comments and other literals do not count", () => {
    const source = SOURCES["_sandbox/sandbox/src/agent/verification/agent-diagnostics.ts"];
    const pattern = openingOf(source, " diagnostics for ", { language: "TypeScript" });
    const match = new RegExp(`^(?:${pattern})`, "u").exec(`TypeScript diagnostics for ${WORK}/intentic/a.ts after this edit:\n${WORK}/a.ts:1:1: error TS2307: x`);
    assert.equal(match?.groups.file, `${WORK}/intentic/a.ts`);
    assert.equal(match?.groups.how, "this edit");
    assert.equal(new RegExp(`^(?:${pattern})`, "u").test("Python diagnostics for a.py after this edit:"), false);
    // The comment's words are not a literal: the opening comes from the template below it.
    assert.match(openingOf(source, "TypeScript diagnostics for this turn"), /checked as the turn ended/u);
    assert.equal(openingOf(source, "words no literal holds"), undefined);
    // A constant written into a template is part of the opening.
    assert.equal(openingOf(SOURCES["_sandbox/sandbox/src/agent/run/spend/meter-line.ts"], "[harness]"), "\\[harness\\]");
});

test("a catalogued note whose words left the code is reported missing, and its text falls to unclassified", () => {
    const { notes, missing } = compileNotes(read);
    assert.ok(missing.some((entry) => entry.id === "checklist-close"));
    const parts = splitNotes("Your task list still has 2 open items:\n- a", notes);
    assert.equal(parts.length, 1);
    assert.equal(parts[0].note, undefined);
});

test("one hook text holding several notes is split at each opening, a split note keyed by its label", () => {
    const { notes } = compileNotes(read);
    const text = [
        `TypeScript diagnostics for ${WORK}/intentic/a.ts after this edit:`,
        `${WORK}/intentic/a.ts:3:1: error TS2304: Cannot find name 'x'.`,
        "",
        '"Lint the edit" on intentic/a.ts after this edit:',
        "  _x/a.ts:3:1  anti-slop(no-runtime-typeof)",
    ].join("\n");
    const parts = splitNotes(text, notes);
    assert.deepEqual(
        parts.map((part) => [part.note.id, part.groups.label ?? part.groups.file]),
        [
            ["ts-per-edit", `${WORK}/intentic/a.ts`],
            ["edit-rule", "Lint the edit"],
        ],
    );
    assert.deepEqual(findingsOf(parts[0].text), [{ file: `${WORK}/intentic/a.ts`, key: "error TS2304: Cannot find name 'x'.", check: undefined }]);
    const turn = 'header\n\n"CI push checks" in intentic:\n✗ dead-code: _editor/x.ts:4 unused export\n\n"Other" could not run (`x`): did not finish within 180s.';
    assert.deepEqual(
        ruleParts(turn).map(({ label, repo, unrun }) => [label, repo, unrun]),
        [
            ["CI push checks", "intentic", false],
            ["Other", undefined, true],
        ],
    );
});

test("acting on a note through a shell command needs the command to write the file, not merely name it", () => {
    assert.equal(writes({ name: "Bash", command: "cd x && bun test a.test.ts 2>&1 | tail -5" }, `${WORK}/a.test.ts`), false);
    assert.equal(writes({ name: "Bash", command: "sed -i 's/a/b/' src/a.test.ts" }, `${WORK}/src/a.test.ts`), true);
    assert.equal(writes({ name: "Bash", command: "cat > src/a.ts <<'EOF'\nx\nEOF" }, "src/a.ts"), true);
    assert.equal(writes({ name: "Edit", file: `${WORK}/intentic/_x/a.ts` }, "_x/a.ts"), true);
    assert.equal(writes({ name: "Edit", file: `${WORK}/intentic/_x/ba.ts` }, "_x/a.ts"), false);
});

test("an own check is what a command runs, not what a script or a search inside it names", () => {
    assert.equal(TYPECHECK.test(runnable("cd x && pnpm typecheck 2>&1 | tail")), true);
    assert.equal(TYPECHECK.test(runnable('rg -n "tsc --noEmit" src')), false);
    assert.equal(TYPECHECK.test(runnable("python3 - <<'EOF'\nprint('run tsc')\nEOF\nls")), false);
    assert.equal(runnable("cat > a <<EOF\ntsc\nEOF\nnode --test x").includes("node --test x"), true);
});

// A Claude Code session, as the rows the ledger reads.
const T0 = Date.parse("2026-12-10T10:00:00Z");
const at = (seconds) => new Date(T0 + seconds * 1000).toISOString();
const prompt = (s, text) => ({ type: "user", timestamp: at(s), message: { role: "user", content: text } });
const call = (s, id, name, input) => ({ type: "assistant", timestamp: at(s), message: { content: [{ type: "tool_use", id, name, input }] } });
const result = (s, id, text) => ({ type: "user", timestamp: at(s), message: { content: [{ type: "tool_result", tool_use_id: id, content: text }] } });
const hook = (s, id, event, text) => ({ type: "attachment", timestamp: at(s), attachment: { type: "hook_additional_context", hookEvent: event, hookName: `${event}:x`, toolUseID: id, content: [text] } });
const stop = (s, texts) => ({ type: "system", subtype: "stop_hook_summary", timestamp: at(s), hookAdditionalContext: texts });
const TS_NOTE = `TypeScript diagnostics for ${WORK}/intentic/_x/a.ts after this edit:\n${WORK}/intentic/_x/a.ts:3:1: error TS2304: Cannot find name 'x'.`;
const LINT_NOTE = '"Lint the edit" on intentic/_x/b.ts after this edit:\n  _x/b.ts:9:2  anti-slop(no-runtime-typeof)';
const TURN_NOTE = 'As this turn ends, the checks the repositories you changed declare for that moment ran once on your change, and attribute these findings to it:\n\n"CI push checks" in intentic:\n✗ dead-code: _x/c.ts:1 unused export';

const SESSION = [
    { type: "api-request-blob", message: "skipped unparsed" },
    prompt(0, "fix it"),
    { type: "attachment", timestamp: at(0), attachment: { type: "prompt_snapshot", systemPrompt: ["# Harness\nbase\n\n## Working in this sandbox\n0123456789"] } },
    call(1, "e1", "Edit", { file_path: `${WORK}/intentic/_x/a.ts` }),
    result(3, "e1", "ok"),
    hook(3, "e1", "PostToolUse", `${TS_NOTE}\n\n${LINT_NOTE}\n\n[harness] context 1k tokens`),
    call(4, "b1", "Bash", { command: "cd _x && bun test a.test.ts 2>&1 | tail" }),
    result(5, "b1", "pass"),
    call(6, "e2", "Edit", { file_path: `${WORK}/intentic/_x/a.ts` }),
    result(6.5, "e2", "ok"),
    hook(6.5, "e2", "PostToolUse", "Something no catalogue entry knows 42 times."),
    call(7, "b2", "Bash", { command: "pnpm typecheck" }),
    result(20, "b2", "_x/c.ts(1,1): error TS1: unrelated"),
    hook(40, undefined, "Stop", TURN_NOTE),
    stop(40, [TURN_NOTE]),
    call(41, "e3", "Edit", { file_path: `${WORK}/intentic/_x/c.ts` }),
    result(41.2, "e3", "ok"),
    stop(42, []),
];

const writeLines = (path, rows, compress = false) => {
    const text = `${rows.map((row) => JSON.stringify(row)).join("\n")}\n`;
    writeFileSync(path, compress ? zstdCompressSync(Buffer.from(text)) : text);
};

test("a session's notes are judged: acted, fixed and found anyway, a Stop's words once, the unknown kept as unclassified", async () => {
    const path = join(root, "session.jsonl");
    writeLines(path, SESSION);
    const { notes } = compileNotes(read);
    const session = await readSession(path, { since: T0 - 1, until: T0 + 3_600_000, systemShare: (system) => system.join("").length - system.join("").indexOf("## Working") });
    const tally = newTally();
    judgeSession(session.events, { notes, commands: COMMANDS, cutover: T0 + 3_600_000, isolated: true }, tally);
    const ts = tally.rows.get("ts-per-edit");
    assert.deepEqual([ts.found, ts.acted, ts.fixed, ts.surfaced, ts.surfacedExact], [1, 1, 1, 1, 0]);
    assert.deepEqual(ts.surfacedBy, { tests: 1, typecheck: 1 });
    const lint = tally.rows.get("edit-rule:Lint the edit");
    assert.deepEqual([lint.found, lint.acted, lint.fixed], [1, 0, 0]);
    const turn = tally.rows.get("turn-checks:CI push checks");
    assert.deepEqual([turn.notes, turn.found, turn.acted, turn.fixed], [1, 1, 1, 1]);
    assert.equal(tally.innerFindings.get("turn-checks:CI push checks › dead-code"), 1);
    assert.equal(tally.unclassified.get("PostToolUse | Something no catalogue entry knows # times."), 1);
    assert.equal(tally.rows.get("meter").notes, 1);
    // Each edit call's time to its result; a Stop waited from the last thing the model said or got.
    assert.deepEqual(tally.waits.get("edit:before:ts"), [2000, 500, 200]);
    assert.deepEqual(tally.waits.get("stop:before:checked"), [20_000, 800]);
    assert.equal(tally.turns.length, 1);
    assert.equal(tally.turns[0].system, "## Working in this sandbox\n0123456789".length);
    assert.equal(tally.turns[0].stop, TURN_NOTE.length);
});

test("spans fold into per-label histograms, a rule id read back to its label as of the span", async () => {
    const path = join(root, "perf-rollups.jsonl");
    // Bucket 67 reads as about 1.01 s (perf-histogram.ts: 0.01 ms · 2^((i − 0.5)/4)).
    const row = { at: "2026-12-10T10:00:00.000Z", op: "edit.rule", subject: "repo-check-intentic-1", count: 3, totalMs: 3300, minMs: 1000, maxMs: 1200, v: 1, b0: 67, b: [3] };
    writeLines(path, [row, row, { ...row, op: "turn.check", subject: "repo-check-intentic-2 failed", count: 1, totalMs: 95_000, minMs: 95_000, maxMs: 95_000, b0: 97, b: [1] }]);
    const cells = await readRollups([path], { since: T0 - 1, until: T0 + 1, cutover: T0 + 10, labels: (repo, index, moment, when) => labelAt(HISTORY, index, moment, when) });
    const lint = cells.get("edit.rule · Lint the edit|all");
    assert.equal(lint.count, 3);
    assert.equal(quantile(lint, 0.5), bucketValue(67));
    assert.equal(cells.get("turn.check · CI push checks · failed|before").totalMs, 95_000);
    assert.equal(longest(lint, 1).count, 1);
    // A rule's index read against the list that had a check of that moment at it.
    const history = [
        { at: 0, checks: [{ when: "edit", label: "A" }, { when: "turn", label: "B" }, { when: "turn", label: "C" }] },
        { at: 100, checks: [{ when: "edit", label: "A" }, { when: "turn", label: "B" }] },
    ];
    assert.equal(labelAt(history, 3, 150, "turn"), "C");
    assert.equal(labelAt(history, 2, 150, "turn"), "B");
});

test("what the prompt names is matched to what turns ran", () => {
    const mentions = mentionsIn("Search with `rg`, never `grep -r`. Use the `wait` tool, `agents show <id>`, `mcp__web__browser_navigate`, the `intentic` skill and `/tmp`.", (name) => ["rg", "grep", "agents"].includes(name));
    assert.deepEqual(mentions.map(({ id }) => id).toSorted(), ["command:agents show", "command:grep", "command:rg", "mcp:web", "skill:intentic", "tool:mcp__web__browser_navigate", "tool:wait"]);
    assert.deepEqual([...commandWords("cd x && FOO=1 nice -n 10 rg -n y | head; agents show a")].toSorted(), ["agents", "agents show", "cd", "cd x", "head", "rg"]);
    const uses = new Set([...usesOf({ name: "mcp__subagents__wait" }), ...usesOf({ name: "Bash", command: "cat /root/.claude/skills/intentic/SKILL.md" })]);
    assert.equal(used({ id: "tool:wait", kind: "tool", name: "wait" }, uses), true);
    assert.equal(used({ id: "skill:intentic", kind: "skill", name: "intentic" }, uses), true);
    assert.equal(used({ id: "command:rg", kind: "command", name: "rg" }, uses), false);
});

test("a run over a records tree writes every section, and the next run says what changed", async () => {
    const sessions = join(root, "sessions");
    const history = join(root, "history");
    mkdirSync(sessions, { recursive: true });
    mkdirSync(join(history, "logs"), { recursive: true });
    mkdirSync(join(history, "conversations", "c1"), { recursive: true });
    writeLines(join(sessions, "s1.jsonl.zst"), SESSION, true);
    writeLines(join(history, "logs", "perf-rollups.jsonl"), [{ at: "2026-12-10T10:00:00.000Z", op: "edit.rule", subject: "repo-check-intentic-1", count: 2, totalMs: 500, minMs: 200, maxMs: 300, v: 1, b0: 72, b: [2] }]);
    writeFileSync(join(history, "conversations", "c1", "system-prompt.json"), JSON.stringify({ at: T0, runtime: "claude-code", sections: [{ source: "guidance", title: "Working in this sandbox", text: "## Working in this sandbox\n\nSearch with `rg`. Use `pnpm`." }] }));
    writeLines(
        join(history, "conversations", "c1", "transcript.jsonl.zst"),
        [
            { role: "user", sentAt: T0, text: "go", notes: [{ title: "Where this turn's files live", text: "## Where\n\nUse `git status`." }] },
            { role: "assistant", openedAt: T0 + 1, tools: [{ name: "Bash", category: "execute", target: "rg -n x src" }] },
            { role: "user", sentAt: T0 + 5, text: "again", notes: [] },
        ],
        true,
    );
    const options = { since: T0 - 1, until: T0 + 3_600_000, now: T0 + 3_600_000, repoRoot: root, sessionsRoot: sessions, historyRoot: history, read, checksHistory: HISTORY, isProgram: (name) => ["rg", "git"].includes(name) };
    const ledger = await runLedger(options);
    const lint = ledger.checks.find((check) => check.id === "edit-rule:Lint the edit");
    assert.equal(lint.runs.count, 2);
    assert.equal(lint.found, 1);
    assert.equal(ledger.sources.sessions.turns, 1);
    const rg = ledger.capabilities.find((row) => row.id === "command:rg");
    assert.deepEqual([rg.where, rg.otherLoops.turns, rg.otherLoops.used], ["system prompt", 2, 1]);
    const gitStatus = ledger.capabilities.find((row) => row.id === "command:git status");
    assert.equal(gitStatus.where, `turn note "Where this turn's files live"`);
    assert.equal(gitStatus.otherLoops.turns, 1);
    assert.ok(ledger.unclassified.some((row) => row.opening.includes("Something no catalogue entry knows")));
    const page = markdownOf(ledger, undefined);
    for (const heading of ["## Checks: what each costs and buys", "## Where agents wait", "## What each turn is told besides its prompt", "## What the prompt describes", "## Unclassified"]) {
        assert.ok(page.includes(heading), heading);
    }
    assert.match(page, /this is the first/u);
    const previous = { ...ledger, generatedAt: "2026-12-08T00:00:00.000Z", checks: ledger.checks.map((check) => (check.id === lint.id ? { ...check, found: 4 } : check)) };
    assert.ok(deltaLines(previous, ledger).some((line) => line.includes("Lint the edit") && line.includes("4 → 1")));
});
