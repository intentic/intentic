// ONE CLAUDE CODE SESSION FILE AS THE FEW EVENTS THE LEDGER READS: prompts, calls, results, what hooks said, Stops, the
// loop's own reminders and the system prompt's size. Streamed; the request blobs, most of a session's bytes, are passed
// over unparsed.
import { rowsOf } from "./read.mjs";

// A result line worth keeping for "did the agent's own check show the same thing": error-shaped lines only.
const RESULT_LINE = /error|✗|\bfail/iu;
const RESULT_LINES = 80;
const RESULT_LINE_CHARS = 300;
// A hook's text past this is a log, not a note; its full length is still counted.
const HOOK_CHARS = 12_000;

// A message's text: a string, or the text blocks of a block list (an image block has none).
const textOf = (content) =>
    Array.isArray(content) ? content.map((block) => (block instanceof Object ? (block.text ?? "") : String(block ?? ""))).join("\n") : String(content ?? "");

const clipped = (value, max) => (value === undefined || value === null ? undefined : String(value).slice(0, max));

const skipped = (line) => line.startsWith('{"type":"api-request') || line.startsWith('{"type":"queue-operation') || line.startsWith('{"type":"atis-latch');

// The attachments that are hooks' words (counted as notes) or the ledger's own reading, never a reminder.
const NOT_REMINDERS = new Set(["hook_additional_context", "hook_success", "hook_blocking_error", "hook_non_blocking_error", "prompt_snapshot"]);

const callOf = (block, ts) => {
    const input = block.input ?? {};
    return {
        k: "call",
        ts,
        id: block.id,
        name: block.name,
        file: clipped(input.file_path ?? input.notebook_path ?? input.path, 400),
        command: clipped(input.command, 4000),
        code: clipped(input.code, 4000),
        skill: clipped(input.skill, 100),
    };
};

const resultOf = (block, ts) => ({
    k: "result",
    ts,
    id: block.tool_use_id,
    error: block.is_error === true,
    lines: textOf(block.content)
        .split("\n")
        .filter((line) => RESULT_LINE.test(line))
        .slice(0, RESULT_LINES)
        .map((line) => line.slice(0, RESULT_LINE_CHARS)),
});

const hookOf = (attachment, text, ts, extra = {}) => ({
    k: "hook",
    ts,
    at: attachment.hookEvent ?? attachment.hookName?.split(":")[0],
    id: attachment.toolUseID,
    text: text.slice(0, HOOK_CHARS),
    chars: text.length,
    ...extra,
});

// What one attachment row adds: a hook's words, the system prompt's size, or a reminder the loop rendered to the model.
const attachmentEvents = (row, ts, systemShare) => {
    const attachment = row.attachment ?? {};
    if (attachment.type === "hook_additional_context" || attachment.type === "hook_success") {
        const texts = Array.isArray(attachment.content) ? attachment.content : [attachment.content];
        return texts.filter((text) => text !== undefined && text !== null && String(text).trim() !== "").map((text) => hookOf(attachment, String(text), ts));
    }
    if (attachment.type === "hook_blocking_error") {
        const text = String(attachment.blockingError?.blockingError ?? "");
        return text === "" ? [] : [hookOf(attachment, text, ts, { blocked: true })];
    }
    if (attachment.type === "prompt_snapshot") {
        return [{ k: "system", ts, chars: systemShare(attachment.systemPrompt ?? []) }];
    }
    if (NOT_REMINDERS.has(attachment.type) || !Array.isArray(row.rendered)) {
        return [];
    }
    const chars = row.rendered.reduce((sum, part) => sum + String(part?.content ?? "").length, 0);
    return chars > 0 ? [{ k: "reminder", ts, type: attachment.type, chars }] : [];
};

// What one user row adds: the results it carries, or, when it carries none and is not the loop's own, a new prompt.
const userEvents = (row, ts) => {
    const content = row.message?.content;
    const results = Array.isArray(content) ? content.filter((block) => block?.type === "tool_result") : [];
    if (results.length > 0) {
        return results.map((block) => resultOf(block, ts));
    }
    return row.isMeta === true || row.isCompactSummary === true || row.isVisibleInTranscriptOnly === true ? [] : [{ k: "prompt", ts }];
};

/**
 * The session at `path` as `{ events, sessionId, branch }`, only what happened between `since` and `until` (epoch ms).
 * `systemShare(systemPrompt)` gives the characters of a stored system prompt that are the sandbox's own.
 */
export const readSession = async (path, { since, until, systemShare }) => {
    const events = [];
    let sessionId;
    let branch;
    // When the model last said or got something: a Stop's wait runs from there.
    let lastSaid;
    for await (const row of rowsOf(path, (line) => !skipped(line))) {
        const ts = Date.parse(row.timestamp ?? "");
        sessionId ??= row.sessionId;
        branch ??= row.gitBranch;
        if (!(ts >= since && ts <= until)) {
            continue;
        }
        if (row.type === "assistant") {
            lastSaid = ts;
            events.push(...(row.message?.content ?? []).filter((block) => block?.type === "tool_use").map((block) => callOf(block, ts)));
        } else if (row.type === "user") {
            const added = userEvents(row, ts);
            if (added[0]?.k === "result") {
                lastSaid = ts;
            }
            events.push(...added);
        } else if (row.type === "attachment") {
            events.push(...attachmentEvents(row, ts, systemShare));
        } else if (row.type === "system" && row.subtype === "stop_hook_summary") {
            const texts = (row.hookAdditionalContext ?? []).map(String);
            events.push({ k: "stop", ts, texts, waited: lastSaid === undefined ? undefined : ts - lastSaid, prevented: row.preventedContinuation === true });
        }
    }
    return { events, sessionId, branch };
};
