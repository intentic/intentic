import { nextTick, type Ref } from "vue";
import { track } from "../../../../app/analytics";
import { bookingOf, reopenBooking, type SendLater, type TurnBooking } from "../../../../models/conversations/drafts/sendLater";
import type { ConversationView } from "../../../../models/conversations/panel/useChat-view";
import { planFeedback } from "../../../../models/conversations/session/cardReplies";
import type { ChatMessage } from "../../../../models/conversations/transcript/transcript";
import type { SendHost } from "./composerSend";

// How a press that sends spends the words in the box (composerSend.ts submit decides that it does): as a message, as an
// armed edit, or as notes on a pending plan; now or booked for later. WHEN is decided once here for both a message and an
// edit: the time the reader picked, the spent account's reopen while the press waits for it, or now, in which case the
// account is named and tried whatever it reads (composerIntent.ts: a reading never decides whether a press goes).

export interface SpendReadings {
    // A plan on screen, which typed words revise rather than reaching the queue.
    readonly planMessage: Readonly<Ref<ChatMessage | undefined>>;
    // The time the reader picked, where this press books it (composerSend's `booked`).
    readonly booked: Readonly<Ref<SendLater | undefined>>;
    // Whether the press waits for the spent account's reopen (composerIntent.ts waitsForReopen).
    readonly waits: Readonly<Ref<boolean>>;
    readonly spentUntil: Readonly<Ref<number | undefined>>;
    // The press would go past a blocked reading (composerIntent.ts sendAnyway).
    readonly anyway: Readonly<Ref<boolean>>;
}

// Sending now past a reading in the way (a blocked account, or one spent until a reopen still ahead) names the account, so
// the daemon tries it at once rather than holding the turn or moving it elsewhere (offBlockedAccount, offSpentAccount); a
// pick already standing names it as it is.
const nameServingAccount = (view: ConversationView): void => {
    const { selection } = view.conversation.value;
    const account = selection.servingAccount.value?.id;
    if (account !== undefined && selection.state.value.pickedAccount !== account) {
        selection.apply({ kind: `selectAccount`, account });
    }
};

// When the press's words go: at the time the reader picked (spent by the press, as a workflow badge is by its send), at the
// spent account's reopen while the press waits for it, or now (undefined). A press booked for the reopen sets the limit
// answer to resend as well, for a reopen the provider named too early (that turn is refused, and goes again at the next
// one); a failed write leaves the card's own control saying `wait`. `now` asks for now outright.
const bookingFor = (host: Pick<SendHost, "view" | "armLimitResend">, on: SpendReadings, now: boolean): TurnBooking | undefined => {
    const picked = on.booked.value;
    if (picked !== undefined) {
        host.view.conversation.value.sendLater.value = undefined;
        return bookingOf(picked);
    }
    const until = on.waits.value && !now ? on.spentUntil.value : undefined;
    if (until === undefined) {
        return undefined;
    }
    // allow(silent-catch): the write is optimistic and rolls back on failure, so the card's control saying `wait` is the report.
    void host.armLimitResend().catch(() => undefined);
    return reopenBooking(until);
};

export const useComposerSpend = (
    host: Pick<SendHost, "view" | "staging" | "editorContext" | "route" | "history" | "pin" | "refocus" | "armLimitResend">,
    on: SpendReadings,
) => {
    const { view, history, editorContext } = host;
    const { draft, attachments } = view;

    // Snaps the box back to one line with the caret in it: what every path that spends the draft ends with.
    const settle = (): void => {
        draft.value = ``;
        void nextTick(host.refocus);
    };

    // The send is the confirmation (TranscriptView.submitEdit): everything the edit destroys goes here, nowhere earlier. A
    // `booking` rewinds now all the same and books the replacement for later, where it waits as any scheduled send does.
    const sendEdit = (booking?: TurnBooking): void => {
        const replacement = draft.value.trim();
        void view.submitEdit(replacement, host.staging.snapshot(), editorContext.forSend(), booking);
        attachments.value = [];
        editorContext.include.value = false;
        history.value?.record(replacement);
        host.pin();
        settle();
    };

    // One path whether or not a turn runs (TurnClient.enqueue); typed during a pending plan, the words reject it as
    // revision feedback instead. The chips go with the message, which owns their thumbnails from here. A `booking` books
    // the words for later instead (a scheduled send): they wait in the queue, and no turn opens.
    const sendDraft = (booking?: TurnBooking): void => {
        const text = draft.value.trim();
        const plan = on.planMessage.value?.plan;
        if (plan !== undefined) {
            void view.conversation.value.requests.reply(plan.requestId, {
                kind: `plan`,
                approve: false,
                feedback: planFeedback(text, host.staging.snapshot()),
            });
            attachments.value = [];
        } else {
            const snapshot = host.staging.snapshot();
            const context = editorContext.forSend();
            // A routed chat's opening message waits for its one reading, so the card and model are on for the turn that
            // decides the tree; every other send goes now.
            const readings = booking === undefined ? host.route.beforeSend(text, editorContext.include.value) : undefined;
            if (booking !== undefined) {
                // The funnel's milestone all the same: a booked message is a sent one, as the reader meant it.
                track(`message_sent`, { agent: view.conversation.value.selection.provider.value, scheduled: true });
                void view.conversation.value.turn.schedule(text, booking, snapshot, context);
            } else if (readings === undefined) {
                void view.send(text, snapshot, context);
            } else {
                view.conversation.value.turn.back.readFirst(readings, { text, attachments: snapshot }, () => void view.send(text, snapshot, context));
            }
            attachments.value = [];
            editorContext.include.value = false;
        }
        // A bare queue-flush press sent no words of its own, so it earns no recall slot.
        if (text.length > 0) {
            history.value?.record(text);
        }
        // Writing the newest thing says the bottom is where the reader wants to be.
        host.pin();
        settle();
    };

    return {
        settle,
        sendDraft,
        /**
         * Spends the words as a message, or as the armed edit (`edit`): booked for when bookingFor says, or now, past
         * whatever the account reads, the account named so the daemon tries it. A booked send is not tried: nothing reaches
         * the provider before its moment, so there is no refusal to show.
         */
        spend: (now: boolean, edit = false): void => {
            const booking = bookingFor(host, on, now);
            if (booking === undefined && (on.anyway.value || on.spentUntil.value !== undefined)) {
                nameServingAccount(view);
            }
            (edit ? sendEdit : sendDraft)(booking);
        },
    };
};
