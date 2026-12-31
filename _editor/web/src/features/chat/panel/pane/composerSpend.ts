import { nextTick, type Ref } from "vue";
import type { EditorContext } from "@intentic/sandbox-contract/schemas/agent";
import { track } from "../../../../app/analytics";
import { spentUntilOf } from "../../../../models/conversations/accounts/runServing";
import { bookingOf, picksReopen, reopenBooking, type SendLater, type TurnBooking } from "../../../../models/conversations/drafts/sendLater";
import { planFeedback } from "../../../../models/conversations/session/cardReplies";
import type { Conversation } from "../../../../models/conversations/session/conversation";
import { onlyStart, startsOf } from "../../../../models/conversations/session/picks/severalStarts";
import type { OpeningRead } from "../../../../models/conversations/session/unsent/takeBack";
import type { ChatMessage } from "../../../../models/conversations/transcript/transcript";
import { sendBlockOf } from "../../../../models/providers/sendAvailability";
import { sendIn } from "../../../../models/conversations/panel/useChat-view";
import { stagedFiles, uploading } from "../../drafts/useChatAttachments";
import type { DockAlong } from "../../dock/dockSeats";
import { startBeside } from "../several/startBeside";
import { replyWithWords } from "./cardAnswers";
import type { SendHost } from "./composerSend";

// How a press that sends spends the words in the box (composerSend.ts submit decides that it does): as a message, as an
// armed edit, or as notes on a pending plan; now or booked for later. WHEN is decided once here for both a message and an
// edit: the time the reader picked, the spent account's reopen while the press waits for it, or now, in which case the
// account is named and tried whatever it reads (composerIntent.ts: a reading never decides whether a press goes).
//
// A press is read once, off the pane, and carried out on the chat it was made in: where the sandbox has to be there for it,
// that is later (heldPress.ts), and the pane may show another chat by then.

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
const nameServingAccount = ({ selection }: Conversation): void => {
    const account = selection.servingAccount.value?.id;
    if (account !== undefined && selection.state.value.pickedAccount !== account) {
        selection.apply({ kind: `selectAccount`, account });
    }
};

// A press as it was made: when its words go, whether they go past a reading in the way, and the file that was in view.
interface PressMade {
    // The time the reader picked, else the spent account's reopen (ms) the press waits for, else now.
    readonly picked: SendLater | undefined;
    readonly until: number | undefined;
    readonly past: boolean;
    // Made by a caller that just made room on the chat's own account, so nothing waits for that account's reopen.
    readonly now: boolean;
    readonly context: EditorContext | undefined;
    readonly inView: boolean;
}

// The same press on a further start of the same message (severalStarts.ts): the time the reader picked is every start's,
// while the reopen a press waits for, or the reading it goes past, is that of the account the start itself runs on.
const pressOn = (start: Conversation, chat: Conversation, made: PressMade): PressMade => {
    const { payer, provider, servingState } = start.selection;
    const now = made.now && provider.value === chat.selection.provider.value && payer.value === chat.selection.payer.value;
    const spent = spentUntilOf(servingState.value, Date.now());
    const until = made.picked === undefined && !now ? spent : undefined;
    const past = made.picked === undefined && until === undefined && (spent !== undefined || sendBlockOf(servingState.value) !== undefined);
    return { ...made, now, until, past };
};

// A reading of the opening words that, dropped, also puts the further starts back on the chat with its words.
const givingBack = ({ done, drop }: OpeningRead, chat: Conversation, beside: readonly Conversation[]): OpeningRead => ({
    done,
    drop: () => {
        drop();
        chat.alsoOn.value = beside;
    },
});

export const useComposerSpend = (
    host: Pick<SendHost, "view" | "away" | "editorContext" | "route" | "history" | "pin" | "refocus" | "armLimitResend" | "dockAnswer">,
    on: SpendReadings,
) => {
    const { view, history, editorContext } = host;

    const shown = (chat: Conversation): boolean => view.conversation.value === chat;

    /**
     * Carries a press out now, or, where it needs the sandbox (`needs`) and the sandbox is away, or a file it takes is
     * still going up, once both are there. `go` hears whether it was held, and then leaves the caret where the reader has it.
     * `goesUp`: whether something else it takes still is.
     */
    const whenThere = (chat: Conversation, needs: boolean, go: (held: boolean) => void, goesUp = (): boolean => false): void => {
        if ((needs && host.away.value) || uploading(chat.attachments.value) || goesUp()) {
            chat.held.hold(() => go(true), goesUp);
            return;
        }
        chat.held.drop();
        go(false);
    };

    const isBare = (chat: Conversation): boolean => chat.draft.value.trim() === `` && chat.attachments.value.length === 0;

    // What the reader answered over the box and did not send yet, which goes ahead of the words (dockSeats.ts DockAlong). A
    // bare press lets go what waits already, and says nothing of theirs.
    const alongWith = (chat: Conversation): DockAlong | undefined => (isBare(chat) || !shown(chat) ? undefined : host.dockAnswer?.along.value);

    // The secrets among the answers that go along are stored first. Where one cannot be, nothing goes: the words stay in the
    // box, as they do where they were changed meanwhile. One given while the others were being stored is stored as well.
    const whenStored = (chat: Conversation, go: () => void): void => {
        const store = alongWith(chat)?.store;
        if (store === undefined) {
            go();
            return;
        }
        const words = chat.draft.value;
        void store().then((stored) => {
            if (stored && chat.draft.value === words) {
                whenStored(chat, go);
            }
        });
    };

    // Brings the newest row into view, only in a pane still showing the chat the press was made in.
    const follow = (chat: Conversation): void => {
        if (shown(chat)) {
            host.pin();
        }
    };

    // Empties the box with the caret in it: what every path that spends the draft ends with.
    const settle = (chat: Conversation, held: boolean): void => {
        chat.draft.value = ``;
        if (!held && shown(chat)) {
            void nextTick(host.refocus);
        }
    };

    // The files go with the message, which owns their thumbnails from here, and the chip for the file in view with them.
    const spendFiles = (chat: Conversation): void => {
        chat.attachments.value = [];
        if (shown(chat)) {
            editorContext.include.value = false;
        }
    };

    // When the press's words go: at the time the reader picked (spent by the press, as a workflow badge is by its send), at
    // the spent account's reopen while the press waits for it, or now (undefined). Words booked for the reopen, by the press
    // or by picking it in the menu, set the limit answer to resend as well, for a reopen the provider named too early (that
    // turn is refused, and goes again at the next one); a failed write leaves the card's own control saying `wait`.
    const bookingFor = (chat: Conversation, made: PressMade): TurnBooking | undefined => {
        const { picked, until } = made;
        if (until !== undefined || picksReopen(picked)) {
            // the write is optimistic and rolls back on failure, so the card's control saying `wait` is the report.
            void host.armLimitResend(chat).catch(() => undefined);
        }
        if (picked !== undefined) {
            chat.sendLater.value = undefined;
            return bookingOf(picked);
        }
        return until === undefined ? undefined : reopenBooking(until);
    };

    // The send is the confirmation (TranscriptView.submitEdit): everything the edit destroys goes here, nowhere earlier. A
    // `booking` rewinds now all the same and books the replacement for later, where it waits as any scheduled send does.
    const sendEdit = (chat: Conversation, made: PressMade, booking: TurnBooking | undefined): void => {
        const replacement = chat.draft.value.trim();
        track(`message_edited`, { agent: chat.selection.provider.value });
        void chat.transcript.submitEdit(replacement, stagedFiles(chat.attachments.value), made.context, booking);
        spendFiles(chat);
        history.value?.record(replacement);
    };

    // One path whether or not a turn runs (TurnClient.say), and for each conversation the message starts. A `booking` books
    // the words for later instead (a scheduled send): they wait in the queue, and no turn opens.
    const sendWords = (chat: Conversation, made: PressMade, booking: TurnBooking | undefined): void => {
        const text = chat.draft.value.trim();
        const along = alongWith(chat)?.carry(text);
        const said = along?.text ?? text;
        const files = stagedFiles([...(along?.files ?? []), ...chat.attachments.value]);
        const deliver = (to: Conversation, at: TurnBooking | undefined): Promise<void> => {
            if (at === undefined) {
                return sendIn(to, said, files, made.context);
            }
            // The funnel's milestone all the same: a booked message is a sent one, as the reader meant it.
            track(`message_sent`, { agent: to.selection.provider.value, scheduled: true });
            return to.turn.schedule(said, at, files, made.context);
        };
        const deliverBeside = (start: Conversation): Promise<void> => {
            const own = pressOn(start, chat, made);
            const at = bookingFor(start, own);
            if (own.past) {
                nameServingAccount(start);
            }
            return deliver(start, at);
        };
        const [, ...beside] = startsOf(chat);
        const say = (): void =>
            beside.length === 0 ? void deliver(chat, booking) : startBeside(chat, beside, said, (to) => (to === chat ? deliver(chat, booking) : deliverBeside(to)));
        // A routed chat's opening message waits for its one reading, so the card and model are on for the turn that
        // decides the tree; every other send goes now.
        const readings = booking === undefined ? host.route.beforeSend(chat, text, made.inView) : undefined;
        // Off the chat from the press: a second one starts none of them again.
        onlyStart(chat);
        if (readings === undefined) {
            say();
        } else {
            chat.turn.back.readFirst(givingBack(readings, chat, beside), { text: said, attachments: files }, say);
        }
        spendFiles(chat);
        // A bare queue-flush press sent no words of its own, so it earns no recall slot.
        if (text.length > 0) {
            history.value?.record(text);
        }
    };

    /** Answers the plan `planId` with the words in the box as its notes: feedback to revise it by, or carried into its execution. */
    const answerPlan = (planId: string, approve: boolean): void => {
        const chat = view.conversation.value;
        whenThere(chat, true, (held) => {
            // Answered elsewhere while the press was held: the notes stay in the box.
            if (held && chat.transcript.pendingPlanMessage.value?.plan?.requestId !== planId) {
                return;
            }
            const feedback = planFeedback(chat.draft.value, stagedFiles(chat.attachments.value));
            void replyWithWords(host, chat, planId, { kind: `plan`, approve, feedback }, () => settle(chat, held));
        });
    };

    /**
     * Spends the words in the box as a message, or as the armed edit (`edit`): booked for when bookingFor says, or now, past
     * whatever the account reads, the account named so the daemon tries it. A booked send is not tried: nothing reaches the
     * provider before its moment, so there is no refusal to show. On a pending plan they are its revision notes instead.
     */
    const spend = (now: boolean, edit = false): void => {
        const chat = view.conversation.value;
        const plan = edit ? undefined : on.planMessage.value?.plan;
        if (plan !== undefined) {
            answerPlan(plan.requestId, false);
            return;
        }
        const picked = on.booked.value;
        const until = picked === undefined && on.waits.value && !now ? on.spentUntil.value : undefined;
        const made: PressMade = {
            picked,
            until,
            now,
            past: picked === undefined && until === undefined && (on.anyway.value || on.spentUntil.value !== undefined),
            context: editorContext.forSend(),
            inView: editorContext.include.value,
        };
        const text = chat.draft.value.trim();
        const along = (): DockAlong | undefined => (edit ? undefined : alongWith(chat));
        // A message leaves for the outbox whether or not the sandbox answers. What acts on something only the sandbox has
        // does not: a rewind, the queue it holds (a bare press lets it go), a secret to store, a reading of the opening words.
        const needs = edit || isBare(chat) || along()?.store !== undefined || (picked === undefined && until === undefined && host.route.reads(chat, text));
        const go = (held: boolean): void => {
            // Decided while the press was held (the row left, the edit put away): the words stay in the box.
            if (edit && chat.transcript.editing.value === undefined) {
                return;
            }
            const booking = bookingFor(chat, made);
            if (made.past) {
                nameServingAccount(chat);
            }
            (edit ? sendEdit : sendWords)(chat, made, booking);
            // Writing the newest thing says the bottom is where the reader wants to be.
            follow(chat);
            settle(chat, held);
        };
        whenThere(chat, needs, (held) => (edit ? go(held) : whenStored(chat, () => go(held))), () => along()?.uploading === true);
    };

    return { whenThere, follow, settle, spend, answerPlan };
};
