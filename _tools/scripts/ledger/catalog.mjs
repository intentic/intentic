// WHAT THE SANDBOX SAYS TO A MODEL ON ITS OWN, AND WHERE IN THE CODE EACH NOTE IS WRITTEN.
//
// One entry per note a check, hook or reminder writes: the file that writes it (in the intentic repository, at `rev`
// when the note was retired), a few plain words of the literal it opens with, and what kind of verdict it carries. The
// opening itself is read from that code (source-notes.mjs), so a reworded note is still recognised and a renamed or
// removed one shows up as `missing` beside an "unclassified" count, never as a silent zero.
import { openingOf } from "./source-notes.mjs";

const DIAG = "_sandbox/sandbox/src/agent/verification/agent-diagnostics.ts";
const PYTHON = "_sandbox/sandbox/src/agent/verification/python/python-diagnostics.ts";
const FILE_EDITED = "_sandbox/sandbox/src/rules/file-edited.ts";
const TURN_CHECKS = "_sandbox/sandbox/src/agent/run/turn-checks.ts";

// The last commit with the per-edit TypeScript check (the parent of ac1ac1fec8, 2026-12-15 13:32 UTC), which retired it
// for one check at the turn's end; the notes it wrote are read from there.
export const PER_EDIT_TS_REV = "c944e975cc3bef544d2929124289065577a9b2e0";

// When the daemon began running that change: the last per-edit TypeScript note in the records is from 13:5x that day.
// Splits the daemon's span records, which carry no check names, into the two eras.
export const PER_EDIT_TS_RETIRED_AT = Date.parse("2026-12-15T13:56:00Z");

/**
 * `id`: the check a row of the report is about; several notes can share one (its finding, its "could not run").
 * `verdict`: `found` (a finding about the change), `unrun` (the check could not answer: unavailable, a timeout, a refusal),
 * `info` (a notice that asks nothing), `ask` (a note that asks the model to do something but is no check finding).
 * `files`: which capture names the flagged file, or `body` to read the files off the finding lines.
 * `split`: a capture that names the check itself (a repository rule's label), so each label is its own row.
 * `owner: "loop"`: written by the agent loop (Claude Code), not this repository; kept so it is not "unclassified".
 */
export const NOTES = [
    {
        id: "ts-per-edit",
        name: "TypeScript, after each edit or command (retired 2026-12-15)",
        at: "PostToolUse",
        verdict: "found",
        files: "file",
        source: { path: DIAG, rev: PER_EDIT_TS_REV, anchor: " diagnostics for ", bind: { language: "TypeScript" } },
    },
    {
        id: "ts-per-edit",
        verdict: "unrun",
        source: { path: DIAG, rev: PER_EDIT_TS_REV, anchor: "Type diagnostics are unavailable for this edit" },
    },
    {
        id: "ts-turn-end",
        name: "TypeScript, once at turn end",
        at: "Stop",
        verdict: "found",
        files: "body",
        source: { path: DIAG, anchor: "TypeScript diagnostics for this turn's changes" },
    },
    {
        id: "stale-deps",
        name: "Stale-dependency note beside a TypeScript finding",
        at: "PostToolUse",
        verdict: "info",
        source: { path: DIAG, anchor: "Note: this package declares" },
    },
    {
        id: "python",
        name: "Python (ruff, pyright), after each edit",
        at: "PostToolUse",
        verdict: "found",
        files: "file",
        source: { path: DIAG, anchor: "Python diagnostics for" },
    },
    {
        id: "python",
        verdict: "found",
        files: "file",
        source: { path: DIAG, rev: PER_EDIT_TS_REV, anchor: " diagnostics for ", bind: { language: "Python" } },
    },
    { id: "python", verdict: "unrun", source: { path: PYTHON, anchor: "Python diagnostics are unavailable" } },
    { id: "python", verdict: "info", source: { path: PYTHON, anchor: "Note: no `.venv` was found" } },
    {
        id: "edit-rule",
        name: "Repository edit check",
        at: "PostToolUse",
        verdict: "found",
        files: "relative",
        split: "label",
        source: { path: FILE_EDITED, anchor: '" on ' },
    },
    { id: "edit-rule", verdict: "unrun", files: "relative", split: "label", source: { path: FILE_EDITED, anchor: '" could not run on ' } },
    {
        id: "edit-bytes",
        name: "Control bytes in a written file",
        at: "PostToolUse",
        verdict: "found",
        files: "relative",
        source: { path: "_sandbox/sandbox/src/rules/edit-bytes.ts", anchor: " literal control byte" },
    },
    {
        id: "turn-checks",
        name: "Repository turn check",
        at: "Stop",
        verdict: "found",
        files: "body",
        split: "label",
        source: { path: TURN_CHECKS, anchor: "and attribute these findings to it:" },
    },
    { id: "turn-checks", verdict: "unrun", split: "label", source: { path: TURN_CHECKS, anchor: "were to run once on your change, and could not:" } },
    {
        id: "ending-edit-checks",
        name: "Edit checks said at turn end (loops without a per-call hook)",
        at: "Stop",
        verdict: "found",
        files: "body",
        source: { path: "_sandbox/sandbox/src/runtimes/decorators/ending-checks.ts", anchor: "The owner's edit checks on the files this turn changed:" },
    },
    {
        id: "main-catch-up",
        name: "Rebase conflict with main, at Stop (blocks the stop)",
        at: "Stop",
        verdict: "ask",
        source: { path: "_sandbox/sandbox/src/agent/run/main-catch-up.ts", anchor: "Before you stop: the main line moved" },
    },
    {
        id: "checklist-close",
        name: "Open task-list items, at Stop",
        at: "Stop",
        verdict: "ask",
        source: { path: "_sandbox/sandbox/src/agent/run/stop-notes/checklist-close.ts", anchor: "Your task list still has" },
    },
    {
        id: "left-open",
        name: "Closing message leaves work open, at Stop",
        at: "Stop",
        verdict: "ask",
        source: { path: "_sandbox/sandbox/src/agent/run/stop-notes/left-open.ts", anchor: "Your closing message leaves work open" },
    },
    {
        id: "files-in-flight",
        name: "Another conversation changes the same file",
        at: "PostToolUse",
        verdict: "info",
        source: { path: "_sandbox/sandbox/src/conversations/files-in-flight.ts", anchor: "is also changed, not yet landed, by" },
    },
    {
        id: "meter",
        name: "Context and spend meter after each call",
        at: "PostToolUse",
        verdict: "info",
        source: { path: "_sandbox/sandbox/src/agent/run/spend/meter-line.ts", anchor: "[harness]" },
    },
    {
        id: "background-job",
        name: "Command moved to a background job",
        at: "PostToolUse",
        verdict: "info",
        source: { path: "_sandbox/sandbox/src/agent/tools/agent-terminals.ts", anchor: "That command is still running, now as background job" },
    },
    {
        id: "install-steer",
        name: "Install writes to the conversation's own tree",
        at: "PreToolUse",
        verdict: "info",
        source: { path: "_sandbox/sandbox/src/agent/providers/project-installs.ts", anchor: "This install writes to this conversation's own copy" },
    },
    {
        id: "grep-notice",
        name: "Recursive grep pointed at rg",
        at: "PostToolUse",
        verdict: "info",
        source: { path: "_sandbox/sandbox/src/agent/verification/agent-search.ts", anchor: "That `grep` walked the repository" },
    },
    {
        id: "search-probe",
        name: "Empty search, what would have matched",
        at: "PostToolUse",
        verdict: "info",
        source: { path: "_agent-tools/text-search/src/probes.ts", anchor: "Would match:" },
    },
    {
        id: "terminal-handoff",
        name: "Command stopped at a prompt only a person can answer",
        at: "PostToolUse",
        verdict: "info",
        source: { path: "_sandbox/sandbox/src/terminal/terminal-handoff.ts", anchor: "Its output ends at a prompt only a person can answer" },
    },
    {
        id: "browser-install-steer",
        name: "Browser install pointed at the shipped browser tools",
        at: "PreToolUse",
        verdict: "info",
        source: { path: "_sandbox/sandbox/src/agent/providers/agent-installs.ts", anchor: "This sandbox already ships Chromium and browser tools" },
    },
    // The loop's own wording around hook output (Claude Code's CLI, not in this repository).
    { id: "loop-notice", name: "Claude Code's own notices about hooks", owner: "loop", verdict: "info", literal: "PostToolUse hook modified " },
    { id: "loop-notice", owner: "loop", verdict: "info", literal: "Output too large (" },
    { id: "loop-notice", owner: "loop", verdict: "info", literal: "<persisted-output>" },
];

/** Each note's opening compiled against the code that writes it. `read(path, rev)` returns the file's text or
 *  undefined. Returns `{ notes, missing }`: every entry with its `pattern` (a RegExp anchored at a line start), and the
 *  entries whose words no literal in their file holds any more. */
export const compileNotes = (read, notes = NOTES) => {
    const missing = [];
    const compiled = [];
    const names = new Map();
    for (const note of notes) {
        if (note.name !== undefined && !names.has(note.id)) {
            names.set(note.id, note.name);
        }
        let source;
        if (note.literal !== undefined) {
            source = note.literal.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
        } else {
            const text = read(note.source.path, note.source.rev);
            source = text === undefined ? undefined : openingOf(text, note.source.anchor, note.source.bind);
        }
        if (source === undefined) {
            missing.push({ id: note.id, verdict: note.verdict, path: note.source.path, rev: note.source.rev, anchor: note.source.anchor });
            continue;
        }
        compiled.push({ ...note, pattern: new RegExp(`^(?:${source})`, "gmu") });
    }
    return { notes: compiled.map((note) => ({ ...note, name: names.get(note.id) ?? note.id })), missing };
};

// A note opening that matched nothing, grouped by its first words with numbers and paths folded, so a new note shows as
// one row with a count.
export const openingKey = (text) =>
    text
        .trimStart()
        .split("\n", 1)[0]
        .replace(/(?:\/[\w.@+-]+)+/gu, "<path>")
        .replace(/\b[0-9a-f]{8}-[0-9a-f-]{27}\b/giu, "<id>")
        .replace(/\d+(?:\.\d+)?/gu, "#")
        .slice(0, 70);

/**
 * A hook's text split into the notes in it: `[{ note, groups, text }]`, a note starting where an opening matches at the
 * start of a line and running to the next one. Text no opening claims is one `{ note: undefined, text }` part.
 */
export const splitNotes = (text, notes) => {
    const hits = [];
    for (const note of notes) {
        note.pattern.lastIndex = 0;
        for (const match of text.matchAll(note.pattern)) {
            hits.push({ at: match.index, length: match[0].length, note, groups: match.groups ?? {} });
        }
    }
    // At one position the longest opening wins: it is the more specific note.
    hits.sort((a, b) => a.at - b.at || b.length - a.length);
    const kept = hits.filter((hit, index) => index === 0 || hit.at !== hits[index - 1].at);
    const parts = [];
    const head = text.slice(0, kept[0]?.at ?? text.length);
    if (head.trim().length > 0) {
        parts.push({ note: undefined, groups: {}, text: head });
    }
    kept.forEach((hit, index) => {
        parts.push({ note: hit.note, groups: hit.groups, text: text.slice(hit.at, kept[index + 1]?.at ?? text.length) });
    });
    return parts;
};

// A finding line names a file and a line: `/work/x/path:12:3: error TS2307: …` (TypeScript, absolute), `  path:12:3
// rule(name)` (oxlint), `  - path:12  …` (the repository's checks), `✗ check: path:12 …` (verify-turn).
const FINDING_LINE = /(?:^|[\s(])(\/?(?:[\w.@-]+\/)*[\w.@-]+\.[A-Za-z]{1,6}):(\d+)(?::\d+)?:?\s*(.*)$/u;

/** The findings in a note's text: `[{ file, key }]`, `key` the line without its position and with numbers folded, so
 *  the same finding said again after an edit moved it reads the same. */
export const findingsOf = (text) =>
    text.split("\n").flatMap((line) => {
        const found = FINDING_LINE.exec(line);
        if (found === null) {
            return [];
        }
        const check = /^✗ ([\w-]+):/u.exec(line.trim())?.[1];
        return [{ file: found[1], key: `${check ?? ""}${found[3].replace(/\b\d+\b/gu, "#").trim()}`, check }];
    });

// A repository check's own part of a turn-checks note: `"label":` or `"label" in repo:` on a line of its own, or the
// same name followed by ` could not run (` (turn-checks.ts turnChecksNote and its `named`).
const RULE_PART = /^"([^"\n]+)"(?: in (\S+))?(:$| could not run \()/gmu;

/** A turn-checks note cut into each repository check's part: `[{ label, repo, unrun, text }]`. */
export const ruleParts = (text) => {
    const hits = [...text.matchAll(RULE_PART)];
    return hits.map((hit, index) => ({
        label: hit[1],
        repo: hit[2],
        unrun: hit[3] !== ":",
        text: text.slice(hit.index, hits[index + 1]?.index ?? text.length),
    }));
};

/** Why a check could not answer, from what it printed: a timeout, a refusal (the memory gate, a queue), or unavailable. */
export const unrunKind = (text) =>
    /did not finish within|timed? ?out|timeout/iu.test(text) ? "timeout" : /refus|memory|queue|skipp/iu.test(text) ? "refused" : "unavailable";
