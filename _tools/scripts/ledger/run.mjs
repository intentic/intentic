// ONE PASS OVER A WINDOW OF RECORDS, every path given, so a test runs it on fixtures and the CLI (ledger.mjs) on the
// sandbox's own records.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { compileNotes, PER_EDIT_TS_RETIRED_AT } from "./catalog.mjs";
import { judgeSession, newTally } from "./judge.mjs";
import { used } from "./mentions.mjs";
import { ledgerOf } from "./model.mjs";
import { filesUnder, missingAs } from "./read.mjs";
import { readSession } from "./sessions.mjs";
import { commandPeaks, labelAt, processPeaks, readRollups } from "./spans.mjs";
import { conversationsSince, programsOnPath, promptMentions, providersOf, readTranscript, storedSystemPrompt } from "./transcripts.mjs";

const GUIDANCE = "_sandbox/sandbox/src/agent/prompt/guidance.ts";
// The agent notice a turn's transcript carries where the turn checks were said back (sandbox-contract agent-ui.ts).
const CHECKS_SOURCE_FILE = "_shared/sandbox-contract/src/events/agent-ui.ts";

// git's exit status for a path or revision that is not there, or a folder that is no repository.
const GIT_FATAL = 128;

/** A file of the repository at `root`, at `rev` when given; undefined when it cannot be read. */
export const sourceReader = (root) => (path, rev) => {
    try {
        return rev === undefined ? readFileSync(join(root, path), "utf8") : execFileSync("git", ["-C", root, "show", `${rev}:${path}`], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
    } catch (error) {
        // Not in the tree, or not at that commit (git's fatal exit, 128): the catalog lists the entry as missing.
        return error?.status === GIT_FATAL ? undefined : missingAs(error, undefined);
    }
};

/** The repository's checks file (`file`, repository-relative) as it stood over time: `[{ at, checks }]` oldest first,
 *  from git. */
export const checksHistory = (root, file) => {
    let log;
    try {
        log = execFileSync("git", ["-C", root, "log", "--format=%H %ct", "--", file], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
    } catch (error) {
        // No repository there: no history, and every rule keeps its id for a label.
        log = error?.status === GIT_FATAL ? "" : missingAs(error, "");
    }
    const read = sourceReader(root);
    return log
        .trim()
        .split("\n")
        .filter(Boolean)
        .map((line) => line.split(" "))
        .map(([sha, seconds]) => {
            try {
                return { at: Number(seconds) * 1000, checks: JSON.parse(read(file, sha) ?? "{}").checks ?? [] };
            } catch (error) {
                // A commit that left the file broken named no checks.
                if (!(error instanceof SyntaxError)) {
                    throw error;
                }
                return { at: Number(seconds) * 1000, checks: [] };
            }
        })
        .toReversed();
};

// The heading the sandbox's own part of a system prompt opens with (guidance.ts GUIDANCE_TITLE).
const guidanceHeading = (read) => {
    const title = /GUIDANCE_TITLE\s*=\s*"([^"]+)"/u.exec(read(GUIDANCE) ?? "")?.[1];
    return title === undefined ? undefined : `## ${title}`;
};

// Turn notes whose text is the conversation's or the owner's own words, not the sandbox describing what a turn has: a
// handoff, a summary, the owner's standing instructions, the work a fresh session starts from. Titles read from the code.
const OWN_WORDS_TITLES = [
    ["_sandbox/sandbox/src/agent/prompt/handoff-state.ts", "HANDOFF_STATE_NOTE_TITLE"],
    ["_sandbox/sandbox/src/agent/providers/limit-handoff.ts", "SUMMARY_NOTE_TITLE"],
    ["_sandbox/sandbox/src/sessions/vocabulary/prompt-envelope.ts", "MEMORY_NOTE_TITLE"],
    ["_sandbox/sandbox/src/sessions/vocabulary/prompt-envelope.ts", "FRESH_NOTE_TITLE"],
];
const ownWordsTitles = (read) => new Set(OWN_WORDS_TITLES.map(([path, name]) => new RegExp(`${name}\\s*=\\s*"([^"]+)"`, "u").exec(read(path) ?? "")?.[1]).filter(Boolean));

const checksSourceOf = (read) => /TURN_CHECKS_SOURCE\s*=\s*"([^"]+)"/u.exec(read(CHECKS_SOURCE_FILE) ?? "")?.[1] ?? "turn checks";

// A transcript turn of a loop without Claude Code's hooks as the events judgeSession reads: its calls, and the turn checks
// said back where they were said.
const eventsOfTurn = (turn) => {
    const events = [{ k: "prompt", ts: turn.at }];
    let checkIndex = 0;
    turn.calls.forEach((call, index) => {
        while (turn.checks[checkIndex]?.index === index) {
            events.push({ k: "stop", ts: turn.at, texts: [turn.checks[checkIndex].text] });
            checkIndex += 1;
        }
        events.push({ k: "call", id: `${turn.at}-${index}`, ...call, ts: call.ts ?? turn.at });
    });
    for (const check of turn.checks.slice(checkIndex)) {
        events.push({ k: "stop", ts: turn.at, texts: [check.text] });
    }
    return events;
};

const readSessions = async (options, ctx, tally) => {
    const files = filesUnder(options.sessionsRoot, (name) => /\.jsonl(?:\.zst)?$/u.test(name), options.since);
    const unreadable = [];
    for (const file of files) {
        let session;
        try {
            session = await readSession(file, { since: options.since, until: options.until, systemShare: ctx.systemShare });
        } catch (error) {
            // A file that cannot be read through (a compressed one cut short) is named on the page; the rest still count.
            unreadable.push(`${basename(file)}: ${error.message}`);
            continue;
        }
        judgeSession(session.events, { ...ctx, sidechain: file.includes("/subagents/"), isolated: session.branch?.startsWith("agent/") === true }, tally);
    }
    return { files: files.length, unreadable: unreadable.length, unreadableFirst: unreadable.slice(0, 3) };
};

// Every loop's turns from the daemon's transcripts; the loops without Claude Code's hooks have their turn checks judged.
const readTranscripts = async (options, ctx, others) => {
    const providers = await providersOf(join(options.historyRoot, "conversations.db"));
    const loopTurns = new Map();
    const noteTexts = new Map();
    let guidance;
    const conversations = conversationsSince(join(options.historyRoot, "conversations"), options.since);
    const unreadable = [];
    for (const { id, dir, file } of conversations) {
        const loop = providers.get(id) ?? "unknown";
        let system;
        let turns;
        try {
            system = storedSystemPrompt(dir);
            turns = await readTranscript(file, { since: options.since, until: options.until, checksSource: ctx.checksSource, keepCalls: loop !== "claude", noteTexts });
        } catch (error) {
            unreadable.push(`${id}: ${error.message}`);
            continue;
        }
        if (system !== undefined && system.runtime === "claude-code" && (guidance === undefined || system.at > guidance.at)) {
            guidance = system;
        }
        const list = loopTurns.get(loop) ?? [];
        loopTurns.set(loop, list);
        for (const turn of turns) {
            if (loop !== "claude" && turn.checks.length > 0) {
                judgeSession(eventsOfTurn(turn), { ...ctx, sidechain: true, isolated: true }, others);
            }
            list.push({ notes: turn.notes, uses: turn.uses, system: system?.chars });
        }
    }
    return { loopTurns, noteTexts, guidance, conversations: conversations.length, unreadable: unreadable.length, unreadableFirst: unreadable.slice(0, 3), providersKnown: providers.size > 0 };
};

const capabilitiesOf = (mentions, loopTurns) => {
    const claude = loopTurns.get("claude") ?? [];
    const others = [...loopTurns].filter(([loop]) => loop !== "claude").flatMap(([, list]) => list);
    // Of the turns that were told it: every turn for the system prompt, the turns carrying the note for a note.
    const share = (mention, all) => {
        const list = mention.note === undefined ? all : all.filter((turn) => turn.notes.some((note) => note.title === mention.note));
        const count = list.filter((turn) => used(mention, turn.uses)).length;
        return { turns: list.length, used: count, pct: list.length > 0 ? Math.round((1000 * count) / list.length) / 10 : undefined };
    };
    return mentions.map((mention) => ({ ...mention, claude: share(mention, claude), otherLoops: share(mention, others) })).toSorted((a, b) => (b.claude.pct ?? 0) - (a.claude.pct ?? 0));
};

const noteTotalsOf = (loopTurns) => {
    const totals = new Map();
    for (const list of loopTurns.values()) {
        for (const turn of list) {
            for (const note of turn.notes) {
                const entry = totals.get(note.title) ?? { title: note.title, turns: 0, chars: 0 };
                totals.set(note.title, entry);
                entry.turns += 1;
                entry.chars += note.chars;
            }
        }
    }
    return [...totals.values()].map((entry) => ({ ...entry, meanChars: Math.round(entry.chars / entry.turns) })).toSorted((a, b) => b.chars - a.chars);
};

/**
 * The ledger of `[since, until]` (epoch ms). Options: `repoRoot` (the intentic repository: its code names the notes,
 * its checks.json history the rules), `sessionsRoot` (Claude Code's session files), `historyRoot` (the daemon's records:
 * conversations, logs, command-peaks.json), `checksFile` (the repository-relative path of its checks list), `now`, and
 * `read` and `checksHistory` to replace the repository reader and that list's history in a test.
 */
export const runLedger = async (options) => {
    const read = options.read ?? sourceReader(options.repoRoot);
    const { notes, missing } = compileNotes(read);
    const history = options.checksHistory ?? checksHistory(options.repoRoot, options.checksFile);
    const commands = new Map(history.flatMap((entry) => entry.checks.map((check) => [check.label ?? check.run, check.run])));
    const heading = guidanceHeading(read);
    const systemShare = (systemPrompt) => {
        const text = systemPrompt.map(String).join("\n\n");
        const at = heading === undefined ? -1 : text.indexOf(heading);
        return at === -1 ? 0 : text.length - at;
    };
    const cutover = options.cutover ?? PER_EDIT_TS_RETIRED_AT;
    const ctx = { notes, commands, cutover, systemShare, checksSource: checksSourceOf(read) };
    const tally = newTally();
    const others = newTally();
    const sessions = await readSessions(options, ctx, tally);
    const transcripts = await readTranscripts(options, ctx, others);
    const logs = join(options.historyRoot, "logs");
    const rollupFiles = filesUnder(logs, (name) => name.startsWith("perf-rollups.jsonl"), options.since);
    const repoId = options.repoId ?? "intentic";
    const cells = await readRollups(rollupFiles, { since: options.since, until: options.until, cutover, labels: (repo, index, at, when) => (repo === repoId ? labelAt(history, index, at, when) : undefined) });
    // The daemon's own type checks run entered into the turn's namespace; an agent's `lsp diag` queues under the same
    // label from its own shell.
    const peakFile = join(options.historyRoot, "command-peaks.json");
    const window = { since: options.since, until: options.until, cutover };
    const peaks = commandPeaks(peakFile, (key) => key.startsWith("lsp-diag ") && key.includes(": nsenter "), window);
    const ownPeaks = commandPeaks(peakFile, (key) => key.startsWith("lsp-diag ") && !key.includes(": nsenter "), window);
    // Before the turn-end check, the per-edit compiler was started by the daemon unqueued and unstamped: a compiler with
    // no owning conversation in the per-minute process list is the nearest record of it (est.).
    const unstamped = await processPeaks(filesUnder(logs, (name) => name.startsWith("resource-metrics.jsonl"), options.since), (process) => (process.program === "tsc" || process.program === "tsgo") && process.owner === undefined, window);
    const mentions = promptMentions(transcripts.guidance?.text ?? "", transcripts.noteTexts, options.isProgram ?? programsOnPath(), ownWordsTitles(read));
    const loops = Object.fromEntries([...transcripts.loopTurns].map(([loop, list]) => [loop, list.length]));
    return ledgerOf({
        now: options.now ?? Date.now(),
        window: { since: new Date(options.since).toISOString(), until: new Date(options.until).toISOString(), days: Math.round((options.until - options.since) / 86_400_000), perEditTypeScriptRetiredAt: new Date(cutover).toISOString() },
        sources: {
            sessions: { ...sessions, main: tally.sessions, sidechains: tally.sidechains, turns: tally.turns.length },
            transcripts: { conversations: transcripts.conversations, unreadable: transcripts.unreadable, unreadableFirst: transcripts.unreadableFirst, turnsByLoop: loops, providersKnown: transcripts.providersKnown, guidanceFrom: transcripts.guidance?.at === undefined ? undefined : new Date(transcripts.guidance.at).toISOString() },
            rollups: { files: rollupFiles.length },
            guidanceHeading: heading,
        },
        missing,
        notes,
        tally,
        others,
        cells,
        peaks: { before: unstamped.before, after: peaks.after },
        ownPeaks,
        calls: { bashBefore: tally.opportunities.get("calls:before:Bash") ?? 0 },
        loopTurns: transcripts.loopTurns,
        noteTotals: noteTotalsOf(transcripts.loopTurns),
        capabilities: capabilitiesOf(mentions, transcripts.loopTurns),
    });
};
