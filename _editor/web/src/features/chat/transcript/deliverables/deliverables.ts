import { deliverableKindOf, type LeftKind, leftKindOf } from "@intentic/sandbox-contract/text/documents";
import { artifactPathOf } from "@intentic/sandbox-contract/text/files/artifacts-dir";
import type { TranscriptTool } from "@intentic/sandbox-contract/events/transcript";
import type { FileDraftView } from "../../../../models/conversations/session/turnLiveState";
import type { ChatMessage, ChatTurn } from "../../../../models/conversations/transcript/transcript";

// The files a turn made or changed that a person opens rather than reads as code (a Word file, a deck, a sheet, a PDF, a
// web page), for the row under its answer. Read off the calls' own records, so a live chat and a reopened one list the
// same: an edit's locations and diff, and a command's locations, where the daemon names what the command wrote
// (_sandbox/sandbox/src/agent/tools/produced-documents.ts). Pure over the rows, like the turn's pictures (shots.ts).
//
// In the artifacts folder more counts (a Markdown report, a video, an archive: leftKindOf), and what the turn left there
// is on its record whichever call wrote it (TranscriptRow.made): the answer describes such a file about as often as it
// names one, and a reader who was not given the name could only go looking.

export interface ChatDeliverable {
    readonly path: string;
    readonly kind: Exclude<LeftKind, "picture">;
    // It counts for where it lies rather than as a recorded result: the daemon serves it with the rest of the workspace,
    // never to a reader who has only the conversation (_sandbox/sandbox/src/conversations/produced-files.ts).
    readonly left?: true;
    // The turn wrote it from nothing, rather than changing one that was there.
    readonly whole?: true;
    // The turn's last words name it.
    readonly named?: true;
    // The turn it belongs to (ChatTurn.id).
    readonly turnId: number;
}

// What a listed file is besides its path and turn.
type Listed = Omit<ChatDeliverable, "path" | "turnId">;

// One call's effect on a file: written (made or changed), or deleted.
interface RowWrite {
    readonly path: string;
    readonly deleted: boolean;
    readonly whole?: true;
}

// Paths an adapter spelled with a leading `./` are the same file as without (liveWrites.ts has the same fold), and one in
// the artifacts folder is the same from whichever copy of the workspace it was spelled.
const tidy = (path: string): string => artifactPathOf(path) ?? (path.startsWith(`./`) ? path.slice(2) : path);

// A path that leads out of the workspace (`/tmp/page.html`, another drive, a home folder): the sandbox opens, serves and
// shares files of the workspace alone, so one listed would offer presses that can only fail.
const isOutside = (path: string): boolean => /^(?:[\\/~]|[a-z]:[\\/]|\.\.(?:[\\/]|$))/iu.test(path);

// What a path is as a listed file; a picture has the strip beside this row (shots.ts).
const listedAs = (path: string): Listed | undefined => {
    const recorded = deliverableKindOf(path);
    if (recorded !== undefined) {
        return { kind: recorded };
    }
    const kind = leftKindOf(path);
    return kind === undefined || kind === `picture` ? undefined : { kind, left: true };
};

// What a settled call wrote. An edit that failed wrote nothing; a command's locations are only what the daemon found it
// wrote, so any settled one counts; a read, a search or a fetch touched files without making them.
const writesOf = (tool: TranscriptTool): readonly RowWrite[] => {
    if (tool.status !== `completed` && !(tool.category === `execute` && tool.status === `failed`)) {
        return [];
    }
    const located = (tool.locations ?? []).map((location) => location.path);
    switch (tool.category) {
        case `edit`: {
            const diffs = (tool.content ?? []).flatMap((entry) => (entry.type === `diff` ? [entry] : []));
            const whole = new Set(diffs.filter((diff) => diff.oldText === undefined).map((diff) => tidy(diff.path)));
            return [...located, ...diffs.map((diff) => diff.path)].map((spelled) => {
                const path = tidy(spelled);
                return whole.has(path) ? { path, deleted: false, whole: true } : { path, deleted: false };
            });
        }
        case `execute`:
            return located.map((path) => ({ path: tidy(path), deleted: false }));
        case `delete`:
            return located.map((path) => ({ path: tidy(path), deleted: true }));
        default:
            return [];
    }
};

// Depth-first in the order the row drew its calls, a delegation's own calls right after the card that started them.
const writesOfTools = (tools: readonly TranscriptTool[], into: RowWrite[]): RowWrite[] => {
    for (const tool of tools) {
        into.push(...writesOf(tool));
        writesOfTools(tool.children ?? [], into);
    }
    return into;
};

const isMarkdown = (path: string): boolean => /\.md$/iu.test(path);

// What a row's list is read for: files to list, and markdown files, some of which are notes (ChatTurnNotes).
const isListed = (path: string): boolean => !isOutside(path) && (listedAs(path) !== undefined || isMarkdown(path));

// Keyed by the row object, which a change replaces rather than mutates (shots.ts has the same cache and the reason).
const byRow = new WeakMap<ChatMessage, readonly RowWrite[]>();

const rowWrites = (message: ChatMessage): readonly RowWrite[] => {
    const held = byRow.get(message);
    if (held !== undefined) {
        return held;
    }
    const found = message.role === `assistant` && message.tools !== undefined ? writesOfTools(message.tools, []).filter((write) => isListed(write.path)) : [];
    byRow.set(message, found);
    return found;
};

// The workspace file a row's drawn page was built from, if it was one.
const shownIn = (message: ChatMessage): string | undefined => {
    const source = message.page?.source ?? message.pageAsk?.page.source;
    return source === undefined ? undefined : tidy(source);
};

// The turn's closing words, where an answer says which files are its result.
const lastWordsOf = (turn: ChatTurn): string => turn.messages.findLast((message) => message.role === `assistant` && message.text.trim() !== ``)?.text ?? ``;

const fileOf = (path: string): string => path.slice(path.lastIndexOf(`/`) + 1);

// Which web pages the words name: by path, or by file name where no other page listed goes by it.
const namedIn = (words: string, paths: readonly string[]): ReadonlySet<string> => {
    const files = paths.map(fileOf);
    return new Set(paths.filter((path) => words.includes(path) || (words.includes(fileOf(path)) && files.filter((file) => file === fileOf(path)).length === 1)));
};

// A turn's files in the order it last wrote them, then the ones only the disk told of; one it deleted afterwards is gone
// from the list, since there is nothing left to open, and so is a page the answer already shows drawn, until it is
// written again.
export const deliverablesOfTurn = (turn: ChatTurn): readonly ChatDeliverable[] => {
    const last = new Map<string, Listed>();
    const shown = new Set<string>();
    for (const message of turn.messages) {
        for (const write of rowWrites(message)) {
            const before = last.get(write.path);
            last.delete(write.path);
            const listed = listedAs(write.path);
            if (!write.deleted && listed !== undefined) {
                last.set(write.path, write.whole === true || before?.whole === true ? { ...listed, whole: true } : listed);
                shown.delete(write.path);
            }
        }
        const drawn = shownIn(message);
        if (drawn !== undefined) {
            last.delete(drawn);
            shown.add(drawn);
        }
        for (const path of message.made ?? []) {
            const listed = listedAs(path);
            if (listed !== undefined && !last.has(path) && !shown.has(path)) {
                last.set(path, { ...listed, left: true });
            }
        }
    }
    const pages = [...last].flatMap(([path, { kind }]) => (kind === `html` ? [path] : []));
    const named = pages.length === 0 ? new Set<string>() : namedIn(lastWordsOf(turn), pages);
    return [...last].map(([path, listed]) => ({ path, ...listed, ...(named.has(path) ? { named: true as const } : {}), turnId: turn.id }));
};

/**
 * Whether a web page is the project's own source rather than something the turn hands over: HTML outside the artifacts
 * folder that was there before the turn, and that its last words do not name. Every single-page app has an `index.html`
 * a build or an edit touches, and 64 of 75 pages listed over a month of chats were files like it (2026-12-24). `live` is
 * a turn still at work, whose words so far are not its last.
 */
export const isAside = ({ path, kind, left, whole, named }: ChatDeliverable, live: boolean): boolean =>
    kind === `html` && left !== true && whole !== true && (live || named !== true) && artifactPathOf(path) === undefined;

// --- What the live turn is writing this moment ---------------------------------------------------------------------

/** What is read of a file still streaming into a call's arguments (turnLiveState.ts FileDraftView). */
export type WritingDraft = Pick<FileDraftView, "path" | "op">;

// Every file an edit under way names, a delegation's included.
const underWay = (tools: readonly TranscriptTool[], into: Set<string>): Set<string> => {
    for (const tool of tools) {
        if (tool.category === `edit` && (tool.status === `in_progress` || tool.status === `pending`)) {
            (tool.locations ?? []).forEach((location) => into.add(tidy(location.path)));
            (tool.content ?? []).forEach((entry) => entry.type === `diff` && into.add(tidy(entry.path)));
        }
        underWay(tool.children ?? [], into);
    }
    return into;
};

/** The files being written right now: those streaming in, and those an edit call under way names. `previous` comes back when it still holds the same ones. */
export const pathsBeingWritten = (turn: ChatTurn, drafts: Iterable<WritingDraft>, previous: ReadonlySet<string> | undefined): ReadonlySet<string> => {
    const now = new Set([...drafts].map((draft) => tidy(draft.path)));
    turn.messages.forEach((message) => underWay(message.tools ?? [], now));
    return previous !== undefined && previous.size === now.size && [...now].every((path) => previous.has(path)) ? previous : now;
};

/** The live turn's files with the new ones still streaming in, which no settled call names yet. */
export const withFilesStreaming = (
    deliverables: readonly ChatDeliverable[],
    drafts: Iterable<WritingDraft>,
    turnId: number,
    previous: readonly ChatDeliverable[] | undefined,
): readonly ChatDeliverable[] => {
    const has = new Set(deliverables.map(({ path }) => path));
    const coming: ChatDeliverable[] = [];
    for (const draft of drafts) {
        const path = tidy(draft.path);
        const listed = draft.op === `write` && !isOutside(path) ? listedAs(path) : undefined;
        if (listed !== undefined && !has.has(path)) {
            has.add(path);
            coming.push({ path, ...listed, whole: true, turnId });
        }
    }
    return coming.length === 0 ? deliverables : sameDeliverables(previous, [...deliverables, ...coming]);
};

// Kept by the turn object, like the documents below: a settled turn's row gets the same array every paint.
const markdownByTurn = new WeakMap<ChatTurn, readonly string[]>();

/** The turn's markdown files in the order it last wrote them; one it deleted afterwards is gone from the list. */
export const markdownWritesOf = (turn: ChatTurn): readonly string[] => {
    const held = markdownByTurn.get(turn);
    if (held !== undefined) {
        return held;
    }
    const last = new Set<string>();
    for (const write of turn.messages.flatMap(rowWrites)) {
        last.delete(write.path);
        if (!write.deleted && isMarkdown(write.path)) {
            last.add(write.path);
        }
    }
    const written = [...last];
    markdownByTurn.set(turn, written);
    return written;
};

// The array a turn had before when its documents are unchanged, so a settled turn's row gets the same prop every paint.
const FACTS = [`path`, `turnId`, `left`, `whole`, `named`] as const;
const sameDeliverables = (before: readonly ChatDeliverable[] | undefined, after: readonly ChatDeliverable[]): readonly ChatDeliverable[] =>
    before !== undefined && before.length === after.length && before.every((entry, index) => FACTS.every((fact) => entry[fact] === after[index]?.[fact])) ? before : after;

// A turn's documents as last read, by the turn object, which turnsOf hands back unchanged for a turn a frame did not
// touch: a streamed frame reads the one turn it changed (shots.ts keeps the same cache).
const byTurn = new WeakMap<ChatTurn, readonly ChatDeliverable[]>();

// Every turn's documents by turn id, reusing `previous`'s arrays wherever a turn's list did not change.
export const deliverablesByTurn = (
    turns: readonly ChatTurn[],
    previous: ReadonlyMap<number, readonly ChatDeliverable[]> | undefined,
): ReadonlyMap<number, readonly ChatDeliverable[]> =>
    new Map(
        turns.map((turn) => {
            const deliverables = byTurn.get(turn) ?? sameDeliverables(previous?.get(turn.id), deliverablesOfTurn(turn));
            byTurn.set(turn, deliverables);
            return [turn.id, deliverables];
        }),
    );

// Handed over for use rather than reading: what a long list gives up first.
const MATERIAL: ReadonlySet<ChatDeliverable["kind"]> = new Set([`table`, `audio`, `archive`, `program`]);

// The `limit` of a turn's files most worth seeing, in the turn's order: what is read before what is only taken, the last
// written before the rest.
export const headliners = (deliverables: readonly ChatDeliverable[], limit: number): readonly ChatDeliverable[] => {
    if (deliverables.length <= limit) {
        return deliverables;
    }
    const best = new Set(deliverables.toReversed().toSorted((a, b) => Number(MATERIAL.has(a.kind)) - Number(MATERIAL.has(b.kind))).slice(0, limit));
    return deliverables.filter((deliverable) => best.has(deliverable));
};
