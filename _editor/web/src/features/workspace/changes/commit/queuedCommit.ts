import { sandboxRef } from "@intentic/extension-api";
import type { LandedMessageDraft } from "@intentic/sandbox-contract/schemas/agents";
import { t } from "@intentic/ui/i18n";
import { computed, watch } from "vue";
import { draftRunning } from "../../../../models/changes/landedDraft";
import { boxIsYours, commitMessage, fillCommitMessage } from "./commitMessage";

// A COMMIT PRESSED BEFORE ITS MESSAGE EXISTS. Under a lit chip the box waits for that session's message, which a model
// may take a minute to write, and Commit used to sit greyed out through all of it: the reader had already decided to
// commit and could only watch the clock. Now the press is taken as "commit whatever it writes": it queues, the box keeps
// reporting the draft, and the commit goes the moment the message lands in the box. The press reads "Queued" and, under
// the pointer, "Cancel", so taking it back is the same press. Ctrl+Enter queues as the press does but never takes a
// queue back (ReviewPanel's `@submit`): a chord pressed twice means "commit", not "don't".
//
// The queue holds while what it was pressed for holds. Another chip (or none) is another commit; text typed into the box
// makes the message the reader's own, which they commit themselves; a draft that ends with nothing has nothing to commit
// with, and says so. Kept at module scope, as the message and the chip's ask are (commitMessage.ts), so a trip to the
// Files tab does not take it back; a reload does, since it lives in this page alone.

export interface QueuedCommit {
    /** The session whose message the commit waits for: the chip lit at the press. */
    readonly origin: string;
}

const queuedCommit = sandboxRef<QueuedCommit | undefined>(() => undefined);

export interface QueueFacts {
    readonly queued: QueuedCommit | undefined;
    /** The lit chip's session; undefined for none, or the reader's own chip, which no model writes for. */
    readonly lit: string | undefined;
    /** The lit chip's draft report off the roster. */
    readonly draft: LandedMessageDraft | undefined;
    /** The box's text. */
    readonly message: string;
    /** The box holds text the reader typed, not the chip's fill. */
    readonly boxIsYours: boolean;
}

export type QueueStep =
    /** Still waiting on the message. */
    | { readonly kind: `wait` }
    /** The message is in the box: commit with it. */
    | { readonly kind: `fire` }
    /** What the press was for is gone: `moved` to another chip or none, `typed` over, or `unwritten`, the draft ended empty. */
    | { readonly kind: `drop`; readonly why: `moved` | `typed` | `unwritten` };

/** What a standing queue does now; undefined when nothing is queued. */
export const queueStep = (facts: QueueFacts): QueueStep | undefined => {
    if (facts.queued === undefined) {
        return undefined;
    }
    if (facts.lit !== facts.queued.origin) {
        return { kind: `drop`, why: `moved` };
    }
    if (facts.boxIsYours) {
        return { kind: `drop`, why: `typed` };
    }
    if (facts.message.trim() !== ``) {
        return { kind: `fire` };
    }
    // `written` with a blank box is the message on its way: the outcome and the sentence can arrive on separate reads.
    return facts.draft === undefined || facts.draft.outcome === `failed` ? { kind: `drop`, why: `unwritten` } : { kind: `wait` };
};

export interface QueueInputs {
    /** The lit chip's session, when a model writes for it: the reader's own chip has nothing coming. */
    readonly lit: () => string | undefined;
    readonly draft: () => LandedMessageDraft | undefined;
    /** The lit chip's message, once written. */
    readonly written: () => string | undefined;
    /** Nothing but the message stands in Commit's way. */
    readonly onlyMessageMissing: () => boolean;
    /** Commit would go now, the review read. */
    readonly ready: () => boolean;
    /** Why a commit whose message has arrived will never go (a conflict, nothing staged); undefined while what stops it
     * (another git action, a chip's staging awaiting its read) ends on its own. */
    readonly stuck: () => string | undefined;
    readonly commit: () => void;
    /** Says why a queue was dropped, on the bar's line. */
    readonly refuse: (reason: string | undefined) => void;
}

/** The panel's side of a queued commit: whether the press may queue, and the watch that fires or drops it. */
export const useQueuedCommit = (inputs: QueueInputs) => {
    const queued = computed(() => queuedCommit.value !== undefined);
    const canQueue = computed(() => inputs.lit() !== undefined && draftRunning(inputs.draft()) && inputs.onlyMessageMissing());
    // A message written while the panel was away (the Files tab) reaches the box only on a change, which happened unseen:
    // fill it now, so the queue it was pressed for finds it.
    const written = inputs.written();
    if (queued.value && written !== undefined) {
        fillCommitMessage(written);
    }
    const step = computed(() =>
        queueStep({ queued: queuedCommit.value, lit: inputs.lit(), draft: inputs.draft(), message: commitMessage.value, boxIsYours: boxIsYours.value }),
    );
    const drop = (reason?: string): void => {
        queuedCommit.value = undefined;
        if (reason !== undefined) {
            inputs.refuse(reason);
        }
    };
    watch(
        [step, inputs.ready, inputs.stuck],
        ([now, ready, stuck]) => {
            if (now === undefined || now.kind === `wait`) {
                return;
            }
            if (now.kind === `drop`) {
                // Moved or typed over says itself: the press is plain Commit again. A draft that ended empty does not.
                drop(now.why === `unwritten` ? t(`workspace.reviewPanel.noMessageWritten`) : undefined);
            } else if (ready) {
                drop();
                inputs.commit();
            } else if (stuck !== undefined) {
                drop(stuck);
            }
        },
        { immediate: true },
    );
    /** A press of Commit: takes a queue back, or queues one. False when it is the press's own to make. */
    const press = (): boolean => {
        const lit = inputs.lit();
        if (queued.value) {
            drop();
            return true;
        }
        if (canQueue.value && lit !== undefined) {
            queuedCommit.value = { origin: lit };
            return true;
        }
        return false;
    };
    return { queued, canQueue, press };
};
