import type { TurnNote } from "@intentic/sandbox-contract/events/transcript";
import { ANSWERED_NOTE_HEADER, ANSWERED_NOTE_TITLE } from "../../sessions/vocabulary/prompt-envelope.js";
import type { PersistedAgent } from "../registry/agents-store.js";
import { answerWords } from "./left-open.js";

// WHAT THE READER ANSWERED WITH NO MESSAGE, told to the turn that comes next, whatever starts it. Such an answer opens no turn of
// its own (left-open.ts), and the agent's history still ends on it asking for the step.

/**
 * The note a turn owes for them: those given since the provider last answered this conversation, so a turn that failed before
 * that leaves them owed. One the message itself names is said there.
 */
export const answeredNote = (entry: Pick<PersistedAgent, "leftOpenAnswered" | "answeredAt"> | undefined, message: string): TurnNote | undefined => {
    const since = entry?.answeredAt ?? 0;
    const untold = entry?.leftOpenAnswered?.filter(({ at, text }) => at !== undefined && at > since && !message.includes(text)) ?? [];
    return untold.length === 0
        ? undefined
        : {
              title: ANSWERED_NOTE_TITLE,
              text: `${ANSWERED_NOTE_HEADER}\n\nWhat your reader answered of what you left them, each with a press and no message:\n${untold.map(answerWords).join("\n")}`,
          };
};
