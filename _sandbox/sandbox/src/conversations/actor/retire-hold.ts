import type { Logger } from "pino";
import type { ConversationActors } from "./conversation-actors.js";

// NO TURN UNDER A RETIRE (2026-12-29). Putting a checkout away waits on repository locks, and a turn that began in the
// conversation meanwhile lost its checkout. Whoever puts one away (an archive, the reclaim of a quiet card's, a press on
// the Storage card, a settled child's retirement) takes the conversation first, by the lease a rewind takes: one with a
// turn in it refuses it, and every `begin` is held off until it is let go. Words said meanwhile wait in the queue and go
// out then (agent/run/turn/turn-doors.ts drainBehindTurns).

type Actors = Pick<ConversationActors, "state" | "send">;

// Why a conversation could not be taken, by what holds it.
const heldBecause = (conversations: Pick<Actors, "state">, id: string): string => {
    const phase = conversations.state(id)?.phase;
    if (phase?.kind === "closing" || (phase?.kind === "running" && phase.stopping !== undefined)) {
        return "it is still stopping, archive it once it has stopped";
    }
    return phase?.kind === "rewinding" ? "something else is changing it right now, archive it once that is done" : "a turn started in it meanwhile";
};

/**
 * Takes the conversation for its checkout to be put away, or says why not: `due`, where the caller's reason may have
 * passed since it was judged, is asked in the same breath. Whoever is given `letGo` calls it whatever became of the retire.
 */
export const holdForRetire = (
    deps: { readonly conversations: Actors; readonly logger: Pick<Logger, "info"> },
    id: string,
    due: () => boolean = () => true,
): { readonly refusal: string } | { readonly letGo: () => void } => {
    const refusal = !due() ? "it was used again meanwhile" : deps.conversations.send(id, { kind: "rewind-leased" }).reply ? undefined : heldBecause(deps.conversations, id);
    if (refusal !== undefined) {
        deps.logger.info({ id, why: refusal }, "agents: conversation left as it is, its checkout stays");
        return { refusal };
    }
    return { letGo: () => void deps.conversations.send(id, { kind: "rewind-released" }) };
};
