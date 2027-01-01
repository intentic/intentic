import { CONTINUATION_NOTE } from "@intentic/sandbox-contract/events/resume";
import { clearsOffRunner } from "@intentic/sandbox-contract/policy/failure-codes";
import type { Logger } from "pino";
import type { AgentPressed } from "../auth/pressed.js";
import type { Services } from "../composition.js";
import { holdOf, waitingOf } from "../conversations/actor/conversation-queue.js";
import { conversationProfile, type PersistedAgent, worktreeOf } from "../conversations/registry/agents-store.js";
import { type MovedBy, moveConversationHere, moveHereDeps } from "../runners/move/move-here.js";
import type { TurnInput, TurnStarter } from "../seams/turn-starter.js";

/* MOVE HERE, PRESSED (2026-12-28), by a person in the editor or an agent through `manage`. A turn its runner refused ran
   nothing, and the words that opened it are on the record waiting for the machine to change. So a conversation moved for
   that goes on at once: until now it took a second press, Continue, and breeze-4vhr sat here moved and still. Words the
   refusal handed back to the queue are held there, and go with it (2027-01-01: almond-cwbk, refused for omen's disk). Moved
   for any other reason, it waits for its next message as before. */

/** Who presses: the agent whose press was let through (auth/pressed.ts), else the signed-in person, named as they sign in. */
export interface MovePress {
    readonly pressed: AgentPressed | undefined;
    readonly person: { readonly name?: string | undefined } | undefined;
    // Whose the turn is that carries it on.
    readonly starter: Pick<TurnInput, "speaker" | "actor" | "owner">;
}

/** What a press does, as plain doors over the daemon's services (movePressDeps). */
export interface MovePressDeps {
    readonly titleOf: (conversationId: string) => string | undefined;
    readonly move: (conversationId: string, by: MovedBy) => Promise<unknown>;
    // Whether words wait for its next turn: they go by themselves once nothing holds the conversation (turn-doors.ts).
    readonly wordsWait: (conversationId: string) => boolean;
    // The waiting messages a refusal holds, by id, which only a press lets go; a booked one keeps its own time.
    readonly heldWords: (conversationId: string) => readonly string[];
    readonly release: (conversationId: string, ids: readonly string[]) => Promise<unknown>;
    // Runs the turn a refusal at the door kept again; undefined where none was kept.
    readonly runHeld: TurnStarter["resume"];
    readonly start: TurnStarter["start"];
    readonly logger: Pick<Logger, "info">;
}

export const movePressDeps = (services: Services): MovePressDeps => ({
    titleOf: (conversationId) => services.agents.entry(conversationId)?.social.title?.text,
    move: (conversationId, by) => moveConversationHere(moveHereDeps(services), conversationId, by),
    wordsWait: (conversationId) => services.conversations.queued(conversationId).items.length > 0,
    heldWords: (conversationId) => {
        const queue = services.conversations.queued(conversationId);
        return holdOf(queue) === "refused" ? waitingOf(queue).map(({ id }) => id) : [];
    },
    release: (conversationId, ids) => services.turns.release({ conversationId, ids: [...ids] }),
    runHeld: (conversationId, routing, pressed) => services.turns.resume(conversationId, routing, pressed),
    start: (turn, options) => services.turns.start(turn, options),
    logger: services.logger,
});

const movedBy = (deps: Pick<MovePressDeps, "titleOf">, conversationId: string, { pressed, person }: MovePress): MovedBy => {
    if (pressed?.why === undefined) {
        return { kind: "person", name: person?.name };
    }
    const { conversationId: by, why } = pressed;
    return by === conversationId ? { kind: "ownAgent", why } : { kind: "agent", title: deps.titleOf(by), why };
};

/** Moves a conversation off its runner on a press, and carries on the turn that runner refused, where that is why it stood. */
export const pressMoveHere = async (deps: MovePressDeps, entry: PersistedAgent, press: MovePress): Promise<void> => {
    const conversationId = entry.id;
    // Read before the move. A spawned child's next turn is its parent's to open.
    const refusedThere = entry.ending.kind === "failed" && clearsOffRunner(entry.ending.code) && worktreeOf(entry)?.parent === undefined;
    await deps.move(conversationId, movedBy(deps, conversationId, press));
    if (!refusedThere) {
        return;
    }
    const held = deps.heldWords(conversationId);
    if (held.length > 0) {
        await deps.release(conversationId, held);
        return;
    }
    if (deps.wordsWait(conversationId) || (await deps.runHeld(conversationId, undefined, press.pressed === undefined ? true : undefined)) !== undefined) {
        return;
    }
    // No session named: a fresh one opens here, seeded from the record.
    const started = await deps.start({ ...conversationProfile(entry), ...press.starter, conversationId, prompt: CONTINUATION_NOTE, resume: "continued" });
    if (started === "busy" || started === "archived") {
        deps.logger.info({ conversationId, started }, "move here: moved, and the turn its runner refused was not carried on");
    }
};
