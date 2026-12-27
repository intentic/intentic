import { computed, type Ref } from "vue";
import { bookingOf, picksReopen, type SendLater } from "../../../../models/conversations/drafts/sendLater";
import type { PickUp } from "../../../../models/conversations/endings/pickUp";
import { supportsRoute } from "../../../../client/sandbox/useDaemonRoutes";
import { track } from "../../../../app/analytics";
import type { SendHost } from "./composerSend";
import type { useComposerSpend } from "./composerSpend";

// A stopped turn's Continue booked for a time the reader picks, or for another agent's land, from the send's caret on an
// empty box: it waits in the queue drawn as scheduled, as a reopen's does, and nothing joins the chat as the reader's
// words. Offered wherever the bare press is free to (composerIntent.ts continueBookable), whatever the account reads, and
// never for a flagged turn, which only its own card re-runs (a booked Continue would send it again with the stopped
// response still in the session).
export const useContinueLater = (
    host: Pick<SendHost, "view" | "canDrive" | "laterOffered" | "pin" | "armLimitResend">,
    whenThere: ReturnType<typeof useComposerSpend>["whenThere"],
    pickUp: Readonly<Ref<PickUp | undefined>>,
    bookable: Readonly<Ref<boolean>>,
) => {
    const continueLaterOffered = computed(
        () => host.laterOffered.value && supportsRoute(`agent.queueContinue`) && pickUp.value?.reason !== `flagged` && bookable.value,
    );
    const continueLater = (picked: SendLater): void => {
        if (!host.canDrive.value || !continueLaterOffered.value) {
            return;
        }
        const chat = host.view.conversation.value;
        chat.sendLater.value = undefined;
        whenThere(chat, true, () => {
            track(`message_sent`, { agent: chat.selection.provider.value, scheduled: true });
            if (picksReopen(picked)) {
                // the write is optimistic and rolls back on failure, so the card's control saying `wait` is the report.
                void host.armLimitResend(chat).catch(() => undefined);
            }
            void chat.turn.scheduleContinue(bookingOf(picked));
        });
        host.pin();
    };
    return { continueLaterOffered, continueLater };
};
