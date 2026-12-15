// THE LEDGER'S NUMBERS, as the JSON a run writes and the next run compares against: one row per check, the waits by
// where they happen, what each turn is told besides its prompt, and how often turns use what the prompt describes.
import { longest, summary } from "./spans.mjs";

export const LEDGER_VERSION = 1;
// Characters per token, the rough English-and-code average; the report says it is an estimate.
const CHARS_PER_TOKEN = 4;

const pct = (part, whole) => (whole > 0 ? Math.round((1000 * part) / whole) / 10 : undefined);

/** p50, p90, p99 and total of a list of milliseconds, in seconds. */
export const spread = (values) => {
    if (values === undefined || values.length === 0) {
        return undefined;
    }
    const sorted = values.filter((value) => value >= 0).toSorted((a, b) => a - b);
    const at = (q) => sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(q * sorted.length) - 1))] / 1000;
    return { count: sorted.length, p50Seconds: at(0.5), p90Seconds: at(0.9), p99Seconds: at(0.99), totalSeconds: Math.round(sorted.reduce((sum, value) => sum + value, 0) / 1000) };
};

// Mean, p50 and p90 of a list of characters, with the token estimate of the mean.
const charSpread = (values) => {
    if (values.length === 0) {
        return { turns: 0 };
    }
    const sorted = values.toSorted((a, b) => a - b);
    const mean = Math.round(sorted.reduce((sum, value) => sum + value, 0) / sorted.length);
    return { turns: sorted.length, meanChars: mean, p50Chars: sorted[Math.floor(sorted.length / 2)], p90Chars: sorted[Math.floor(sorted.length * 0.9)], meanTokens: Math.round(mean / CHARS_PER_TOKEN) };
};

const cellsOf = (cells, prefix, era = "all") => [...cells].filter(([key]) => key.startsWith(prefix) && key.endsWith(`|${era}`));

// Every span row of one op and label in one era, all outcomes merged.
const mergedCell = (cells, op, label, era = "all") => {
    const merged = { count: 0, totalMs: 0, minMs: Number.POSITIVE_INFINITY, maxMs: 0, buckets: new Float64Array(120) };
    for (const [key, cell] of cellsOf(cells, `${op} · ${label}`, era)) {
        const rest = key.slice(`${op} · ${label}`.length);
        if (rest !== `|${era}` && !new RegExp(`^ · \\w+\\|${era}$`, "u").test(rest)) {
            continue;
        }
        merged.count += cell.count;
        merged.totalMs += cell.totalMs;
        merged.minMs = Math.min(merged.minMs, cell.minMs);
        merged.maxMs = Math.max(merged.maxMs, cell.maxMs);
        cell.buckets.forEach((count, index) => {
            merged.buckets[index] += count;
        });
    }
    return merged.count === 0 ? undefined : merged;
};

const BLOCKS = {
    PostToolUse: "yes: the call's result waits",
    PreToolUse: "yes: the call waits",
    Stop: "yes: the turn's end waits",
};

// Runs, wait and peak memory of a check: the most specific record there is, and which one it was.
const costOf = (row, data) => {
    const { tally, cells, peaks, calls } = data;
    const opportunity = (key) => tally.opportunities.get(key) ?? 0;
    if (row === "ts-per-edit") {
        const bash = cells.get("hook.PostToolUse · Bash|before");
        const reviewed = mergedCell(cells, "edit.rule", "Lint the edit", "before")?.count ?? 0;
        const byCommand = Math.max(0, reviewed - opportunity("edits:before:intentic"));
        return {
            runs: { count: opportunity("edits:before:ts"), source: `Edit/Write calls on TypeScript files; about ${byCommand.toLocaleString("en-US")} more files of every type written by commands were reviewed too (the lint rule's runs less the Edit/Write calls in intentic, est.)` },
            wait: { ...spread(tally.waits.get("edit:before:ts")), source: "Edit/Write call time on TypeScript files, transcripts" },
            alsoWait: bash === undefined ? undefined : { ...summary(longest(bash, calls.bashBefore)), source: "after-command hooks (files a command wrote), daemon spans, longest per command (est.)" },
            peak: peaks.before,
        };
    }
    if (row === "ts-turn-end") {
        return {
            runs: { count: opportunity("stops:after:ts-edited"), source: "Stops in turns that edited a TypeScript file (est.; skipped after a passing own typecheck)" },
            wait: { ...spread(tally.waits.get("stop:after:ts-edited")), source: "the whole Stop of turns that edited a TypeScript file, shared with the repository turn checks, transcripts" },
            peak: peaks.after,
        };
    }
    if (row === "python") {
        return { runs: { count: opportunity("edits:before:py") + opportunity("edits:after:py"), source: "Edit/Write calls on Python files" }, wait: { ...spread([...(tally.waits.get("edit:before:py") ?? []), ...(tally.waits.get("edit:after:py") ?? [])]), source: "Edit/Write call time on Python files, transcripts" } };
    }
    const label = row.slice(row.indexOf(":") + 1);
    if (row.startsWith("edit-rule:")) {
        const cell = mergedCell(cells, "edit.rule", label);
        return { runs: { count: cell?.count, source: "daemon spans (edit and command)" }, wait: { ...summary(cell), source: "daemon spans; runs beside the call's other checks" } };
    }
    if (row.startsWith("turn-checks:")) {
        const cell = mergedCell(cells, "turn.check", label);
        const alone = cell === undefined ? undefined : { ...summary(cell), source: "this check alone, daemon spans (recorded since 2026-12-15 11:50)" };
        if (!data.tally.rows.has(row) && !data.others.rows.has(row)) {
            return { runs: { count: cell?.count, source: "daemon spans (recorded since 2026-12-15 11:50)" }, wait: alone };
        }
        return {
            runs: { count: opportunity("stops:before:edited:isolated") + opportunity("stops:after:edited:isolated"), source: "Stops of isolated turns that edited (est.)" },
            wait: { ...spread([...(tally.waits.get("stop:before:checked") ?? []), ...(tally.waits.get("stop:after:checked") ?? [])]), source: "the whole Stop of isolated turns that edited, transcripts" },
            alsoWait: alone,
        };
    }
    return {};
};

// A row's counts with every field present, for a check that said nothing in the window.
const EMPTY_COUNTS = { notes: 0, chars: 0, found: 0, findings: 0, acted: 0, actedTurn: 0, fixed: 0, surfaced: 0, surfacedExact: 0, ranItself: 0, surfacedBy: {}, unrun: {} };

const nameOf = (row, entry, note) => {
    const name = entry?.name ?? note?.name ?? row;
    return row.includes(":") ? `${name} "${row.slice(row.indexOf(":") + 1)}"` : name;
};

const seenAt = (ms) => (ms === undefined ? undefined : new Date(ms).toISOString());

const checkRow = (row, entry, note, data) => {
    const counts = Object.fromEntries(Object.entries(EMPTY_COUNTS).map(([key, empty]) => [key, entry?.[key] ?? empty]));
    return {
        id: row,
        name: nameOf(row, entry, note),
        at: note?.at,
        verdict: note?.verdict,
        blocks: note?.id === "main-catch-up" ? "yes: refuses the stop until resolved" : (BLOCKS[note?.at] ?? "–"),
        ...costOf(row, data),
        // `surfacedBy`: which of the agent's own checks it ran later in the turn (typecheck, tests, lint, checks; one
        // finding can count under several), or a later automatic check where it ran none.
        ...counts,
        actedPct: pct(counts.acted, counts.found),
        fixedPct: pct(counts.fixed, counts.found),
        surfacedPct: pct(counts.surfaced, counts.found),
        surfacedExactPct: pct(counts.surfacedExact, counts.found),
        firstSeen: seenAt(entry?.firstAt),
        lastSeen: seenAt(entry?.lastAt),
    };
};

// Every check row: each catalog note's id, each label seen in notes or spans, merged across Claude Code and other loops.
const checkRows = (data) => {
    const { notes, tally, others, cells } = data;
    const byId = new Map();
    for (const note of notes) {
        if (!byId.has(note.id) && note.split === undefined) {
            byId.set(note.id, note);
        }
    }
    const rows = new Map();
    for (const [id, note] of byId) {
        rows.set(id, note);
    }
    const splitNote = (prefix) => notes.find((note) => note.id === prefix && note.verdict === "found");
    for (const row of [...tally.rows.keys(), ...others.rows.keys()]) {
        rows.set(row, row.includes(":") ? splitNote(row.slice(0, row.indexOf(":"))) : byId.get(row));
    }
    for (const [key] of cellsOf(cells, "edit.rule · ")) {
        rows.set(`edit-rule:${key.slice("edit.rule · ".length, key.indexOf("|")).replace(/ · \w+$/u, "")}`, splitNote("edit-rule"));
    }
    for (const [key] of cellsOf(cells, "turn.check · ")) {
        rows.set(`turn-checks:${key.slice("turn.check · ".length, key.indexOf("|")).replace(/ · \w+$/u, "")}`, splitNote("turn-checks"));
    }
    return [...rows].map(([row, note]) => {
        const mine = tally.rows.get(row);
        const theirs = others.rows.get(row);
        return { ...checkRow(row, mine ?? theirs, note, data), otherLoops: theirs === undefined ? undefined : { found: theirs.found, acted: theirs.acted, fixed: theirs.fixed } };
    });
};

const waitRows = (data) => {
    const { tally, cells } = data;
    const fromTranscripts = [...tally.waits].map(([key, values]) => ({ where: key, source: "transcripts", ...spread(values) }));
    const fromSpans = [...cells]
        .filter(([key]) => !key.endsWith("|all"))
        .map(([key, cell]) => ({ where: key.slice(0, key.lastIndexOf("|")), era: key.slice(key.lastIndexOf("|") + 1), source: "daemon spans", ...summary(cell) }))
        .toSorted((a, b) => b.totalSeconds - a.totalSeconds);
    return { transcripts: fromTranscripts.toSorted((a, b) => a.where.localeCompare(b.where)), spans: fromSpans };
};

const injectedOf = (data) => {
    const { tally, loopTurns } = data;
    const byRow = new Map();
    for (const turn of tally.turns) {
        for (const [row, chars] of Object.entries(turn.byRow)) {
            byRow.set(row, (byRow.get(row) ?? 0) + chars);
        }
    }
    const turns = tally.turns.length;
    return {
        claudeCode: {
            systemPrompt: charSpread(tally.turns.map((turn) => turn.system)),
            hookNotes: charSpread(tally.turns.map((turn) => turn.hook)),
            stopNotes: charSpread(tally.turns.map((turn) => turn.stop)),
            loopReminders: charSpread(tally.turns.map((turn) => turn.reminders)),
        },
        turnNotes: Object.fromEntries([...loopTurns].map(([loop, list]) => [loop, charSpread(list.map((turn) => turn.notes.reduce((sum, note) => sum + note.chars, 0)))])),
        systemPromptStored: Object.fromEntries([...loopTurns].map(([loop, list]) => [loop, charSpread(list.filter((turn) => turn.system !== undefined).map((turn) => turn.system))])),
        byNote: [...byRow].map(([row, chars]) => ({ row, chars, perTurn: turns > 0 ? Math.round(chars / turns) : 0 })).toSorted((a, b) => b.chars - a.chars),
        byTurnNote: data.noteTotals,
        byReminder: [...tally.reminders].map(([type, chars]) => ({ type, chars, perTurn: turns > 0 ? Math.round(chars / turns) : 0 })).toSorted((a, b) => b.chars - a.chars),
        charsPerToken: CHARS_PER_TOKEN,
    };
};

/** The whole ledger for one window, from the readers' results. */
export const ledgerOf = (data) => ({
    version: LEDGER_VERSION,
    window: data.window,
    generatedAt: new Date(data.now).toISOString(),
    sources: data.sources,
    missingOpenings: data.missing,
    checks: checkRows(data).toSorted((a, b) => (b.found ?? 0) - (a.found ?? 0) || (b.notes ?? 0) - (a.notes ?? 0) || a.id.localeCompare(b.id)),
    inner: [...data.tally.innerFindings].map(([key, count]) => ({ key, count })).toSorted((a, b) => b.count - a.count),
    waits: waitRows(data),
    injected: injectedOf(data),
    capabilities: data.capabilities,
    // For scale beside the checks' own peaks: the agents' own `lsp diag` runs, queued under the same label.
    ownTypecheckPeaks: data.ownPeaks,
    unclassified: [...data.tally.unclassified, ...data.others.unclassified].map(([opening, count]) => ({ opening, count })).toSorted((a, b) => b.count - a.count),
});
