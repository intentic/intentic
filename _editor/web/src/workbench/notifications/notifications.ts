import type { ButtonTier, ButtonTone, IconName, TooltipValue } from "@intentic/ui";
import type { Component } from "vue";
import { computed, ref, shallowReactive } from "vue";
import { t } from "@intentic/ui/i18n";

// Every floating message the app raises, in one store, for one lane (shell/NotificationHost.vue). Five kinds,
// and the kind is the whole of the difference:
//
// 1. `receipt`: happened and is over. Retires itself, at most one action back.
// 2. `condition`: true right now. Stays exactly as long as it is true.
// 3. `question`: the user owes an answer. Only answering or dismissing retires it.
// 4. `alert`: worth a hand only for the next few minutes, and gone by itself once its clock runs out (shell/alerts/).
//    Its body draws the whole card; the lane gives it the frame and the corner.
// 5. `call`: somebody rings, or the call this window is in, put away (features/calls/). Its body draws the whole card too.

export type NotificationKind = "receipt" | "condition" | "question" | "alert" | "call";

// Picks the glyph and card colour only; the box is otherwise identical for every tone. `done`/`problem` are the
// receipt's pair (worked / didn't).
export type NotificationTone = "done" | "problem" | "info" | "warning" | "danger";

export interface NotificationAction {
    readonly label: string;
    /** Work it starts and answers with a promise holds its button (spinner, no second press) until it settles. */
    readonly run: () => void | Promise<void>;
    /** The button's tier (Button's own vocabulary); a toast's actions default to `boring`, beside the card's own words. */
    readonly tier?: ButtonTier;
    readonly tone?: ButtonTone;
    /** A tooltip, where the label alone cannot say what the press costs or which shortcut also does it. */
    readonly hint?: TooltipValue;
}

export interface NotificationInput {
    readonly kind: NotificationKind;
    readonly tone?: NotificationTone;
    /** The app's own words, in the past tense for a receipt. Never a caught error message — that is `detail`. */
    readonly title: string;
    /** The second line: the cause, the cost of the button, what happens if it is ignored. */
    readonly detail?: string;
    /** Overrides the tone's glyph, for the rare case where the icon carries something the tone does not. */
    readonly icon?: IconName;
    readonly spin?: boolean;
    /** The long explanation behind the card's info icon; for the paragraph nobody needs but somebody will want. */
    readonly hint?: string;
    /** Escape hatch: a component rendered under the text, for content that isn't two strings. */
    readonly body?: Component;
    /** A card that needs room for its body; widens the lane, still anchored to its corner. */
    readonly wide?: boolean;
    /** At most two; three buttons on a floating card is an unblocked dialog. */
    readonly actions?: readonly NotificationAction[];
    /** Presence puts a close button on the card; the owner records the dismissal, not the host. */
    readonly dismiss?: () => void;
    /** How long a receipt stands, in ms, where its action has a deadline of its own (an Undo window); else the host's. */
    readonly lasts?: number;
    /**
     * Names the one thing several cards are moments of (a restart held, under way, then done): the next moment takes the
     * card the last one stood on, so a press is answered by the card it was made on changing, not by one card leaving
     * and another arriving somewhere else in the lane.
     */
    readonly story?: string;
}

export interface Notification extends NotificationInput {
    readonly id: string;
    readonly tone: NotificationTone;
}

// id to getter, called on every read; shallowReactive tracks membership, not the (plain) getters themselves.
// the app's one notification lane
const sources = shallowReactive(new Map<string, () => NotificationInput | undefined>());

// A counter, not a timestamp: two receipts in the same millisecond still need distinct ids.
// the app's one notification lane
const receipt = ref<Notification | undefined>(undefined);
let raised = 0;

// Receipts waiting their turn behind the one showing (`queue`): an outcome nobody watched end, which must reach the
// reader even when another ends in the same moment. `queued` is the one showing, when it came from here.
type ReceiptInput = Omit<NotificationInput, "kind">;
const waiting: ReceiptInput[] = [];
let queued: ReceiptInput | undefined;

const raise = (input: ReceiptInput, fromQueue: boolean): void => {
    raised += 1;
    receipt.value = { ...input, id: `${RECEIPT_ID}:${raised}`, kind: `receipt`, tone: input.tone ?? `done` };
    queued = fromQueue ? input : undefined;
};

/** Test seam: the receipts waiting their turn are module state, and one left by a test would show in the next. */
export const forgetQueuedReceipts = (): void => {
    waiting.length = 0;
    queued = undefined;
};

const RECEIPT_ID = `receipt`;

// Lane order: the receipt (frequent) rides on top, a question (fixed) stands under it, and an alert takes the corner, so
// the one card with a clock never moves for another arriving or leaving. A call goes under even that: it is pressed
// without looking, and somebody is waiting at the other end.
const TIER: Record<NotificationKind, number> = { receipt: 0, condition: 1, question: 2, alert: 3, call: 4 };

const held = computed<readonly Notification[]>(() =>
    [...sources]
        .map(([id, read]) => {
            const input = read();
            return input === undefined ? undefined : { ...input, id, tone: input.tone ?? `info` };
        })
        .filter((entry): entry is Notification => entry !== undefined),
);

/** Everything on screen, in lane order; registration order breaks ties within a tier. */
const notifications = computed<readonly Notification[]>(() =>
    [...(receipt.value === undefined ? [] : [receipt.value]), ...held.value].sort((a, b) => TIER[a.kind] - TIER[b.kind]),
);

/** Declares a condition or question as a pure function of state; returns a stopper. */
export const hold = (id: string, source: () => NotificationInput | undefined): (() => void) => {
    sources.set(id, source);
    return (): void => {
        sources.delete(id);
    };
};

export const useNotifications = () => {
    // The whole receipt channel, for an outcome that wants more than one line: a second sentence, or somewhere to go.
    // Raising one replaces whatever is showing; the host watches this ref, so a new receipt restarts the dwell.
    // Anything the user owes an answer to is a `question` instead — this retires itself.
    // A queued receipt it replaces waits again, first in line.
    const report = (input: ReceiptInput): void => {
        if (queued !== undefined) {
            waiting.unshift(queued);
        }
        raise(input, false);
    };

    // A receipt that waits for the one showing to go rather than replacing it: for an outcome the reader was not there
    // to see (the operations ledger's), so two ending together are both read.
    const queue = (input: ReceiptInput): void => {
        if (receipt.value === undefined) {
            raise(input, true);
        } else {
            waiting.push(input);
        }
    };

    // Confirms success without asking for anything back.
    const say = (message: string, undo?: () => void | Promise<void>, undoHint?: string): void => {
        report({
            tone: `done`,
            title: message,
            ...(undo === undefined
                ? {}
                : { actions: [{ label: t(`ui.action.undo`), run: undo, hint: undoHint === undefined ? undefined : { title: t(`ui.action.undo`), keys: undoHint } }] }),
        });
    };

    // A calm failure: nothing broke, nothing to fix but wait, so it shares the receipt's self-retiring channel with a
    // different tone. A failure the user must act on is a `question` instead.
    const warn = (message: string): void => {
        report({ tone: `problem`, title: message });
    };

    // The next queued receipt, if one waits, takes its place.
    const dismissReceipt = (): void => {
        receipt.value = undefined;
        queued = undefined;
        const next = waiting.shift();
        if (next !== undefined) {
            raise(next, true);
        }
    };

    return { notifications, receipt, say, warn, report, queue, dismissReceipt, hold };
};
