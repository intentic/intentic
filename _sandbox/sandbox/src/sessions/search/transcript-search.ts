import { sdk } from "../../engines/claude-sdk.js";
import { matchOf, type MatchSnippet, quoteOf, type Speaker } from "@intentic/sandbox-contract/schemas/agent-search";
import type { TranscriptRow, TranscriptTool } from "@intentic/sandbox-contract/events/transcript";
import { oneLine } from "@intentic/base/one-line";
import { parsePromptEnvelope } from "../vocabulary/prompt-envelope.js";

// Spoken text, a side's own words, never tool output or protocol wrapping (preambles, attachment notes), is what the
// fleet filter and history search match on. Beside it a conversation's record also yields what it DID, marked by `via`:
// each tool call's name and target, each question card it raised, each notice, each run. Only `agents find` asks for
// those (fleet-recall.ts): an agent hunting the conversation that ran `curl --unix-socket …front.sock` was told nobody
// said it, because only speech was indexed. The board's filter and the history box stay speech only. This module holds
// the extraction and the write-lag overlay: prompts routed since boot, unioned into a search rather than replacing the
// index.

// What a line that is not speech records: a tool call (its name and target), a question card the agent raised, a notice
// that happened to the turn, and the run a row came from, so a run id from a log line finds its conversation.
export type LineVia = "ran" | "asked" | "notice" | "run";

// One thing said or done, whole, before any windowing. `via` is absent for speech, the pair `MatchSnippet` carries.
export interface SpokenLine {
    readonly text: string;
    readonly speaker: Speaker;
    readonly via?: LineVia;
}

const ROUTED_PER_SESSION = 200;

// Prompts routed since boot, by key, the oldest dropped past ROUTED_PER_SESSION, with the running totals the resource
// series reads.
const promptOverlay = () => {
    const held = new Map<string, SpokenLine[]>();
    let lines = 0;
    let textCharacters = 0;
    const count = (counted: readonly SpokenLine[], sign: 1 | -1): void => {
        lines += sign * counted.length;
        textCharacters += sign * counted.reduce((total, line) => total + line.text.length, 0);
    };
    return {
        // A prompt being routed right now, searchable immediately, whether or not the transcript has flushed yet.
        record: (key: string, prompt: string): void => {
            const before = held.get(key) ?? [];
            const after = [...before, ...userMessageLines(prompt)].slice(-ROUTED_PER_SESSION);
            if (after.length > 0) {
                count(before, -1);
                count(after, 1);
                held.set(key, after);
            }
        },
        linesOf: (key: string): readonly SpokenLine[] => held.get(key) ?? [],
        metrics: () => ({ keys: held.size, lines, textCharacters }),
    };
};

// By provider session, and by conversation, which survives a provider or runtime switch.
const routed = promptOverlay();
const conversations = promptOverlay();
export const recordPrompt = routed.record;
export const recordConversationPrompt = conversations.record;

// Counters for the periodic resource series; covers only the write-lag overlay, not the durable index.
export const transcriptSearchMetrics = (): Readonly<Record<string, number>> => {
    const sessions = routed.metrics();
    const fleet = conversations.metrics();
    return {
        routedSessions: sessions.keys,
        routedLines: sessions.lines,
        routedTextCharacters: sessions.textCharacters,
        routedConversations: fleet.keys,
        conversationLines: fleet.lines,
        conversationTextCharacters: fleet.textCharacters,
    };
};

// Whitespace is collapsed once here rather than per query, so the durable index and this overlay window a hit the same
// way. Text is copied out of its parent, never sliced, so a stored line doesn't pin the whole original message in
// memory.
const spoken = (text: string, speaker: Speaker): SpokenLine[] => {
    const collapsed = text.replace(/\s+/gu, " ").trim();
    if (collapsed.length === 0) {
        return [];
    }
    return [{ text: Buffer.from(collapsed, "utf8").toString("utf8"), speaker }];
};

// What the sandbox puts to a working agent as a message of its own (a background job's progress, a watch that fired), which
// the record keeps among the user's: quoted under "You", it read as something the reader had typed.
const SANDBOX_NOTE = /^\[(?:sandbox: |watch )/u;

/** Whose words a line is, whatever side of the record it was stored on. */
export const speakerOf = (text: string, stored: Speaker): Speaker => (SANDBOX_NOTE.test(text) ? "agent" : stored);

// A stored user message as its turn was queued, a re-run's note included; a runtime handoff's history unfolds into its own lines.
const userMessageLines = (text: string): SpokenLine[] => {
    const { queued, handoff } = parsePromptEnvelope(text);
    return [
        ...(handoff?.history ?? []).flatMap((message) => spoken(message.text, message.role === "user" ? "user" : "agent")),
        ...spoken(queued, speakerOf(queued.trimStart(), "user")),
    ];
};

// A deed's line is its name and the start of its target: a command or a path is recognised by its opening, and a
// heredoc whole would make the index several times the size of everything said.
const DEED_CHARS = 160;

// Carried as the agent's, since a snippet names one of two sides; `via` is what says it was a deed, or the sandbox's.
const deed = (text: string, via: LineVia): SpokenLine[] => spoken(oneLine(text, DEED_CHARS), "agent").map((said) => ({ ...said, via }));

// A call's name with what it acted on, a delegation's own calls included; a call with no target (an MCP tool, a
// subagent) is found by its name, a subagent also by its one-line ask, and an MCP call by the opening of its input.
const toolLines = (tools: readonly TranscriptTool[]): SpokenLine[] =>
    tools.flatMap((tool) => [
        ...deed([tool.name, tool.target ?? tool.subagent?.description ?? tool.input ?? ""].join(" "), "ran"),
        ...toolLines(tool.children ?? []),
    ]);

// A question card as the agent asked it, with what was picked, one line a question.
const questionLines = (question: TranscriptRow["question"]): SpokenLine[] =>
    (question?.questions ?? []).flatMap((asked) => {
        const picks = question?.answers?.[asked.question] ?? [];
        return deed(picks.length === 0 ? asked.question : `${asked.question} → ${picks.join(", ")}`, "asked");
    });

// The deeds of these rows, each line once: the same file read twenty times is one line, not twenty.
const deedLinesOf = (messages: readonly TranscriptRow[]): SpokenLine[] => {
    const lines = messages.flatMap((message) => [
        ...(message.role === "notice" ? deed(message.text, "notice") : []),
        ...questionLines(message.question),
        ...toolLines(message.tools ?? []),
    ]);
    const runs = [...new Set(messages.flatMap((message) => (message.run === undefined ? [] : [message.run])))];
    const seen = new Set<string>();
    return [...lines, ...runs.flatMap((run) => deed(`run ${run}`, "run"))].filter((line) => {
        const key = `${line.via ?? ""}:${line.text}`;
        if (seen.has(key)) {
            return false;
        }
        seen.add(key);
        return true;
    });
};

// Extraction that fills the durable index (search-index.ts): what each side said, then what the conversation did.
// Thinking and tool output are neither.
export const spokenLinesOf = (messages: readonly TranscriptRow[]): SpokenLine[] => [
    ...messages.flatMap((message) => {
        if (message.role === "user") {
            return userMessageLines(message.text);
        }
        return message.role === "assistant" ? spoken(message.text, "agent") : [];
    }),
    ...deedLinesOf(messages),
];

// Provider-neutral input for the fleet filter: the durable transcript's lines plus prompts routed but not yet appended
// to it.
export const conversationLines = (conversationId: string, recorded: readonly SpokenLine[]): readonly SpokenLine[] => [
    ...recorded,
    ...conversations.linesOf(conversationId),
];

// A stored turn's `message` field is an Anthropic message: a bare string, or a block array whose text blocks carry the
// prose. `tool_result`, `tool_use`, and `thinking` blocks are not speech.
interface StoredMessage {
    content?: string | { type?: string; text?: string }[];
}

const storedLines = (messages: readonly { type: string; message?: unknown }[]): SpokenLine[] => {
    const out: SpokenLine[] = [];
    for (const message of messages) {
        if (message.type !== "user" && message.type !== "assistant") {
            continue;
        }
        const content = (message.message as StoredMessage | undefined)?.content;
        const text =
            typeof content === "string"
                ? content
                : (content ?? [])
                      .filter((block) => block.type === "text" && typeof block.text === "string")
                      .map((block) => block.text)
                      .join("");
        out.push(...(message.type === "user" ? userMessageLines(text) : spoken(text, "agent")));
    }
    return out;
};

// A session's messages as the SDK keeps them; an all-projects search by id when `dir`'s worktree no longer resolves.
export const sessionMessages = async (dir: string, sessionId: string) => {
    const scoped = await sdk().getSessionMessages(sessionId, { dir });
    return scoped.length > 0 ? scoped : sdk().getSessionMessages(sessionId);
};

// Reads a session's transcript directly, uncached: the SDK's files run to tens of MB against a few KB of text. Called by
// the backfill, not per search.
export const readSessionLines = async (dir: string, sessionId: string): Promise<readonly SpokenLine[]> => storedLines(await sessionMessages(dir, sessionId));

// Write-lag overlay for a runtime session, the counterpart of `conversationLines` on the fleet side.
export const sessionOverlay = routed.linesOf;

// Evidence for a filtered card, from the write-lag overlay alone, not the durable index, by the index's own rule: the
// user's own words win over the agent's when both match, the oldest first, with how many of the lines matched; lines with
// the words apart answer only where none has them together.
export const matchLines = (lines: readonly SpokenLine[], needle: string, caseSensitive: boolean): MatchSnippet | undefined => {
    // Already collapsed by `spoken` at construction; nothing to normalize here.
    const { together, apart = [] } = Object.groupBy(lines, (line) => matchOf(line.text, needle, caseSensitive) ?? "none");
    const hits = together ?? apart;
    const quoted = hits.find((line) => line.speaker === "user") ?? hits[0];
    return quoted === undefined
        ? undefined
        : {
              text: quoteOf(quoted.text, needle, caseSensitive),
              speaker: quoted.speaker,
              messages: hits.length,
              ...(together === undefined ? { apart: true as const } : {}),
          };
};

// The evidence a hit is shown by, of what the index holds and what the overlay does: the words together beat them apart,
// then a recorded user line beats a prompt just sent, which beats the agent's. Counted as the fuller of the two, since the index catches the overlay up.
export const evidenceOf = <Indexed extends Omit<MatchSnippet, "text">>(
    indexed: Indexed | undefined,
    pending: MatchSnippet | undefined,
): Indexed | MatchSnippet | undefined => {
    if (indexed !== undefined && pending !== undefined && indexed.apart !== pending.apart) {
        return indexed.apart === true ? pending : indexed;
    }
    const shown = indexed?.speaker !== "user" && pending?.speaker === "user" ? pending : (indexed ?? pending);
    return shown === undefined ? undefined : { ...shown, messages: Math.max(indexed?.messages ?? 0, pending?.messages ?? 0) };
};
