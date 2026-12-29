import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { lstat, open, readdir, realpath, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { isInside } from "@intentic/base/contained";
import { errnoCode, undefinedIfMissing } from "@intentic/base/errors";
import { TRIM_KEEPS_RESULTS } from "@intentic/sandbox-contract/schemas/providers/handoff";
import { thawClaudeSession } from "../../../sessions/session-freeze.js";
import { readRegularFile } from "../../../store/plain-files/regular-file.js";
import { trimPlan } from "./claude-session-trim.js";

/* A COPY OF A CLAUDE CODE SESSION, TO RESUME INSTEAD OF THE ORIGINAL.

   When a spent allowance holds a turn and the prompt cache has gone cold, resuming the session re-reads all of it, and
   every call of the next turn reads it again. Most of it is old tool output (~94% by characters, measured over 400
   sessions). A trimmed copy keeps every word the person and the agent wrote and every
   tool call, and replaces the tool results it does not need with a one-line stub naming what was there: those a later
   result shows again, and the old ones nothing recent names, short of guidance (claude-session-trim.ts says which). It
   strips thinking too, since an edited history invalidates the thinking after it and no other session can read it.

   The copy is written beside the original under a new id, so the CLI resumes it exactly as it resumes the original, and
   the original stays untouched: the conversation's history, a rewind and a fork all still read it.

   A compaction starts a new chain at its boundary, and names the messages before it that it kept word for word. Those
   stand before the boundary in the file, off the chain, and the CLI links them back in as it loads: only where the file
   holds every one of them, else it drops them all. So a copy takes them too (withPreserved), and names on the boundary
   only those it still holds (keptOnBoundary). Calls a reply made side by side branch off the chain the same way: only one
   of them leads on to the next message, and the CLI finds the others by the reply's id (withSideBySide). */

export interface SessionLine {
    readonly raw: string;
    // Parsed entry; undefined for a line that is not JSON, which is kept verbatim and never edited.
    readonly entry: SessionEntry | undefined;
}

export interface SessionBlock {
    readonly type: string;
    readonly [key: string]: unknown;
}

export interface SessionEntry {
    readonly type?: string;
    readonly uuid?: string;
    readonly parentUuid?: string | null;
    readonly isSidechain?: boolean;
    readonly isMeta?: boolean;
    readonly isApiErrorMessage?: boolean;
    readonly isCompactSummary?: boolean;
    // On a compaction's boundary: the messages before it that it kept, which the CLI links back in after the summary.
    readonly compactMetadata?: {
        readonly preservedMessages?: { readonly uuids?: readonly string[]; readonly allUuids?: readonly string[]; readonly [key: string]: unknown };
        readonly preservedSegment?: { readonly headUuid?: string; readonly tailUuid?: string; readonly [key: string]: unknown };
        readonly [key: string]: unknown;
    };
    readonly sessionId?: string;
    readonly message?: {
        readonly id?: string;
        readonly model?: string;
        readonly content?: string | SessionBlock[];
        readonly usage?: {
            readonly input_tokens?: number;
            readonly cache_read_input_tokens?: number;
            readonly cache_creation_input_tokens?: number;
            readonly output_tokens?: number;
            // The request's cache write split by the lifetime it went in under (prompt-cache.ts ttlFromCacheCreation).
            readonly cache_creation?: {
                readonly ephemeral_5m_input_tokens?: number | null;
                readonly ephemeral_1h_input_tokens?: number | null;
            } | null;
        };
    };
    readonly [key: string]: unknown;
}

export const parseSession = (text: string): SessionLine[] =>
    text
        .split("\n")
        .filter((raw) => raw !== "")
        .map((raw) => {
            try {
                return { raw, entry: JSON.parse(raw) as SessionEntry };
            } catch {
                return { raw, entry: undefined };
            }
        });

export const isMainEntry = (entry: SessionEntry | undefined): entry is SessionEntry =>
    entry !== undefined && entry.isSidechain !== true && (entry.type === "user" || entry.type === "assistant");

export const blocksOf = (entry: SessionEntry): SessionBlock[] => {
    const content = entry.message?.content;
    return typeof content === "string" ? [{ type: "text", text: content }] : (content ?? []);
};

// A message a person typed (or the sandbox sent as the turn's prompt), as opposed to a tool result or harness meta.
export const humanText = (entry: SessionEntry | undefined): string | undefined => {
    if (!isMainEntry(entry) || entry.type !== "user" || entry.isMeta === true || entry.isCompactSummary === true) {
        return undefined;
    }
    const blocks = blocksOf(entry);
    if (blocks.some((block) => block.type === "tool_result")) {
        return undefined;
    }
    const text = blocks
        .filter((block) => block.type === "text")
        .map((block) => String(block["text"] ?? ""))
        .join("\n")
        .trim();
    return text === "" || text.startsWith("<local-command") || text.startsWith("<command-") ? undefined : text;
};

// Context the model read on the API call behind this entry; undefined for an entry with no usage of its own.
export const contextOf = (entry: SessionEntry | undefined): number | undefined => {
    const usage = isMainEntry(entry) && entry.type === "assistant" && entry.isApiErrorMessage !== true ? entry.message?.usage : undefined;
    return usage === undefined ? undefined : (usage.input_tokens ?? 0) + (usage.cache_read_input_tokens ?? 0) + (usage.cache_creation_input_tokens ?? 0);
};

// What the session knew at `cut`: the ancestors of the entry the next line continued from, in file order. A session
// file also holds abandoned branches (a retried request, a rewind) that no resume loads, so a copy starts from this
// chain rather than from every line above the cut.
export const chainBefore = (lines: readonly SessionLine[], cut: number): SessionLine[] => {
    const at = new Map<string, number>();
    for (let index = 0; index < cut; index += 1) {
        const uuid = lines[index]?.entry?.uuid;
        if (uuid !== undefined) {
            at.set(uuid, index);
        }
    }
    let leaf = lines[cut]?.entry?.parentUuid ?? undefined;
    if (leaf === undefined || !at.has(leaf)) {
        leaf = undefined;
        for (let index = cut - 1; index >= 0 && leaf === undefined; index -= 1) {
            leaf = isMainEntry(lines[index]?.entry) ? lines[index]?.entry?.uuid : undefined;
        }
    }
    const kept: number[] = [];
    const seen = new Set<string>();
    for (let uuid = leaf; uuid !== undefined && at.has(uuid) && !seen.has(uuid); ) {
        seen.add(uuid);
        const index = at.get(uuid)!;
        kept.push(index);
        uuid = lines[index]?.entry?.parentUuid ?? undefined;
    }
    return withSideBySide(lines, cut, new Set(kept)).map((index) => lines[index]!);
};

const idsOf = (entry: SessionEntry | undefined, type: "tool_use" | "tool_result", key: "id" | "tool_use_id"): string[] =>
    isMainEntry(entry) ? blocksOf(entry).flatMap((block) => (block.type === type ? [String(block[key])] : [])) : [];

// The chain's lines and, for each reply on it, the calls that reply made side by side with their results: a copy without
// them would tell the model its own calls came back with nothing.
const withSideBySide = (lines: readonly SessionLine[], cut: number, chain: ReadonlySet<number>): number[] => {
    const before = lines.slice(0, cut);
    const replies = new Set([...chain].flatMap((index) => (lines[index]?.entry?.type === "assistant" ? (lines[index].entry.message?.id ?? []) : [])));
    const kept = new Set(chain);
    for (const [index, { entry }] of before.entries()) {
        if (isMainEntry(entry) && entry.type === "assistant" && entry.message?.id !== undefined && replies.has(entry.message.id)) {
            kept.add(index);
        }
    }
    const calls = new Set([...kept].flatMap((index) => idsOf(lines[index]?.entry, "tool_use", "id")));
    const answered = new Set([...kept].flatMap((index) => idsOf(lines[index]?.entry, "tool_result", "tool_use_id")));
    for (const [index, { entry }] of before.entries()) {
        const ids = kept.has(index) ? [] : idsOf(entry, "tool_result", "tool_use_id");
        if (ids.some((id) => calls.has(id) && !answered.has(id))) {
            kept.add(index);
            ids.forEach((id) => answered.add(id));
        }
    }
    return [...kept].toSorted((a, b) => a - b);
};

// The chain with the messages its compaction kept from before the boundary, in file order. Left as it is where the file
// no longer holds one of them, since the CLI then loads none.
export const withPreserved = (lines: readonly SessionLine[], chain: readonly SessionLine[]): SessionLine[] => {
    const named = chain.findLast(({ entry }) => entry?.compactMetadata?.preservedMessages !== undefined)?.entry?.compactMetadata?.preservedMessages?.uuids ?? [];
    if (named.length === 0) {
        return [...chain];
    }
    const wanted = new Set(named);
    const kept = new Set(chain);
    const found = new Set<string>();
    for (const line of lines) {
        const uuid = line.entry?.uuid;
        if (uuid !== undefined && wanted.has(uuid) && !found.has(uuid)) {
            found.add(uuid);
            kept.add(line);
        }
    }
    return found.size === wanted.size ? lines.filter((line) => kept.has(line)) : [...chain];
};

// The chain without what the refused request left at its end: the provider's error reply, and (when `unanswered` is
// dropped) the person's message nothing answered, which the re-run sends again with its own note. Tool results at the
// end stay: they answer the tool calls above them, and a call left without its result is refused by the API.
export const answeredChain = (chain: readonly SessionLine[], dropUnanswered: boolean): SessionLine[] => {
    let end = chain.length;
    while (end > 0) {
        const entry = chain[end - 1]?.entry;
        const failed = entry?.type === "assistant" && entry.isApiErrorMessage === true;
        const unanswered = dropUnanswered && humanText(entry) !== undefined;
        if (!failed && !unanswered && isMainEntry(entry)) {
            break;
        }
        end -= 1;
    }
    return chain.slice(0, end);
};

// Chars of message content the API is sent for these entries: the base a token estimate scales.
export const contentChars = (lines: readonly SessionLine[]): number =>
    lines.reduce((sum, line) => (isMainEntry(line.entry) ? sum + JSON.stringify(line.entry.message?.content ?? "").length : sum), 0);

// The main chain's message blocks in order, what the trim plan reads.
export const mainBlocks = (chain: readonly SessionLine[]): SessionBlock[] => chain.flatMap(({ entry }) => (isMainEntry(entry) ? blocksOf(entry) : []));

const THINKING = new Set(["thinking", "redacted_thinking"]);
const INPUT_STRING_CAP = 600;

const capInput = (value: unknown): unknown => {
    if (typeof value === "string") {
        return value.length > INPUT_STRING_CAP ? `${value.slice(0, INPUT_STRING_CAP)}… [${value.length - INPUT_STRING_CAP} chars cut at hand-off]` : value;
    }
    if (Array.isArray(value)) {
        return value.map(capInput);
    }
    if (value !== null && typeof value === "object") {
        return Object.fromEntries(Object.entries(value).map(([key, inner]) => [key, capInput(inner)]));
    }
    return value;
};

const withSession = (entry: SessionEntry, sessionId: string, parentUuid?: string | null): SessionEntry => ({
    ...entry,
    ...(entry.sessionId === undefined ? {} : { sessionId }),
    ...(parentUuid === undefined ? {} : { parentUuid }),
});

// A compaction's boundary naming only the kept messages the copy still holds: one line left with nothing to send (it was all
// thinking) is gone from the copy, and a boundary still naming it would lose the CLI every other one.
const keptOnBoundary = (entry: SessionEntry, removed: ReadonlyMap<string, unknown>): SessionEntry => {
    const { compactMetadata: meta } = entry;
    const uuids = meta?.preservedMessages?.uuids;
    if (meta === undefined || uuids === undefined || !uuids.some((uuid) => removed.has(uuid))) {
        return entry;
    }
    const left = (named: readonly string[]): string[] => named.filter((uuid) => !removed.has(uuid));
    const kept = left(uuids);
    const { preservedMessages, preservedSegment, ...rest } = meta;
    return {
        ...entry,
        compactMetadata: {
            ...rest,
            preservedMessages: { ...preservedMessages, uuids: kept, ...(preservedMessages?.allUuids === undefined ? {} : { allUuids: left(preservedMessages.allUuids) }) },
            ...(preservedSegment === undefined || kept.length === 0 ? {} : { preservedSegment: { ...preservedSegment, headUuid: kept[0]!, tailUuid: kept.at(-1)! } }),
        },
    };
};

// The results a copy keeps whole and the ones it replaces with a stub, by tool_use id (claude-session-trim.ts TrimPlan).
export interface CopyPlan {
    readonly kept: ReadonlySet<string>;
    readonly cleared: ReadonlyMap<string, { readonly stub: string }>;
}

export interface CopyStats {
    readonly cleared: number;
    readonly kept: number;
    readonly droppedLines: number;
}

// The chain as a session file of its own, renamed to `sessionId`. With a finite `keep`, every user word, agent word and
// tool call stays while the results trimPlan clears (all but the newest `keep`, short of what it keeps for being named
// or guidance, and anything shown again later) become stubs, the inputs of the calls whose results went are capped,
// and thinking is stripped; `keep: Infinity` copies the messages whole and only strips thinking. A line
// left with no content is removed and its children re-parented, so the uuid chain the CLI resumes along stays whole.
// `plan` replaces the trim plan, for a bench comparing another one or a prune the model named (context-prune.ts), and
// `keepThinking` leaves thinking where it was, for a copy that changes nothing the model did not name.
export const copySession = (
    chain: readonly SessionLine[],
    keep: number,
    sessionId: string,
    plan: CopyPlan = trimPlan(mainBlocks(chain), keep),
    options: { readonly keepThinking?: boolean } = {},
): { text: string; stats: CopyStats } => {
    const { kept, cleared: stubs } = plan;
    const removed = new Map<string, string | null>();
    const out: SessionEntry[] = [];
    const raw: string[] = [];
    let cleared = 0;
    for (const line of chain) {
        const entry = line.entry;
        if (entry === undefined) {
            raw.push(line.raw);
            continue;
        }
        if (!isMainEntry(entry) || typeof entry.message?.content === "string") {
            out.push(entry);
            continue;
        }
        const content = blocksOf(entry).flatMap((block): SessionBlock[] => {
            if (THINKING.has(block.type) && options.keepThinking !== true) {
                return [];
            }
            const stub = block.type === "tool_result" ? stubs.get(String(block["tool_use_id"])) : undefined;
            if (stub !== undefined) {
                cleared += 1;
                return [{ ...block, content: stub.stub }];
            }
            if (block.type === "tool_use" && !kept.has(String(block["id"]))) {
                return [{ ...block, input: capInput(block["input"]) }];
            }
            return [block];
        });
        if (content.length === 0 && entry.uuid !== undefined) {
            removed.set(entry.uuid, entry.parentUuid ?? null);
            continue;
        }
        out.push({ ...entry, message: { ...entry.message, content } });
    }
    const reparent = (parent: string | null | undefined): string | null | undefined => {
        let current = parent;
        while (typeof current === "string" && removed.has(current)) {
            current = removed.get(current);
        }
        return current;
    };
    const text = [...raw, ...out.map((entry) => JSON.stringify(withSession(keptOnBoundary(entry, removed), sessionId, entry.parentUuid === undefined ? undefined : reparent(entry.parentUuid))))]
        .join("\n")
        .concat("\n");
    return { text, stats: { cleared, kept: kept.size, droppedLines: removed.size } };
};

/* ---------- on disk ---------- */

// A session id is the CLI's own UUID; anything else is refused rather than joined into a path.
const SESSION_ID = /^[\w-]+$/u;

// The CLI files a transcript under its cwd, sanitized; the id alone finds it wherever the turn ran. Thawed first, if the
// cold-session sweep compressed it (sessions/session-freeze.ts). Spelled under the store's real path, and only a file
// that is itself no link: a fenced or jailed turn writes its own store, and a link there could name another
// conversation's session, which a copy would hand to this one's next turn.
const sessionFileOf = async (store: string, sessionId: string): Promise<string | undefined> => {
    if (!SESSION_ID.test(sessionId)) {
        return undefined;
    }
    await thawClaudeSession(store, sessionId);
    const root = await realpath(store).catch(undefinedIfMissing);
    if (root === undefined) {
        return undefined;
    }
    const projects = join(root, "projects");
    const dirs = (await readdir(projects, { withFileTypes: true }).catch(undefinedIfMissing)) ?? [];
    const paths = dirs.filter((dir) => dir.isDirectory()).map((dir) => join(projects, dir.name, `${sessionId}.jsonl`));
    const found = await Promise.all(paths.map(async (path) => ((await lstat(path).catch(undefinedIfMissing))?.isFile() === true ? path : undefined)));
    return found.find((path) => path !== undefined);
};

// The session file's text, opened without following a link at its name and read only when the file as opened really is
// inside the store (regular-file.ts): asked of the descriptor, so a folder on the way swapped for a link after the
// lookup above leads nowhere. Undefined for a file that is gone or refused.
const readSessionText = async (store: string, path: string): Promise<string | undefined> => {
    const root = await realpath(store).catch(undefinedIfMissing);
    if (root === undefined) {
        return undefined;
    }
    try {
        return (await readRegularFile(path, { follow: false, roots: [root] }))?.bytes.toString("utf8");
    } catch (error) {
        if (errnoCode(error) === "ENOENT" || errnoCode(error) === "ELOOP") {
            return undefined;
        }
        throw error;
    }
};

/**
 * Writes `name`, a new session, beside the session file at `path`: into its folder as opened (never a link at its
 * name), only when that folder really is inside `store`, and never over a name already there, a link included. The
 * folder is the turn's own to write, so it is asked of the descriptor rather than the name.
 */
export const writeBesideSession = async (store: string, path: string, name: string, text: string): Promise<void> => {
    const root = await realpath(store);
    const folder = await open(dirname(path), constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
    try {
        const at = `/proc/self/fd/${String(folder.fd)}`;
        if (!isInside(root, await realpath(at))) {
            throw new Error(`the session's folder is not inside its store`);
        }
        await writeFile(join(at, name), text, { flag: "wx" });
    } finally {
        await folder.close();
    }
};

// What resuming the session would carry, measured on the file: the chain a resume loads, with the refused request's
// leftovers dropped. Undefined when the store holds no such session, or it holds nothing to carry.
export const readSessionChain = async (
    store: string,
    sessionId: string,
    dropUnanswered: boolean,
): Promise<{ path: string; chain: SessionLine[] } | undefined> => {
    const path = await sessionFileOf(store, sessionId);
    if (path === undefined) {
        return undefined;
    }
    const text = await readSessionText(store, path);
    if (text === undefined) {
        return undefined;
    }
    const lines = parseSession(text);
    const chain = answeredChain(chainBefore(lines, lines.length), dropUnanswered);
    // Asked of the chain alone: a compaction nothing has answered since holds only what came before it.
    return chain.some((line) => isMainEntry(line.entry) && line.entry.type === "assistant") ? { path, chain: withPreserved(lines, chain) } : undefined;
};

// The newest context a call in the chain measured: what resuming it re-reads, give or take the request on top.
export const chainContext = (chain: readonly SessionLine[]): number | undefined => {
    for (let index = chain.length - 1; index >= 0; index -= 1) {
        const context = contextOf(chain[index]?.entry);
        if (context !== undefined) {
            return context;
        }
    }
    return undefined;
};

// The part of a context that is not the conversation (system prompt, tool definitions), which no trim shrinks. Read off
// the session's first call when it has one, capped: a first call already carrying a long prompt is mostly conversation.
const OVERHEAD_CAP = 30_000;

export const overheadOf = (chain: readonly SessionLine[]): number => {
    for (const line of chain) {
        const context = contextOf(line.entry);
        if (context !== undefined) {
            return Math.min(context, OVERHEAD_CAP);
        }
    }
    return OVERHEAD_CAP;
};

export interface CopyEstimate {
    // What resuming the session as it is re-reads.
    readonly carryTokens: number;
    // What a trimmed copy would start from.
    readonly trimTokens: number;
    // How many tool outputs trimming clears.
    readonly cleared: number;
    // The part of either that is not the conversation (system prompt, tool definitions), which a fresh session pays too.
    readonly overhead: number;
}

// The two sizes, scaled from the session's own measured context by the share of its characters each keeps: tokens per
// character differ between sessions (code, prose, JSON), so the session's own ratio, not a constant, carries it.
export const estimateCopy = (chain: readonly SessionLine[], measured: number | undefined): CopyEstimate | undefined => {
    const carryTokens = measured ?? chainContext(chain);
    if (carryTokens === undefined) {
        return undefined;
    }
    const full = contentChars(chain);
    const { text, stats } = copySession(chain, TRIM_KEEPS_RESULTS, "estimate");
    const trimmed = contentChars(parseSession(text));
    const overhead = Math.min(carryTokens, overheadOf(chain));
    const perChar = full === 0 ? 0 : (carryTokens - overhead) / full;
    return { carryTokens, trimTokens: Math.round(overhead + trimmed * perChar), cleared: stats.cleared, overhead };
};

// Writes the copy beside the original and answers its id, which a turn resumes like any session. `keep` as copySession.
export const writeSessionCopy = async (
    store: string,
    sessionId: string,
    options: { readonly keep: number; readonly dropUnanswered: boolean },
): Promise<({ readonly sessionId: string } & CopyStats & { readonly chars: number; readonly fromChars: number }) | undefined> => {
    const read = await readSessionChain(store, sessionId, options.dropUnanswered);
    if (read === undefined) {
        return undefined;
    }
    const copyId = randomUUID();
    const { text, stats } = copySession(read.chain, options.keep, copyId);
    await writeBesideSession(store, read.path, `${copyId}.jsonl`, text);
    return { sessionId: copyId, ...stats, chars: contentChars(parseSession(text)), fromChars: contentChars(read.chain) };
};
