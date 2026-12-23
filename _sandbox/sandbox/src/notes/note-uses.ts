import { join } from "node:path";
import { z } from "zod";
import { utcDayOf } from "@intentic/sandbox-contract/time/zone";
import { DAY_MS } from "../system/chore-clock.js";
import { publishRuntimeChange } from "../seams/runtime-feed.js";
import { defineDocument } from "../store/evolution/documents.js";
import { openDocument } from "../store/open-document.js";
import { inFolder, type NoteFolder, noteFolders, type NoteFoldersDeps } from "./note-folders.js";
import type { NoteTouch } from "./note-touches.js";

/* WHICH CONVERSATIONS OPENED WHICH NOTE (historyRoot/note-uses.json), and on which days any agent worked: what the notes
   list shows as a note's use and what decides that one nobody opens leaves (note-life.ts).

   Counted per conversation, not per read: an agent that opens a note three times in one conversation needed it once. A
   conversation that wrote a note is not counted for opening it afterwards, or every note would start out used. */

const NoteUseSchema = z.object({
    // Epoch ms this file first knew of the note: an unopened note's days run from here, so one restored from the trash, or
    // there before counting began, gets its full time.
    seen: z.number(),
    // Each conversation that opened it, with the epoch ms it last did.
    opens: z.record(z.string(), z.number()),
    writers: z.array(z.string()),
    // Epoch ms a conversation last wrote it.
    wrote: z.number().optional(),
});
export type NoteUse = z.infer<typeof NoteUseSchema>;

const NoteLedgerSchema = z.object({
    // The UTC days an agent turn ran on, oldest first.
    days: z.array(z.string()),
    // By workspace path.
    notes: z.record(z.string(), NoteUseSchema),
});
export type NoteLedger = z.infer<typeof NoteLedgerSchema>;

export const noteUsesDocument = defineDocument({
    root: "history",
    path: "note-uses.json",
    // Says what this machine's turns did; a restored sandbox counts from its own first day, so nothing is owed on arrival.
    portability: "derived",
    schema: NoteLedgerSchema,
});

// Twice the longest a note stays, so a note's days are always wholly inside what is kept.
const DAYS_KEPT = 120;
// Conversations named per note; the count a list shows saturates here, far past the point where it says "a lot".
const OPENS_KEPT = 200;
const WRITERS_KEPT = 20;
// A note a conversation wrote is not in the main tree until it lands; its entry waits this long for the file.
const ABSENT_KEPT_MS = 30 * DAY_MS;

const ledgerFile = (historyRoot: string) =>
    openDocument(noteUsesDocument, join(historyRoot, noteUsesDocument.path), { fallback: (): NoteLedger => ({ days: [], notes: {} }) });

export const readNoteLedger = async (historyRoot: string): Promise<NoteLedger> => (historyRoot === "" ? { days: [], notes: {} } : ledgerFile(historyRoot).read());

/** When a note's unopened days began: the last time anybody opened, wrote or edited it, or it was first seen. */
export const lastWanted = (use: NoteUse | undefined, modifiedAt: number, now: number): number =>
    use === undefined ? now : Math.max(use.seen, use.wrote ?? 0, modifiedAt, ...Object.values(use.opens));

const newest = (opens: Record<string, number>): Record<string, number> =>
    Object.fromEntries(
        Object.entries(opens)
            .toSorted(([, a], [, b]) => b - a)
            .slice(0, OPENS_KEPT),
    );

export interface TurnNotes {
    readonly conversationId: string;
    readonly opened: readonly string[];
    readonly written: readonly string[];
}

/** The ledger with one turn's day and touches in it. */
export const withTurn = (ledger: NoteLedger, turn: TurnNotes, at: number): NoteLedger => {
    const day = utcDayOf(at);
    const notes = { ...ledger.notes };
    const use = (path: string): NoteUse => notes[path] ?? { seen: at, opens: {}, writers: [] };
    // Opens first: a turn that opened a note and then wrote it had looked it up (note-touches.ts drops the other order).
    for (const path of turn.opened) {
        const before = use(path);
        notes[path] = before.writers.includes(turn.conversationId) ? before : { ...before, opens: newest({ ...before.opens, [turn.conversationId]: at }) };
    }
    for (const path of turn.written) {
        const before = use(path);
        notes[path] = { ...before, wrote: at, writers: [...before.writers.filter((id) => id !== turn.conversationId), turn.conversationId].slice(-WRITERS_KEPT) };
    }
    return { days: ledger.days.includes(day) ? ledger.days : [...ledger.days, day].toSorted().slice(-DAYS_KEPT), notes };
};

/** The ledger brought in step with the notes there are: a new one gets its first day, a gone one is forgotten. */
export const withPresent = (ledger: NoteLedger, present: ReadonlySet<string>, at: number): NoteLedger => {
    const kept = Object.entries(ledger.notes).filter(
        ([path, use]) => present.has(path) || at - Math.max(use.seen, use.wrote ?? 0, ...Object.values(use.opens)) < ABSENT_KEPT_MS,
    );
    const notes = Object.fromEntries(kept);
    for (const path of present) {
        notes[path] ??= { seen: at, opens: {}, writers: [] };
    }
    return { days: ledger.days, notes };
};

/** Which of a turn's files are notes, by the folders declared now. */
export const notesTouched = (folders: readonly NoteFolder[], touches: readonly NoteTouch[]): Pick<TurnNotes, "opened" | "written"> => {
    const opened = new Set<string>();
    const written = new Set<string>();
    for (const { path, how, printedBy } of touches) {
        const home = folders.find(({ folder }) => inFolder(folder, path));
        if (home === undefined) {
            continue;
        }
        if (how === "written") {
            written.add(path);
        } else if (printedBy === undefined || (home.reader !== undefined && printedBy.includes(home.reader))) {
            opened.add(path);
        }
    }
    return { opened: [...opened], written: [...written] };
};

export type NoteUsesDeps = NoteFoldersDeps & { readonly config: { readonly historyRoot: string } };

/** Adds one settled turn. Callers fire and forget: a lost count is cheaper than a turn held on a write. */
export const recordTurnNotes = async (
    deps: NoteUsesDeps,
    turn: { readonly conversationId: string; readonly touches: readonly NoteTouch[] },
    at: number = Date.now(),
): Promise<void> => {
    const { historyRoot } = deps.config;
    const folders = historyRoot === "" ? [] : await noteFolders(deps);
    if (folders.length === 0) {
        return;
    }
    const touched = notesTouched(folders, turn.touches);
    const moved = touched.opened.length > 0 || touched.written.length > 0;
    // Most turns touch no note on a day already counted, and write nothing.
    if (!moved && (await readNoteLedger(historyRoot)).days.includes(utcDayOf(at))) {
        return;
    }
    await ledgerFile(historyRoot).update((ledger) => withTurn(ledger, { conversationId: turn.conversationId, ...touched }, at));
    if (moved) {
        publishRuntimeChange("notes");
    }
};

export const syncNoteLedger = async (historyRoot: string, present: ReadonlySet<string>, at: number): Promise<void> => {
    await ledgerFile(historyRoot).update((ledger) => withPresent(ledger, present, at));
};
