import { staleRefusal } from "@intentic/sandbox-contract/schemas/revisions";
import type { z } from "zod";
import { clashedFields, rebasedDraft } from "./rebase";

// A WHOLE-RECORD WRITE THAT NAMES THE COPY IT WAS MADE FROM. An editor moves its draft onto the stored record whenever
// it hears the store move (rebase.ts), but it hears late: a change landing between the list it last read and the write
// it sends was still taken back. So each write names the revision of the record its draft stands on, and the daemon
// refuses one made from a copy that is no longer stored, answering with the copy that is (schemas/revisions.ts). The
// draft is moved onto that copy as a refetch would have moved it, and sent once more, naming it. A second refusal, or
// one whose record is gone, is the write's failure like any other: the reader's next change is its retry.
//
// A sandbox that keeps no revisions lists none and answers none; a write from there names none and is taken as before.

/** The stored record a draft stands on, as a draft, and the revision it is stored at: what the next write is made from. */
export interface Standing<Draft> {
    readonly base: Draft;
    readonly revision: string | undefined;
}

/**
 * An open editor's standing, held where the writes it queues read it when they go: moved by the editor as the store
 * moves, and taken anew with each opening, so a write still on its way when another opens lands on its own.
 */
export interface Held<Draft> {
    standing: Standing<Draft>;
}

/** What a stale write's refusal carries: the record as it is stored now, revision included; absent once it is gone. */
export interface StaleWrite<Current extends { readonly revision: string }> {
    readonly current?: Current | undefined;
}

export interface RevisionWrite<Draft, Current extends { readonly revision: string }> {
    /** Writes `draft` whole, naming `revision`; answers where that leaves it: what is stored now, as a draft, and its revision. */
    readonly send: (draft: Draft, revision: string | undefined) => Promise<Standing<Draft>>;
    /** The contract's refusal of a stale write for this record (a `…ConflictSchema`). */
    readonly conflict: z.ZodType<StaleWrite<Current>>;
    /** The stored record a refusal hands back, as this editor's draft of it. */
    readonly draftOf: (current: Current) => Draft;
}

/** Where a write left the record, and, when it had to be moved onto a newer copy first, what that copy changed. */
export interface Landed<Draft> {
    readonly standing: Standing<Draft>;
    /** The draft the write that landed sent: the one handed in, or it moved onto the newer copy. */
    readonly written: Draft;
    /**
     * The newer copy as a draft (`stored`) and the base it replaced (`from`), for an editor whose draft has moved on
     * since this write left to move it the same way: `rebasedDraft(stored, from, draft)`.
     */
    readonly moved?: { readonly stored: Draft; readonly from: Draft };
    /** Fields the reader's change replaced a change made elsewhere to (rebase.ts `clashedFields`). */
    readonly clashed: readonly string[];
}

/** Writes `draft`, made from `from`, naming its revision; refused as stale, moves it onto the copy now stored and writes once more. */
export const writeOnRevision = async <Draft extends object, Current extends { readonly revision: string }>(
    draft: Draft,
    from: Standing<Draft>,
    write: RevisionWrite<Draft, Current>,
): Promise<Landed<Draft>> => {
    try {
        return { standing: await write.send(draft, from.revision), written: draft, clashed: [] };
    } catch (error) {
        const current = staleRefusal(write.conflict).safeParse(error).data?.data.current;
        if (current === undefined) {
            throw error;
        }
        const stored = write.draftOf(current);
        const written = rebasedDraft(stored, from.base, draft);
        const standing = await write.send(written, current.revision);
        return { standing, written, moved: { stored, from: from.base }, clashed: clashedFields(stored, from.base, draft) };
    }
};
