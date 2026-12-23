import { type DeliverableKind, deliverableKindOf } from "@intentic/sandbox-contract/text/documents";
import type { TranscriptTool } from "@intentic/sandbox-contract/events/transcript";
import type { ChatMessage, ChatTurn } from "../../../../models/conversations/transcript/transcript";

// The documents a turn made or changed that a person opens rather than reads as code (a Word file, a deck, a sheet, a
// PDF, a web page), for the row under its answer. Read off the calls' own records, so a live chat and a reopened one
// list the same: an edit's locations and diff, and a command's locations, where the daemon names what the command
// wrote (_sandbox/sandbox/src/agent/tools/produced-documents.ts). Pure over the rows, like the turn's pictures (shots.ts).

export interface ChatDeliverable {
    readonly path: string;
    readonly kind: DeliverableKind;
    // The turn it belongs to (ChatTurn.id).
    readonly turnId: number;
}

// One call's effect on a file: written (made or changed), or deleted.
interface RowWrite {
    readonly path: string;
    readonly deleted: boolean;
}

// Paths an adapter spelled with a leading `./` are the same file as without (liveWrites.ts has the same fold).
const tidy = (path: string): string => (path.startsWith(`./`) ? path.slice(2) : path);

// What a settled call wrote. An edit that failed wrote nothing; a command's locations are only what the daemon found it
// wrote, so any settled one counts; a read, a search or a fetch touched files without making them.
const writesOf = (tool: TranscriptTool): readonly RowWrite[] => {
    if (tool.status !== `completed` && !(tool.category === `execute` && tool.status === `failed`)) {
        return [];
    }
    const located = (tool.locations ?? []).map((location) => location.path);
    switch (tool.category) {
        case `edit`: {
            const diffed = (tool.content ?? []).flatMap((entry) => (entry.type === `diff` ? [entry.path] : []));
            return [...located, ...diffed].map((path) => ({ path: tidy(path), deleted: false }));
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

// What a row's list is read for: documents, and markdown files, some of which are notes (ChatTurnNotes).
const isListed = (path: string): boolean => deliverableKindOf(path) !== undefined || /\.md$/iu.test(path);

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

// A turn's documents in the order it last wrote them; one it deleted afterwards is gone from the list, since there is
// nothing left to open.
export const deliverablesOfTurn = (turn: ChatTurn): readonly ChatDeliverable[] => {
    const last = new Map<string, DeliverableKind>();
    for (const message of turn.messages) {
        for (const write of rowWrites(message)) {
            last.delete(write.path);
            const kind = deliverableKindOf(write.path);
            if (!write.deleted && kind !== undefined) {
                last.set(write.path, kind);
            }
        }
    }
    return [...last].map(([path, kind]) => ({ path, kind, turnId: turn.id }));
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
        if (!write.deleted && deliverableKindOf(write.path) === undefined) {
            last.add(write.path);
        }
    }
    const written = [...last];
    markdownByTurn.set(turn, written);
    return written;
};

// The array a turn had before when its documents are unchanged, so a settled turn's row gets the same prop every paint.
const sameDeliverables = (before: readonly ChatDeliverable[] | undefined, after: readonly ChatDeliverable[]): readonly ChatDeliverable[] =>
    before !== undefined && before.length === after.length && before.every((entry, index) => entry.path === after[index]?.path) ? before : after;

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

// A document's name as the row shows it: the file's own name, extension and all, since the extension says what opens it.
export const deliverableName = (path: string): string => path.slice(path.lastIndexOf(`/`) + 1);
