import { importOrReload } from "../../../lib/staleChunk";
import type { AttachHead } from "../../../client/sandbox/streams/turnStream";
import type { TurnClient } from "./turnClient";

/* WORDS SAID INTO A TURN THIS WINDOW DOES NOT FOLLOW. A send from a window that is not attached to the conversation's live
   turn (another window or device started it, a wake did, the resume pass did) is said into that turn all the same. The words
   stand at the chat's foot (waiting/wordsInFlight.ts) until the sandbox's own row for them is drawn, which this window
   brings about by attaching to the run that took them. Not attached to it (nothing runs any more, the sandbox could not be
   asked, another run holds the conversation now), the chat is read again, which brings them as the record has them. */

// Sees each head an attach takes, just before it is drawn (TurnClient.reattach).
export type Heard = (head: AttachHead) => void;

// The chat whose turn this is, read again the way every catch-up reads it (useChat-sessions.hydrateOnce): the record from
// where this window's copy ends, then the run live now. Late imported: the sessions module reaches back into the tabs,
// whose conversations hold the turn.
const readAgain = (turn: Pick<TurnClient, "reattach">): void =>
    importOrReload(
        () => Promise.all([import(`../tabs/useChat-tabs`), import(`../run/useChat-sessions`)]),
        ([tabs, sessions]) => {
            const chat = tabs.conversations.value.find((conversation) => conversation.turn === turn);
            if (chat !== undefined) {
                sessions.hydrateOnce(chat);
            }
        },
    );

/** Follows the run that took the words, as the sandbox named it; undefined for one that names none, where any run is it. */
export const followSteered = async (turn: Pick<TurnClient, "reattach">, run: string | undefined): Promise<void> => {
    let joined = false;
    await turn.reattach(undefined, (head) => {
        joined ||= run === undefined || head.run === run;
    });
    if (!joined) {
        readAgain(turn);
    }
};
