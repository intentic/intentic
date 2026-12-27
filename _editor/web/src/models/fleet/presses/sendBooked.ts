import { t } from "@intentic/ui/i18n";
import { sandboxRpc } from "../../../client/sandbox/sandboxRpc";
import { startOperation } from "../../../workbench/operations/operations";
import { type AgentStanding, turnInFlight } from "../../agent-status/agentStatus-standing";
import { bookedGroups, perMessage } from "../../conversations/drafts/bookings";
import { agentWork } from "../agentActions";
import type { FleetAgent } from "../useAgents-fleet";
import { underClaim } from "../useAgents-provisional";

// SEND NOW, FROM A CARD: what the corner says goes by itself ("sends Mon 23:56"), sent ahead of its time, as the chat's
// own Send now sends it (ChatHeldBooking). Until 2026-12-27 the press was the chat's alone, so a card the reader knew
// had waited long enough had to be opened first.

/** Whether something booked in this conversation is what carries it on: a message or a Continue, for a time or after another agent. */
export const goesBooked = (agent: AgentStanding & Pick<FleetAgent, `archivedAt`>): boolean =>
    (agent.next?.kind === `send` || agent.next?.kind === `land`) && agent.archivedAt === undefined && !turnInFlight(agent);

/**
 * The messages the card's corner speaks for: the group booked for the instant, or the agent, `next` names, and never one
 * booked for another. Undefined for a queue an older sandbox booked whole, which goes whole.
 */
export const bookedNext = ({ next, queue }: Pick<FleetAgent, `next` | `queue`>): readonly string[] | undefined =>
    perMessage(queue)
        ? (bookedGroups(queue).find(({ booking }) =>
              booking.kind === `at` ? next?.kind === `send` && booking.at === next.at : next?.kind === `land` && booking.conversationId === next.after,
          )?.ids ?? [])
        : undefined;

/** The one send per card, however many of its surfaces offer it. */
export const sendBookedWork = (id: string): string => `${agentWork(id)}/send-booked`;

/**
 * Sends what the card's corner says waits. The card runs from the press, and goes back to waiting where the sandbox
 * holds the message all the same, whose reason the receipt then says.
 */
export const pressSendBooked = (agent: Pick<FleetAgent, `id` | `next` | `queue`>): void => {
    const ids = bookedNext(agent);
    void startOperation(sendBookedWork(agent.id), {
        what: t(`chat.chatQueue.sendNow`),
        // The card starting to run is the answer; only a refusal says anything.
        quiet: true,
        failed: t(`agents.agentCard.couldntSendNow`),
        task: async () => {
            const { run, reason } = await underClaim(
                agent.id,
                undefined,
                `turn`,
                () => sandboxRpc.agent.queueResume({ conversationId: agent.id, ...(ids === undefined ? {} : { ids: [...ids] }) }),
                (answer) => answer.run !== undefined,
            );
            if (run === undefined && reason !== undefined) {
                throw new Error(reason);
            }
        },
    });
};
