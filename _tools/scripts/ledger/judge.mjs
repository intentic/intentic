// WHAT EACH NOTE BOUGHT, judged from what the agent did next in the same session. The definitions are conversation
// bear-4rkw's (2026-12-15, the first hand-run pass), kept so the numbers stay comparable, with two corrections:
// - "acted" through a shell command needs the command to name the file AND write something. That pass counted any
//   `>` as a write, so `bun test x.test.ts 2>&1 | tail` counted as acting on x.test.ts; here a redirect must be to a
//   file (`> path`, not `2>&1`), and an interpreter one-liner must itself call a write.
// - a turn-end note is "fixed" when every file it flagged was written after it and the same check's next note in the
//   session does not repeat a finding; that pass judged only per-edit notes, which re-run, by the second half alone.
import { basename, extname } from "node:path";
import { findingsOf, openingKey, ruleParts, splitNotes, unrunKind } from "./catalog.mjs";
import { runnable } from "./mentions.mjs";

// The agent's own checks: a typecheck, a test run, a linter, the repository's check runner.
export const TYPECHECK = /\b(?:tsc|tsgo|vue-tsc|typecheck|lsp\s+diag\w*|bun\s+check|svelte-check|astro\s+check)\b/u;
export const TESTRUN = /\b(?:vitest|bun\s+test|jest|pytest|cargo\s+test|pnpm\s+(?:-\S+\s+)*test|npm\s+test|node\s+--test|suites)\b/u;
export const PYCHECK = /\b(?:pyright|mypy|ruff|pytest)\b/u;
export const LINTRUN = /\b(?:oxlint|eslint|biome|lint-edit\.mjs|pnpm\s+(?:-\S+\s+)*lint)\b/u;
export const CHECKRUN = /(?:_tools\/checks\/run\.mjs|verify-turn\.mjs|\bpnpm\s+(?:-\S+\s+)*(?:checks|verify)\b)/u;

const EDIT_TOOLS = new Set(["Edit", "Write", "MultiEdit", "NotebookEdit"]);
// What agent-diagnostics.ts type-checks (its CHECKED_EXTENSIONS).
const TS_FILE = /\.(?:[cm]?[jt]sx?)$/u;
const PY_FILE = /\.pyi?$/u;
// A shell command that writes: an in-place edit, a redirect to a file, a copy or move, a patch, a checkout of the path.
const SHELL_WRITE =
    /\bsed\s+(?:-\S+\s+)*-i|\bperl\s+-\S*i|\bcat\s*>|\btee\b|(?<![\d&>])>{1,2}\s*(?![&\s])|\b(?:mv|cp|rm)\s|\b(?:apply_patch|patch)\b|\bgit\s+(?:checkout|restore|apply|mv|rm)\b|writeFileSync|writeFile\(|write_text|\.write\(|open\([^)]*["'][wa]\+?["']/u;
const CODE_WRITE = /writeFile|appendFile|\brm\(|rename\(|unlink\(/u;
// How many calls after a note "acted" looks at.
export const ACT_WINDOW = 5;

const norm = (path) => String(path ?? "").replace(/^\.\//u, "").replace(/^\/work\//u, "");
export const samePath = (a, b) => {
    const x = norm(a);
    const y = norm(b);
    return x !== "" && y !== "" && (x === y || x.endsWith(`/${y}`) || y.endsWith(`/${x}`));
};

/** Whether `call` writes the file at `file`: an edit call on it, or a command or script that names it and writes. */
export const writes = (call, file) => {
    if (EDIT_TOOLS.has(call.name)) {
        return samePath(call.file, file);
    }
    const name = basename(String(file));
    if (call.name === "Bash") {
        return (call.command ?? "").includes(name) && SHELL_WRITE.test(call.command ?? "");
    }
    if (call.name === "mcp__code__run") {
        return (call.code ?? "").includes(name) && CODE_WRITE.test(call.code ?? "");
    }
    return false;
};

// What a row's check looks at: types, python, lint or the repository's own checks; undefined for a note of no kind.
const kindOf = (row, commands) => {
    if (row.startsWith("ts-")) {
        return "types";
    }
    if (row === "python") {
        return "python";
    }
    const command = commands.get(row.slice(row.indexOf(":") + 1)) ?? "";
    return /oxlint|lint/u.test(command) ? "lint" : /checks\/run\.mjs|verify/u.test(command) ? "checks" : undefined;
};

// The agent's own runs that answer what a kind of check answers: what would surface its finding anyway.
const OWN_CHECKS = { types: { typecheck: TYPECHECK, tests: TESTRUN }, python: { typecheck: PYCHECK, tests: TESTRUN }, lint: { lint: LINTRUN }, checks: { checks: CHECKRUN } };

const keysOf = (text, files) => {
    const found = findingsOf(text);
    if (found.length > 0) {
        return { count: found.length, keys: new Set(found.map(({ file, key }) => `${basename(file ?? files[0] ?? "")}|${key}`)), checks: found.map(({ check }) => check).filter(Boolean) };
    }
    const lines = text
        .split("\n")
        .slice(1)
        .map((line) => line.trim().replace(/\b\d+\b/gu, "#"))
        .filter(Boolean)
        .slice(0, 20);
    return { count: 1, keys: new Set(lines.map((line) => `${basename(files[0] ?? "")}|${line}`)), checks: [] };
};

// One note part as the record the judgement reads.
const recordOf = (part, row, verdict, at, index, turn) => {
    if (verdict === "unrun") {
        return { row, verdict, at, index, turn, unrun: unrunKind(part.text), files: [], keys: new Set(), count: 0, checks: [] };
    }
    const capture = part.note.files;
    const files =
        capture === "body"
            ? [...new Set(findingsOf(part.text).flatMap(({ file }) => (file === undefined ? [] : [file])))]
            : capture === undefined || part.groups[capture] === undefined
              ? []
              : [part.groups[capture]];
    return { row, verdict, at, index, turn, files, ...keysOf(part.text, files) };
};

// A note's parts as rows: a split note by its label, a turn-checks note by each repository check in it.
const rowsOfPart = (part) => {
    const { note } = part;
    if (note.id === "turn-checks") {
        return ruleParts(part.text).map((rule) => ({ row: `turn-checks:${rule.label}`, verdict: rule.unrun ? "unrun" : note.verdict, part: { ...part, text: rule.text } }));
    }
    const row = note.split === undefined ? note.id : `${note.id}:${part.groups[note.split] ?? "?"}`;
    return [{ row, verdict: note.verdict, part }];
};

const push = (map, key, value) => {
    const list = map.get(key);
    if (list === undefined) {
        map.set(key, [value]);
    } else {
        list.push(value);
    }
};

const add = (map, key, value) => map.set(key, (map.get(key) ?? 0) + value);

/** A fresh accumulator for `judgeSession`. */
export const newTally = () => ({
    // row → { notes, chars, records: per-record verdicts folded below }
    rows: new Map(),
    unclassified: new Map(),
    // "edit:before:ts" → latencies (ms) of edit calls, "stop:after" → Stop waits
    waits: new Map(),
    opportunities: new Map(),
    // per main-session turn: injected characters by kind
    turns: [],
    reminders: new Map(),
    innerFindings: new Map(),
    sessions: 0,
    sidechains: 0,
});

const rowOf = (tally, row, name) => {
    let entry = tally.rows.get(row);
    if (entry === undefined) {
        entry = { name, notes: 0, chars: 0, found: 0, findings: 0, acted: 0, actedTurn: 0, fixed: 0, surfaced: 0, surfacedExact: 0, ranItself: 0, surfacedBy: {}, unrun: {}, firstAt: undefined, lastAt: undefined };
        tally.rows.set(row, entry);
    }
    return entry;
};

// The turn each event belongs to (a prompt opens one) and the calls in order.
const timelineOf = (events) => {
    const turnOf = [];
    let turn = 0;
    for (const event of events) {
        if (event.k === "prompt") {
            turn += 1;
        }
        turnOf.push(turn);
    }
    const calls = [];
    const results = new Map();
    events.forEach((event, index) => {
        if (event.k === "call") {
            calls.push(index);
        } else if (event.k === "result") {
            results.set(event.id, event);
        }
    });
    return { turnOf, calls, results };
};

// One note part counted against its row (or rows, for a turn-checks note) and recorded when it carries a verdict.
const countPart = ({ part, length, at, index, event, turn }, told, records, tally) => {
    if (part.note === undefined) {
        add(tally.unclassified, `${at} | ${openingKey(part.text)}`, 1);
        add(told.byRow, "unclassified", length);
        return;
    }
    for (const { row, verdict, part: piece } of rowsOfPart(part)) {
        const chars = piece === part ? length : piece.text.length;
        const entry = rowOf(tally, row, part.note.name);
        entry.notes += 1;
        entry.chars += chars;
        entry.firstAt = Math.min(entry.firstAt ?? event.ts, event.ts);
        entry.lastAt = Math.max(entry.lastAt ?? 0, event.ts);
        add(told.byRow, row, chars);
        if (verdict === "found" || verdict === "unrun") {
            records.push(recordOf(piece, row, verdict, at, index, turn));
        }
    }
};

// The texts an event said, with where: a hook's, or a Stop summary's. A Stop's words reach the session twice, as an
// attachment and in the Stop's summary, so a Stop text is said once per turn (`seen`).
const saidBy = (event, seen) => {
    const said = event.k === "hook" ? [{ text: event.text, at: event.at, chars: event.chars }] : event.k === "stop" ? event.texts.map((text) => ({ text, at: "Stop", chars: text.length })) : [];
    return said.filter(({ text, at }) => {
        if (at !== "Stop") {
            return true;
        }
        const fresh = !seen.has(text);
        seen.add(text);
        return fresh;
    });
};

// Every note said in the session, split and recorded, and the characters each turn was told.
const collectNotes = (events, timeline, ctx, tally) => {
    const records = [];
    const perTurn = new Map();
    const stopTexts = new Map();
    events.forEach((event, index) => {
        const turn = timeline.turnOf[index];
        const seen = stopTexts.get(turn) ?? new Set();
        stopTexts.set(turn, seen);
        const told = perTurn.get(turn) ?? { hook: 0, stop: 0, byRow: new Map() };
        perTurn.set(turn, told);
        for (const { text, at, chars } of saidBy(event, seen)) {
            const parts = splitNotes(text, ctx.notes);
            parts.forEach((part, partIndex) => {
                // The clipped tail of a long hook text is the last part's.
                const length = part.text.length + (partIndex === parts.length - 1 ? Math.max(0, chars - text.length) : 0);
                told[at === "Stop" ? "stop" : "hook"] += length;
                countPart({ part, length, at, index, event, turn }, told, records, tally);
            });
        }
    });
    return { records, perTurn };
};

// Acted, fixed and surfaced anyway, for one finding record.
const judgeRecord = (record, records, events, timeline, ctx) => {
    const { calls, turnOf, results } = timeline;
    const later = calls.filter((index) => index > record.index);
    const laterInTurn = later.filter((index) => turnOf[index] === record.turn);
    const touches = (indexes) => record.files.some((file) => indexes.some((index) => writes(events[index], file)));
    const acted = touches(laterInTurn.slice(0, ACT_WINDOW));
    const actedTurn = touches(laterInTurn);
    const sameFiles = (other) => other.files.some((file) => record.files.some((mine) => samePath(file, mine)));
    const repeats = (other) => [...other.keys].some((key) => record.keys.has(key));
    const after = records.filter((other) => other.row === record.row && other.verdict === "found" && other.index > record.index);
    let fixed;
    if (record.at === "Stop") {
        const next = after[0];
        fixed = record.files.length > 0 && record.files.every((file) => laterInTurn.some((index) => writes(events[index], file))) && !(next !== undefined && repeats(next));
    } else {
        const again = after.filter(sameFiles);
        fixed = (touches(later) || again.length > 0) && !again.some(repeats);
    }
    const kind = kindOf(record.row, ctx.commands);
    const own = Object.entries(OWN_CHECKS[kind] ?? {});
    const ownOf = (index) => (events[index].name === "Bash" ? own.find(([, pattern]) => pattern.test(runnable(events[index].command)))?.[0] : undefined);
    const ownLater = laterInTurn.filter((index) => ownOf(index) !== undefined);
    const ownEarlier = calls.filter((index) => index < record.index && turnOf[index] === record.turn && ownOf(index) !== undefined);
    // A later automatic check of the same kind (the turn-end type check after a per-edit one, the turn's repository
    // checks after the per-edit check runner) that flagged a file this note flagged.
    const laterCheck =
        record.at !== "Stop" && records.some((other) => other.at === "Stop" && other.turn === record.turn && other.index > record.index && other.verdict === "found" && kindOf(other.row, ctx.commands) === kind && sameFiles(other));
    const exact = ownLater.some((index) => (results.get(events[index].id)?.lines ?? []).some((line) => record.files.some((file) => line.includes(basename(file)))));
    // Every kind of own check it ran later (a typecheck and tests can both), else the later automatic check.
    const ranLater = [...new Set(ownLater.map(ownOf))];
    const by = ranLater.length > 0 ? ranLater : laterCheck ? ["later check"] : [];
    return { acted, actedTurn, fixed, surfaced: by.length > 0, surfacedExact: exact || laterCheck, ranItself: ownEarlier.length > 0, by };
};

const eraOf = (ts, ctx) => (ts < ctx.cutover ? "before" : "after");

// One Stop: the turns it ends, and how long the model waited on it. `edited`: the turn edited a file; `tsEdited`: a
// TypeScript file; `noted`: the repository turn checks said something at it.
const countStop = (event, { edited, tsEdited, noted }, ctx, tally) => {
    const era = eraOf(event.ts, ctx);
    const keys = [`stops:${era}`];
    if (edited) {
        keys.push(`stops:${era}:edited`, ctx.isolated ? `stops:${era}:edited:isolated` : `stops:${era}:edited:shared`);
    }
    if (tsEdited) {
        keys.push(`stops:${era}:ts-edited`);
    }
    keys.forEach((key) => add(tally.opportunities, key, 1));
    if (event.waited === undefined) {
        return;
    }
    // The Stops the repository turn checks run at (an isolated turn that changed something), and those the turn-end
    // type check can run at (one that edited a TypeScript file).
    const waits = [`stop:${era}`, `stop:${era}:${noted ? "noted" : "quiet"}`];
    if (ctx.isolated && edited) {
        waits.push(`stop:${era}:checked`);
    }
    if (tsEdited) {
        waits.push(`stop:${era}:ts-edited`);
    }
    waits.forEach((key) => push(tally.waits, key, event.waited));
};

// Edit-call latency and Stop waits, the two waits a transcript measures directly, and the turns each check could run in.
const collectWaits = (events, timeline, records, ctx, tally) => {
    const tsEditTurns = new Set();
    const editTurns = new Set();
    for (const index of timeline.calls) {
        const call = events[index];
        add(tally.opportunities, `calls:${eraOf(call.ts, ctx)}:${call.name}`, 1);
        if (!EDIT_TOOLS.has(call.name)) {
            continue;
        }
        const kind = TS_FILE.test(call.file ?? "") ? "ts" : PY_FILE.test(call.file ?? "") ? "py" : "other";
        const era = eraOf(call.ts, ctx);
        add(tally.opportunities, `edits:${era}:${kind}`, 1);
        if ((call.file ?? "").includes("/intentic/")) {
            add(tally.opportunities, `edits:${era}:intentic`, 1);
        }
        editTurns.add(timeline.turnOf[index]);
        if (kind === "ts") {
            tsEditTurns.add(timeline.turnOf[index]);
        }
        const result = timeline.results.get(call.id);
        if (result !== undefined) {
            push(tally.waits, `edit:${era}:${kind}`, result.ts - call.ts);
        }
    }
    events.forEach((event, index) => {
        if (event.k === "stop") {
            const turn = timeline.turnOf[index];
            const noted = records.some((record) => record.at === "Stop" && record.turn === turn && record.row.startsWith("turn-checks:"));
            countStop(event, { edited: editTurns.has(turn), tsEdited: tsEditTurns.has(turn), noted }, ctx, tally);
        }
    });
};

// What each main-session turn was told besides its prompt: the system prompt's sandbox share, hook and Stop notes, and
// the loop's own reminders.
const collectTurns = (events, timeline, perTurn, tally) => {
    const turns = new Map();
    let system = 0;
    events.forEach((event, index) => {
        const turn = timeline.turnOf[index];
        if (turn === 0) {
            return;
        }
        const entry = turns.get(turn) ?? { system: 0, reminders: 0, calls: 0 };
        turns.set(turn, entry);
        if (event.k === "system") {
            system = event.chars;
        } else if (event.k === "reminder") {
            entry.reminders += event.chars;
            add(tally.reminders, event.type, event.chars);
        } else if (event.k === "call") {
            entry.calls += 1;
        }
        entry.system = Math.max(entry.system, system);
    });
    for (const [turn, entry] of turns) {
        const told = perTurn.get(turn);
        tally.turns.push({ ...entry, hook: told?.hook ?? 0, stop: told?.stop ?? 0, byRow: Object.fromEntries(told?.byRow ?? []) });
    }
};

/**
 * Folds one session (readSession's `events`) into `tally`. `ctx`: `notes` (compileNotes), `commands` (label → the
 * repository check's command), `cutover` (epoch ms the per-edit TypeScript check stopped), `sidechain` (a loop's own
 * subagent file: its notes and waits count, its turns are not the conversation's).
 */
export const judgeSession = (events, ctx, tally) => {
    const timeline = timelineOf(events);
    const { records, perTurn } = collectNotes(events, timeline, ctx, tally);
    for (const record of records) {
        const entry = tally.rows.get(record.row);
        if (record.verdict === "unrun") {
            entry.unrun[record.unrun] = (entry.unrun[record.unrun] ?? 0) + 1;
            continue;
        }
        entry.found += 1;
        entry.findings += record.count;
        for (const check of record.checks) {
            add(tally.innerFindings, `${record.row} › ${check}`, 1);
        }
        const verdict = judgeRecord(record, records, events, timeline, ctx);
        for (const key of ["acted", "actedTurn", "fixed", "surfaced", "surfacedExact", "ranItself"]) {
            entry[key] += verdict[key] ? 1 : 0;
        }
        for (const by of verdict.by) {
            entry.surfacedBy[by] = (entry.surfacedBy[by] ?? 0) + 1;
        }
    }
    collectWaits(events, timeline, records, ctx, tally);
    if (ctx.sidechain) {
        tally.sidechains += 1;
    } else {
        tally.sessions += 1;
        collectTurns(events, timeline, perTurn, tally);
    }
};

export const fileKind = (file) => (TS_FILE.test(file) ? "ts" : PY_FILE.test(file) ? "py" : extname(file) || "other");
