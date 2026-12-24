import { z } from "zod";
import { CONVERSATION_ID } from "../ids/conversation-ids.js";

// What a turn may say about when it goes: at an instant, at a spent allowance's reopen, or after another conversation. A
// turn's own fields (schemas/agent.ts), kept together since each is a hold on the same queue.
export const scheduledSendFields = {
    // The composer's scheduled send: a time the person chose, or a spent account's reopen they would rather wait for than
    // send into a refusal. Held in the conversation's queue, never started early; the queue's `until` is this.
    sendAt: z
        .number()
        .int()
        .positive()
        .optional()
        .describe(
            "Hold this message until then (epoch milliseconds) instead of starting a turn now: a time you chose, or the reopen of an allowance you know is spent. It waits in the conversation's queue, where it can be sent early, reworded, rescheduled or removed, and goes by itself at that instant, even for a conversation this message opens or one whose turn is running now. Ignored when already past; at most a month ahead.",
        ),
    // Why `sendAt` is the instant it is, when it is not a time somebody chose: the composer booked the message for the
    // spent allowance's reopen. Kept with the booking (`reopenOf` on the queue), so every window can tell an allowance
    // wait from an appointment without matching instants against whatever the usage feed says now.
    sendAtReopen: z
        .literal(true)
        .optional()
        .describe(
            "Says `sendAt` is the reopen of the allowance this message would be refused by, not a time you chose. Recorded with the booking (the queue's `reopenOf` names the account it waits for), so every window can say the message waits on an allowance, and see when the conversation has moved somewhere with room. Only with `sendAt`.",
        ),
    // The other scheduled send: work that builds on another agent's, held until that agent's work is in the workspace.
    // Held in the queue like `sendAt`; the queue's `after` is this. Never both: a hold waits on exactly one thing.
    sendAfter: z.string().regex(CONVERSATION_ID).optional().describe(
        "Hold this message until the conversation named here has finished and all of its work has landed in the workspace, instead of starting a turn now: for work that builds on another agent's. It waits in this conversation's queue, where it can be sent early, reworded, rescheduled or removed. Sent at once when that conversation has nothing running and nothing left to land.",
    ),
    // What `sendAfter` waits for, when it is not the land: the named conversation's turn ending clean, with its work still
    // on its own branch. What a code review or a test pass booked on a session still at work waits by (a fresh session's
    // opening message, `freshOf`), so it starts the moment the work holds still rather than after somebody lands it. A
    // modifier, as `sendAtReopen` is of `sendAt`: a daemon from before it reads the land, which only waits longer.
    sendAfterTurn: z
        .literal(true)
        .optional()
        .describe(
            "Says `sendAfter` waits for that conversation's turn to end, not for its work to land: the message goes once that conversation has finished a turn cleanly (nothing running, not stopped on a question, a permission or a failure, no checklist left open, nothing waiting to wake it) with work of its own to look at, whether or not that work has landed. Sent at once when it already rests so. Only with `sendAfter`.",
        ),
    // The least `sendAfter` can wait for: the named conversation being over, however it ended. What a batch that runs a few
    // of its sessions at a time books each later one by (Acceptance, one session a story), where a story that failed or
    // was stopped must not hold back the ones behind it. A modifier, as `sendAfterTurn` is: a daemon from before it reads
    // the land, which waits longer when that conversation fails.
    sendAfterEnd: z
        .literal(true)
        .optional()
        .describe(
            "Says `sendAfter` waits only for that conversation to be over, however it ended: nothing of it running, waiting to go or waiting to wake it, whether it finished, failed or was stopped, and whether or not its work has landed. For the later sessions of a batch that runs a few at a time. Sent at once when it is already over, archived or not there. Only with `sendAfter`.",
        ),
};
