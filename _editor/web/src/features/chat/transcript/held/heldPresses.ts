import type { Tip, TooltipValue } from "@intentic/ui";
import { useNow } from "@intentic/ui/async";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { supportsRoute } from "../../../../client/sandbox/useDaemonRoutes";
import { atReopenPhrase, pickUpWhen, type ReopenPhrases } from "../../../../models/conversations/endings/pickUp";
import { track } from "../../../../app/analytics";
import { usePaneView } from "../../../../models/conversations/panel/useChat-view";
import type { ChatAttachment } from "../../../../models/conversations/transcript/transcript";
import type { Conversation } from "../../../../models/conversations/session/conversation";
import { sendBlockLine, sendBlockOf } from "../../../../models/providers/sendAvailability";
import { liveIntentOf, sendAnywayHint } from "../../composer/composerIntent";
import { bookingOf, picksReopen, reopenBooking, type SendLater, type TurnBooking } from "../../../../models/conversations/drafts/sendLater";

/* WHAT A MESSAGE THAT DID NOT GO OUT OFFERS, DECIDED ONCE. Every surface that draws one (the held line under its words,
   the bar over the composer, the row under a turn the sandbox kept) asks here, from what stands now rather than from the
   refusal that held it: the account it would go on is spent until a reopen still ahead, so the solid press books it for
   then, whatever held it, and its own press (Send anyway, Send now, Send again) steps back to a quiet one, since the
   reopen is the provider's estimate and the reader may know better. Before 2026-10-18 the held line dropped the
   booking for a memory hold ("about room, not the allowance"), and the other two never read the allowance at all: a
   message held for memory on an account spent until 05:00 offered only Send anyway, which could only be refused. */

/**
 * The press that books a held message, or a kept turn, for the spent account's reopen; undefined while none is ahead.
 * `arm` sets the conversation's limit answer to send again (scheduledSend.ts, useLimitResend), passed by the surfaces
 * that book words, which already read that answer.
 */
export const useReopenPress = (active: () => boolean, arm?: (chat: Conversation) => Promise<void>) => {
    const t = useT();
    const { conversation, spentReopensAt, servingState } = usePaneView();
    const spentAt = computed(() => (spentReopensAt.value === undefined ? undefined : spentReopensAt.value * 1_000));
    const now = useNow(() => active() && spentAt.value !== undefined);
    const block = computed(() => sendBlockOf(servingState.value));
    const blockedLine = computed(() => block.value === undefined ? undefined : sendBlockLine(block.value));
    // A reading in the way with no reopen to wait for never holds the press back: it goes, tried on the account, since the
    // reading lags the provider, which has the last word. Its hover says so, naming the reading it goes past, as the
    // composer's Send anyway does (composerIntent.ts accountCautionOf); before 2026-12-07 every surface here greyed it.
    const blockedHint = computed((): Tip | undefined => (block.value === undefined ? undefined : sendAnywayHint(block.value)));
    const spentUntil = computed(() => (spentAt.value === undefined || spentAt.value <= now.value ? undefined : spentAt.value));
    // Only a sandbox that books can hold anything for the reopen.
    const reopenAt = computed(() => (supportsRoute(`agent.queueSchedule`) ? spentUntil.value : undefined));
    // Whether the last reading says a message sent now is refused, with or without a reopen to book it for.
    const refusing = computed(() => block.value !== undefined || spentUntil.value !== undefined);
    // When the booking press goes, in the words of the surface that draws it.
    const labelled = (phrases: ReopenPhrases): string => (reopenAt.value === undefined ? `` : atReopenPhrase(phrases, reopenAt.value, now.value));
    const label = computed(() => labelled({ at: (when) => t(`chat.chatHeld.sendAt`, { when }), in: (when) => t(`chat.chatHeld.sendIn`, { when }) }));
    const hint = computed((): Tip => ({
        title: t(`chat.chatHeld.sendAtTitle`),
        rows: reopenAt.value === undefined ? [] : [{ label: t(`chat.composerIntent.sendsAt`), value: pickUpWhen(reopenAt.value, now.value) }],
        note: t(`chat.composerIntent.hintScheduledHeld`),
    }));
    // What the quiet press that sends it now says about the reopen ahead: the allowance may still refuse it. Undefined
    // with no reopen ahead, where the press keeps its own hover.
    const sendNowHint = computed((): Tip | undefined =>
        reopenAt.value === undefined ? undefined : { title: t(`chat.chatHeld.sendNowTitle`), note: t(`chat.chatHeld.sendNowSpent`) },
    );
    // Words booked for the reopen stand under the scheduled line with their own Change and Send now. The limit answer is
    // set to send them again too, as for any scheduled send, should the provider name that reopen early.
    const booking = (book: (at: TurnBooking) => Promise<unknown>): void => {
        const at = reopenAt.value;
        if (at === undefined) {
            return;
        }
        // the write is optimistic and rolls back on failure, so the limit card's control saying `wait` is the report.
        void arm?.(conversation.value).catch(() => undefined);
        void book(reopenBooking(at));
    };
    // The words waiting under these ids, for a pick from the send-later panel: the reopen picked there is the same promise
    // as the press above, so it sets the limit answer too.
    const bookPicked = (later: SendLater, ids: readonly string[]): void => {
        if (picksReopen(later)) {
            void arm?.(conversation.value).catch(() => undefined);
        }
        void conversation.value.turn.reschedule(bookingOf(later), ids);
    };
    // The held words, by id, and words nobody has sent yet.
    const bookWords = (ids: readonly string[]): void => booking((at) => conversation.value.turn.reschedule(at, ids));
    const bookNew = (words: string, files: readonly ChatAttachment[] = []): void =>
        booking((at) => {
            track(`message_sent`, { agent: conversation.value.selection.provider.value, scheduled: true });
            return files.length === 0 ? conversation.value.turn.schedule(words, at) : conversation.value.turn.schedule(words, at, files);
        });
    // A turn the sandbox kept has no words in the queue: a Continue booked for the reopen runs it again then, as it was.
    // Only a sandbox that books a Continue can; undefined elsewhere, where the kept turn keeps its own press alone.
    const bookContinue = computed(() =>
        reopenAt.value === undefined || !supportsRoute(`agent.queueContinue`)
            ? undefined
            : (): void => {
                  const at = reopenAt.value;
                  if (at !== undefined) {
                      void conversation.value.turn.scheduleContinue(reopenBooking(at));
                  }
              },
    );
    return { reopenAt, refusing, label, labelled, hint, sendNowHint, bookPicked, bookWords, bookNew, bookContinue, block, blockedLine, blockedHint };
};

/**
 * The press that sends a booked message ahead of its time. It says what the sandbox will do with it (turn-admission.ts
 * step): words a live turn cannot take, since its runtime has no mid-turn input or its card waits for an answer, only go
 * next, and Send now over them was untrue. With no turn in the way, its hover is the spent or blocked reading it goes past.
 */
export const useSoonerPress = ({ blockedHint, sendNowHint }: Pick<ReturnType<typeof useReopenPress>, "blockedHint" | "sendNowHint">) => {
    const t = useT();
    const { turnLive, turnStoppable, ending, awaitingDecision, waitingOnYou, steerable } = usePaneView();
    const live = computed(() =>
        ending.value === undefined
            ? liveIntentOf({
                  streaming: turnLive.value,
                  awaitingDecision: awaitingDecision.value,
                  waitingOnYou: waitingOnYou.value,
                  steerable: steerable.value && turnStoppable.value,
              })
            : undefined,
    );
    return {
        label: computed(() => (live.value === `queue` || live.value === `parked` ? t(`chat.chatHeld.sendNext`) : t(`chat.chatQueue.sendNow`))),
        hint: computed((): TooltipValue => {
            switch (live.value) {
                case `parked`:
                    return t(`chat.chatHeld.sendNextAnswered`);
                case `queue`:
                    return t(`chat.chatQueue.goesAfterTurn`);
                case `steer`:
                    return undefined;
                default:
                    return blockedHint.value ?? sendNowHint.value;
            }
        }),
    };
};
