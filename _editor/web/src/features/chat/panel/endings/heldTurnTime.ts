import { computed } from "vue";
import { RESET_GRACE_MS } from "@intentic/sandbox-contract/models/plan-pools";
import { useNow } from "@intentic/ui/async";
import { track } from "../../../../app/analytics";
import { supportsRoute } from "../../../../client/sandbox/useDaemonRoutes";
import { awayAt } from "../../../../client/sandbox/wake/sandboxAway";
import { appointmentOf } from "../../../../models/conversations/drafts/bookings";
import { bookingOf, picksReopen, type SendLater } from "../../../../models/conversations/drafts/sendLater";
import type { ConversationView } from "../../../../models/conversations/panel/useChat-view";
import type { Conversation } from "../../../../models/conversations/session/conversation";
import { useLimitResend } from "../pane/scheduledSend";

// WHEN A TURN HELD BEHIND A SPENT ALLOWANCE GOES AGAIN, and the one way to change it (2026-12-27). It went at the reset and
// said so in three places, none of which changed it: the composer's greyed time was a dead button, and an hour picked on
// the caret beside it was booked behind the reset, which went first and dropped it. A time of the reader's own is a
// Continue booked for then, and it takes the reset's place (the daemon's personTimed, turn-resume.ts). Taken back, the
// reset has the turn again. The card's "Send again" and the composer's time both open the one panel that sets it
// (HeldTurnTimePanel).

export const useHeldTurnTime = (view: Pick<ConversationView, "conversation" | "pickUp" | "bookedGroups" | "waiting" | "resumeQueue">) => {
    const { conversation, pickUp } = view;
    const limit = useLimitResend(() => conversation.value);
    const held = computed(() => pickUp.value?.reason === `limit` && pickUp.value.held !== undefined);
    const now = useNow(() => held.value);
    const booked = computed(() => appointmentOf(pickUp.value, view.bookedGroups.value, view.waiting.value));
    // The reset, while it is still ahead: what the turn waits for unless it was given a time.
    const resetAt = computed(() =>
        held.value && pickUp.value?.readyAt !== undefined && pickUp.value.readyAt > now.value ? pickUp.value.readyAt : undefined,
    );

    // A press here needs the sandbox, so one made while it is away waits for it (heldPress.ts).
    const whenThere = (go: (chat: Conversation) => void): void => {
        const chat = conversation.value;
        if (awayAt(chat.box.value)) {
            chat.held.hold(() => go(chat));
            return;
        }
        go(chat);
    };
    // Whatever time it goes at, the allowance may be spent again by then: the answer that sends it at the next reset is part
    // of the same choice. The write is optimistic and rolls back on failure, so the card's own answer is the report.
    const arm = (chat: Conversation): void => void limit.arm(chat).catch(() => undefined);
    const forget = (): void => {
        const [message] = booked.value?.messages ?? [];
        if (message !== undefined) {
            void conversation.value.turn.back.unqueue(message);
        }
    };
    // A Continue booked for the reopen itself is the reset under another name, while the refusal named one.
    const own = computed((): SendLater | undefined =>
        resetAt.value !== undefined && booked.value?.messages.some((message) => message.reopenOf !== undefined) === true
            ? undefined
            : booked.value?.booking,
    );
    const book = (later: SendLater): void =>
        whenThere((chat) => {
            const group = booked.value;
            arm(chat);
            if (group === undefined) {
                track(`message_sent`, { agent: chat.selection.provider.value, scheduled: true });
                void chat.turn.scheduleContinue(bookingOf(later));
            } else {
                void chat.turn.reschedule(bookingOf(later), group.ids);
            }
        });
    const backToReset = (): void =>
        whenThere((chat) => {
            forget();
            arm(chat);
        });
    return {
        /** Whether a turn is held here whose time this sandbox can set. */
        settable: computed(() => held.value && supportsRoute(`agent.queueContinue`) && supportsRoute(`agent.queueSchedule`)),
        /** What was booked for the turn in the reset's place, if anything was. */
        booked,
        /** The time somebody gave it. */
        own,
        resetAt,
        /** When it goes by itself, as the panel marks it: that time, else the reset with the grace after it, else at no time. */
        goes: computed(
            (): SendLater | undefined =>
                own.value ??
                (resetAt.value !== undefined && limit.armed.value ? { kind: `at`, at: resetAt.value + RESET_GRACE_MS, reopen: true } : undefined),
        ),
        /** Sends it then: the reset it already waits for takes any time of its own back, any other time takes the reset's place. */
        pick: (later: SendLater): void => (resetAt.value !== undefined && picksReopen(later) ? backToReset() : book(later)),
        /** Takes the time back, leaving the answer as it stands. */
        forget,
    };
};
