// EVERY LOOP'S TURNS, FROM THE DAEMON'S OWN TRANSCRIPTS (`<history>/conversations/<id>/transcript.jsonl.zst`, one per
// conversation whatever loop ran it): the notes each turn carried in, the system prompt the sandbox stored for the
// conversation, the calls it made, and the turn checks said back to a loop without Claude Code's hooks. Claude Code turns
// are read here only for what all loops share (notes in, calls made); their hooks are read from the session files.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { missingAs, rowsOf } from "./read.mjs";
import { mentionsIn, usesOf } from "./mentions.mjs";

/** Each conversation's loop (`profile.provider`), from the daemon's conversations.db; empty when it cannot be read. */
export const providersOf = async (dbPath) => {
    if (!existsSync(dbPath)) {
        return new Map();
    }
    const { DatabaseSync } = await import("node:sqlite");
    const db = new DatabaseSync(dbPath, { readOnly: true });
    try {
        const rows = db.prepare("select id, json_extract(record, '$.profile.provider') as provider from conversation").all();
        return new Map(rows.map((row) => [row.id, row.provider ?? "unknown"]));
    } finally {
        db.close();
    }
};

/** A conversation's stored system prompt: `{ at, runtime, chars, text }`, the sections the sandbox added, or undefined. */
export const storedSystemPrompt = (dir) => {
    try {
        const stored = JSON.parse(readFileSync(join(dir, "system-prompt.json"), "utf8"));
        const text = (stored.sections ?? []).map((section) => String(section.text ?? "")).join("\n\n");
        return { at: stored.at, runtime: stored.runtime, chars: text.length, text };
    } catch (error) {
        return missingAs(error, undefined);
    }
};

// Page tools the transcript names for a reader (agent-context tool-calls.ts DISPLAY_NAMES), by their tool name.
const PAGE_TOOLS = { "Show page": "show_page", "Ask on a page": "ask_page" };

/**
 * A call's tool name as the agent called it. The transcript spells some for a reader (agent-context tool-calls.ts
 * displayNameOf): a browser call as "Browser navigate" (`take_screenshot` as "screenshot") with its server beside it, a
 * page tool as "Show page", and another loop's MCP call as "Calling <tool> from <server>".
 */
export const toolNameOf = (tool) => {
    const name = String(tool.name ?? "");
    const server = tool.server === undefined || tool.server === null ? undefined : String(tool.server);
    const verb = /^Browser (.+)$/u.exec(name)?.[1];
    if (verb !== undefined && server !== undefined) {
        return `mcp__${server}__browser_${verb === "screenshot" ? "take_screenshot" : verb.replaceAll(" ", "_")}`;
    }
    if (PAGE_TOOLS[name] !== undefined && server !== undefined) {
        return `mcp__${server}__${PAGE_TOOLS[name]}`;
    }
    const calling = /^Calling (\S+) from (\S+)$/u.exec(name);
    return calling === null ? name : `mcp__${calling[2]}__${calling[1]}`;
};

// A transcript call as the shape the judge and the mention counter read: a shell command, an edit of a file, or a tool.
const callOf = (tool) => {
    const name = toolNameOf(tool);
    const target = tool.target === undefined || tool.target === null ? undefined : String(tool.target);
    if (name === "Bash" || name === "exec_command" || name.startsWith("Ran ")) {
        return { name: "Bash", command: target, ts: tool.startedAt };
    }
    if (tool.category === "edit") {
        return { name: "Edit", file: target, ts: tool.startedAt };
    }
    return { name, file: target, ts: tool.startedAt };
};

/** The conversations whose transcripts were written at or after `since`: `[{ id, dir }]`. */
export const conversationsSince = (root, since) => {
    let names;
    try {
        names = readdirSync(root);
    } catch (error) {
        names = missingAs(error, []);
    }
    return names.flatMap((id) => {
        const dir = join(root, id);
        const file = join(dir, "transcript.jsonl.zst");
        return existsSync(file) && statSync(file).mtimeMs >= since ? [{ id, dir, file }] : [];
    });
};

/**
 * One conversation's turns between `since` and `until`: `[{ at, notes: [{ title, chars }], uses: Set, calls: [], checks:
 * [{ text, index }] }]`, with the turn-check notices (`checks`, their position among the calls). `calls` are kept only
 * with `keepCalls` (the loops whose hooks the session files do not hold); `noteTexts` collects each note's latest text
 * by title, once rather than per turn.
 */
export const readTranscript = async (file, { since, until, checksSource, keepCalls, noteTexts }) => {
    const turns = [];
    let turn;
    for await (const row of rowsOf(file)) {
        if (row.role === "user") {
            turn = turnOf(row);
            if (turn.at >= since && turn.at <= until) {
                turns.push(turn);
                (row.notes ?? []).forEach((note) => noteTexts?.set(String(note.title ?? ""), String(note.text ?? "")));
            }
        } else if (turn !== undefined) {
            addToTurn(turn, row, { checksSource, keepCalls });
        }
    }
    return turns;
};

// A user row as the turn it opens.
const turnOf = (row) => ({
    at: Number(row.sentAt ?? row.openedAt ?? 0),
    notes: (row.notes ?? []).map((note) => ({ title: String(note.title ?? ""), chars: String(note.text ?? "").length })),
    uses: new Set(),
    calls: [],
    checks: [],
});

// What a later row adds to its turn: an assistant's calls, or the turn checks said back.
const addToTurn = (turn, row, { checksSource, keepCalls }) => {
    if (row.role === "assistant") {
        for (const call of (row.tools ?? []).map(callOf)) {
            if (keepCalls) {
                turn.calls.push(call);
            }
            usesOf(call).forEach((use) => turn.uses.add(use));
        }
        return;
    }
    const notice = row.agentNotice;
    if (notice?.source === checksSource && notice.sent !== undefined) {
        turn.checks.push({ text: String(notice.sent), index: turn.calls.length });
    }
};

/** What the prompt names, and where: `[{ ...mention, where, note? }]`, from the system prompt's text and each turn
 *  note's (`note`, its title, for a mention only a note makes). The notes titled in `ownWords` carry the conversation's
 *  or the owner's words (a summary, a handoff, standing instructions), not the sandbox's, and are passed over. */
export const promptMentions = (systemText, noteTexts, isProgram, ownWords = new Set()) => {
    const all = new Map();
    for (const mention of mentionsIn(systemText, isProgram)) {
        all.set(mention.id, { ...mention, where: "system prompt" });
    }
    for (const [title, text] of [...noteTexts].filter(([heading]) => !ownWords.has(heading))) {
        for (const mention of mentionsIn(text, isProgram)) {
            if (!all.has(mention.id)) {
                all.set(mention.id, { ...mention, where: `turn note "${title}"`, note: title });
            }
        }
    }
    return [...all.values()];
};

/** The programs on `PATH`, for telling a backticked command from a backticked value. */
export const programsOnPath = (path = process.env.PATH ?? "") => {
    const programs = new Set();
    for (const dir of path.split(":").filter(Boolean)) {
        try {
            readdirSync(dir).forEach((name) => programs.add(name));
        } catch (error) {
            // A PATH entry that is not there, or not ours to list, names no programs.
            missingAs(error, undefined, ["ENOENT", "ENOTDIR", "EACCES"]);
        }
    }
    return (name) => programs.has(name);
};
