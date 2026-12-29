import type { Logger } from "pino";
import { opt } from "../../opt.js";
import type { ConversationActors } from "./conversation-actors.js";
import { isDeleting } from "./conversation-state.js";

// NO TURN UNDER A RETIRE (2026-12-29). Putting a checkout away waits on repository locks, and a turn that began in the
// conversation meanwhile lost its checkout. Whoever puts one away (an archive, the reclaim of a quiet card's, a press on
// the Storage card, a settled child's retirement) takes the conversation first, by the lease a rewind takes: one with a
// turn in it refuses it, and every `begin` is held off until it is let go. Words said meanwhile wait in the queue and go
// out then (agent/run/turn/turn-doors.ts drainBehindTurns). A conversation being deleted for good is taken the same way,
// marked as `deleting`: no wait would bring it back, so whoever writes to it or restores it is told so instead.

type Actors = Pick<ConversationActors, "state" | "send">;

/** What whoever reopens a conversation that is being deleted, or says anything to it, is told. */
export const DELETING_WORDS = "this conversation is being deleted, and cannot be brought back";

// Why a conversation could not be taken, by what holds it.
const heldBecause = (conversations: Pick<Actors, "state">, id: string): string => {
    const state = conversations.state(id);
    const phase = state?.phase;
    if (phase?.kind === "closing" || (phase?.kind === "running" && phase.stopping !== undefined)) {
        return "it is still stopping, try again once it has stopped";
    }
    if (phase?.kind !== "rewinding") {
        return "a turn started in it meanwhile";
    }
    return isDeleting(state) ? "it is being deleted" : "something else is changing it right now, try again once that is done";
};

/**
 * Takes the conversation for its checkout to be put away, or says why not: `due`, where the caller's reason may have
 * passed since it was judged, is asked in the same breath. `deleting` where the conversation is deleted with its checkout.
 * Whoever is given `letGo` calls it whatever became of the retire; it does nothing for a conversation gone by then.
 */
export const holdForRetire = (
    deps: { readonly conversations: Actors; readonly logger: Pick<Logger, "info"> },
    id: string,
    due: () => boolean = () => true,
    deleting?: true,
): { readonly refusal: string } | { readonly letGo: () => void } => {
    const refusal = !due() ? "it was used again meanwhile" : deps.conversations.send(id, { kind: "rewind-leased", ...opt("deleting", deleting) }).reply ? undefined : heldBecause(deps.conversations, id);
    if (refusal !== undefined) {
        deps.logger.info({ id, why: refusal }, "agents: conversation left as it is, its checkout stays");
        return { refusal };
    }
    return {
        letGo: () => {
            // An event to a conversation that is gone would make it an actor again.
            if (deps.conversations.state(id) !== undefined) {
                deps.conversations.send(id, { kind: "rewind-released" });
            }
        },
    };
};
