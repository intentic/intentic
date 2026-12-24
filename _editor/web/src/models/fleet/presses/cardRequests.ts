import { offerOf } from "@intentic/sandbox-contract/schemas/chat-state";
import type { Tip } from "@intentic/ui";
import { messageOr, useNow } from "@intentic/ui/async";
import { useT } from "@intentic/ui/i18n";
import { computed, onScopeDispose, ref } from "vue";
import { landRequestWork, requestLandAgent } from "../agentActions";
import { cardPressWay, goesAtReopen } from "../../conversations/endings/pressWay";
import { sandboxNow } from "../../agent-status/sandboxClock";
import { refreshAcross } from "../../sandbox/live/fleetAcross";
import { useAgents } from "../useAgents";
import type { FleetAgent } from "../useAgents-fleet";
import { useOperation } from "../../../workbench/operations/operations";

// The two presses an agent card sends to the daemon itself rather than emitting to its host, since the board is only one
// of the card's several hosts: a collaborator's Request land, and Send again (or Send at reset) for a turn a spent
// allowance stranded.
// The window speaks refusals even when the board is closed (startFleetNotices).
export const useCardRequests = (agent: () => FleetAgent, title: () => string, resendable: () => boolean = () => false) => {
    const t = useT();
    const { refresh: refreshAgents, notice: agentsNotice } = useAgents();
    // The ask is the card's, in the ledger, shared with its review page's press: either surface holds the other's. A
    // refusal goes to the window, and to a reader who already left, as a receipt.
    const landRequest = useOperation(() => landRequestWork(agent().id, agent().sandboxId));
    const requesting = landRequest.busy;
    let present = true;
    onScopeDispose(() => {
        present = false;
    });
    const requestLand = async (): Promise<void> => {
        const { id, sandboxId } = agent();
        const name = title();
        const outcome = await landRequest.run({
            what: t(`agents.agentDetail.requestingLand`, { name }),
            done: () => t(`agents.agentDetail.landRequestSent`, { name }),
            failed: t(`agents.agentCard.couldntSendLandRequest`),
            task: async () => {
                await requestLandAgent(id, sandboxId);
                await (sandboxId === undefined ? refreshAgents() : Promise.resolve(refreshAcross()));
            },
        });
        // A card gone from the screen meanwhile left it to the receipt.
        if (present && outcome?.state === `failed`) {
            agentsNotice.value = outcome.failure?.detail ?? outcome.failure?.title;
            landRequest.dismiss();
        }
    };
    // The standing ask, worn for everyone: a collaborator sees it took, a maintainer reads it as the cue to land.
    const landAsk = computed(() => {
        const request = agent().landRequested;
        return request === undefined ? undefined : t(`agents.agentCard.askedToLand`, { name: request.name ?? request.email });
    });
    // Re-runs the exact held turn (useAgents.resumeHeldTurn), not a new message; a local flag, since `pending` names drop
    // actions and this is neither.
    // Cleared in `finally`, not only on success, since a roster frame is about to replace the card either way.
    const resending = ref(false);
    const sendAgain = async (): Promise<void> => {
        if (resending.value) {
            return;
        }
        resending.value = true;
        try {
            await useAgents().resumeHeldTurn(agent().id);
        } catch (caught) {
            // The card is left as it was and the words are still safe in the composer; the window says why nothing moved.
            agentsNotice.value = messageOr(caught, t(`agents.agentCard.couldntSendAgain`));
        } finally {
            resending.value = false;
        }
    };
    // While the allowance is still shut a re-run now is only refused again, so the press books the chat's own answer
    // instead: this conversation's limit policy set to `resend` (TurnBreakQuestion's Send again). The daemon then derives
    // a `next` re-run at the reset, which takes the card out of Attention while its corner says when it goes. Once the
    // window is open, or the provider published no reset (nothing could book it), the press re-runs the turn now. The one
    // rule the chat's strip presses by (pressWay.ts), so the card's press and the strip's solid one go the same way. Ticks
    // only while a reset or a rest is ahead, so the press turns into Send again once it passes.
    const clock = useNow(() => resendable() && (agent().limitResetsAt !== undefined || offerOf(agent().chat, `continue`)?.restsUntil !== undefined), 15_000);
    const way = computed(() => (resendable() ? cardPressWay(agent(), sandboxNow(clock.value)) : undefined));
    const atReset = computed(() => way.value !== undefined && goesAtReopen(way.value));
    // The turn was just refused before it ran, so sending it again now is refused the same way: the strip's Continue rests
    // then, and so does this. Booking it for the reset starts nothing now, so that press never rests.
    const resendRests = computed(() => !atReset.value && way.value?.rest === `cooling`);
    const resendTip = computed((): Tip => {
        if (atReset.value) {
            return { title: t(`agents.agentCard.sendAtReset`), note: t(`chat.composerIntent.hintGoesAtReopen`) };
        }
        return resendRests.value ? { title: t(`chat.chatContinueStrip.resting`) } : { title: t(`agents.agentCard.sameTurn`), note: t(`agents.agentCard.notNewMessage`) };
    });
    const bookAtReset = async (): Promise<void> => {
        if (resending.value) {
            return;
        }
        resending.value = true;
        try {
            await useAgents().setBreakPolicy(agent().id, `limit`, `resend`);
        } catch (caught) {
            agentsNotice.value = messageOr(caught, t(`agents.agentCard.couldntSendAgain`));
        } finally {
            resending.value = false;
        }
    };
    const resend = (): Promise<void> => (atReset.value ? bookAtReset() : sendAgain());
    return { requesting, requestLand, landAsk, resending, resend, atReset, resendRests, resendTip };
};
