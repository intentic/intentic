import { chatOf } from "../../../../models/agent-status/chatOf";
import { clockOffset } from "../../../../models/agent-status/sandboxClock";
import { useAgents } from "../../../../models/fleet/useAgents";
import type { Conversation } from "../../../../models/conversations/session/conversation";
import type { PendingWait } from "../../../../models/conversations/tools/chatToolSurface";
import type { ChatMessage } from "../../../../models/conversations/transcript/transcript";
import { chatRouteWait } from "../../routing/chatRoute";

/* THE WAIT A NOTICE NAMES, while it still runs (TranscriptRow.noticeWait). Each kind is asked of whoever owns that wait,
   since none of them is a field on the row: an instant that may not exist yet. A wait nobody owns any more has no clock,
   which is how a settled row stops ticking, and how the transcript's layout moves it onto its turn's receipt. */

const clock = (instant: number | undefined, counts: PendingWait["counts"]): PendingWait | undefined => (instant === undefined ? undefined : { at: instant, counts });

/** The wait each row names, in a pane's conversation, while it runs; undefined for a row that names none or one over. */
export const noticeWaitIn = (conversation: () => Conversation): ((row: ChatMessage) => PendingWait | undefined) => {
    const { agentById } = useAgents();
    return (row) => {
        switch (row.noticeWait) {
            case `credentialRenewal`: {
                // The sandbox renewing the sign-in is the sandbox bringing the turn back from no ending a person answers: over
                // once it runs again or gives up.
                const card = agentById(conversation().conversationId);
                const chat = card === undefined ? undefined : chatOf(card);
                const renewing = chat?.situation === `returning` && chat.ending === undefined;
                return clock(card !== undefined && renewing ? card.updatedAt + clockOffset.value : undefined, `up`);
            }
            case `chatRoute`:
                return clock(chatRouteWait(conversation())?.since, `up`);
            case `watch`: {
                const id = row.noticeWaitId;
                const armed = id === undefined ? undefined : agentById(conversation().conversationId)?.watches?.find((watch) => watch.id === id);
                return clock(armed?.deadlineAt, `down`);
            }
            default:
                return undefined;
        }
    };
};
