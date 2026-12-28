import type { TranscriptRow } from "@intentic/sandbox-contract/events/transcript";
import { newRowId } from "@intentic/sandbox-contract/ids/row-ids";
import { errorMessage } from "@intentic/base/errors";
import type { Logger } from "pino";
import { isSpawnedChild } from "../agent/subagents/children.js";
import type { Services } from "../composition.js";
import { conversationProfile, type PersistedAgent, worktreeOf } from "../conversations/registry/agents-store.js";
import { carryTurnTaint } from "../guard/turn-taint.js";
import { opt } from "../opt.js";
import { keptRemoteJobs } from "../runners/live/remote-halt.js";
import { type MovedBy, moveConversationHere, moveHereDeps } from "../runners/move/move-here.js";
import type { DomainEventMap } from "../seams/domain-events.js";
import type { TurnStarter } from "../seams/turn-starter.js";

/* AN AGENT ASKING TO COME OFF ITS RUNNER (2026-12-28). A turn on a runner that needed something only this sandbox has (the
   owner's computers, its settings) could only say so and stop, and its person went looking for Move here in the chat's
   menu. Its agent asks by itself now (`manage agents.moveHere id=self`, through runner-fleet.routes.ts). A conversation
   comes off its runner only while no turn holds it, so the ask is booked on its placement and done as its turn settles:
   the work comes here, and a turn starts that goes on with it.
   A person's stop drops the ask, since what follows it is theirs to say. A turn that failed keeps it: that turn has a way
   on of its own, and the next one to end takes the conversation along. */

const ASKED_MOVE_SOURCE = "asked-move";

/** What an ask to come off a runner answers the turn that made it. */
export type MoveBooked = { readonly ok: true; readonly message: string } | { readonly ok: false; readonly message: string };

/**
 * Books a runner conversation's own ask to move here, done once its turn ends; refused where that could not work.
 * `source` is what first brought outside content into the turn that asks.
 */
export const askOffRunner = async (
    services: Pick<Services, "agents" | "conversations">,
    conversationId: string,
    { why, source }: { readonly why: string; readonly source?: string | undefined },
    now: number,
): Promise<MoveBooked> => {
    const placement = worktreeOf(services.agents.entry(conversationId));
    if (placement?.runner === undefined) {
        return { ok: false, message: "This conversation already runs in the sandbox." };
    }
    if (placement.parent !== undefined || isSpawnedChild(services.conversations, conversationId)) {
        return { ok: false, message: `This is a subagent, which its parent moves: say in your report what needs the sandbox. The parent runs \`manage agents.moveHere id=${conversationId} --why "..."\`.` };
    }
    if (keptRemoteJobs(services, conversationId) > 0) {
        return { ok: false, message: "A server you kept running is still up on this runner, and moving would leave it without controls: stop it, then ask again." };
    }
    await services.agents.askOffRunner(conversationId, { at: now, why, ...opt("source", source) });
    const jobs = (services.conversations.state(conversationId)?.runnerJobs ?? []).filter(({ endedAt }) => endedAt === undefined).length;
    const stopped = jobs === 0 ? "" : ` Its background commands still running here (${jobs}) are stopped then.`;
    return {
        ok: true,
        message: `Booked. When this turn ends, this conversation moves to the sandbox with its checkout, and goes on there by itself in a new session that starts from its record.${stopped}`,
    };
};

/** What the reaction reads and does, as plain doors over the daemon's services (askedMoveDeps). */
export interface AskedMoveDeps {
    readonly entryOf: (conversationId: string) => PersistedAgent | undefined;
    readonly running: (conversationId: string) => boolean;
    // Whether words wait for its next turn: they go by themselves once nothing holds the conversation (turn-doors.ts).
    readonly wordsWait: (conversationId: string) => boolean;
    readonly move: (conversationId: string, by: MovedBy) => Promise<unknown>;
    readonly drop: (conversationId: string) => Promise<unknown>;
    readonly start: TurnStarter["start"];
    readonly carryTaint: typeof carryTurnTaint;
    readonly note: (conversationId: string, row: TranscriptRow) => Promise<void>;
    readonly logger: Pick<Logger, "info" | "warn">;
}

const askedMoveDeps = (services: Services): AskedMoveDeps => ({
    entryOf: (conversationId) => services.agents.entry(conversationId),
    running: (conversationId) => services.conversations.running(conversationId),
    wordsWait: (conversationId) => services.conversations.queued(conversationId).items.length > 0,
    move: (conversationId, by) => moveConversationHere(moveHereDeps(services), conversationId, by),
    drop: (conversationId) => services.agents.askOffRunner(conversationId, undefined),
    start: (turn, options) => services.turns.start(turn, options),
    carryTaint: carryTurnTaint,
    note: (conversationId, row) => services.transcripts.append({ id: conversationId }, [row]),
    logger: services.logger,
});

// The turn each conversation was last told of a refused move in: one that asks again in that very turn and is refused again
// is not told a second time by another turn, so the two never go round. In memory: a restart lets it be told once more.
const toldRefused = new Map<string, string>();

// A refusal as one clause: some end on a full stop of their own.
const clause = (error: unknown): string => errorMessage(error).replace(/\.$/u, "");

/** One settled turn: where its conversation asked to come off its runner, it is moved, and goes on here. */
export const onAskedMoveSettled = async (deps: AskedMoveDeps, settled: Pick<DomainEventMap["run.settled"], "conversationId" | "run" | "failure" | "stopped" | "rerun">): Promise<void> => {
    const { conversationId, run } = settled;
    const entry = deps.entryOf(conversationId);
    const placement = worktreeOf(entry);
    const { leaving, runner } = placement ?? {};
    if (entry === undefined || leaving === undefined || runner === undefined) {
        return;
    }
    if (settled.stopped === true) {
        await deps.drop(conversationId);
        return;
    }
    if (settled.failure !== undefined || settled.rerun !== undefined || entry.archivedAt !== undefined || deps.running(conversationId)) {
        return;
    }
    const goOn = async (prompt: string) => {
        if (leaving.source !== undefined) {
            deps.carryTaint(conversationId, leaving.source);
        }
        return await deps.start({ ...conversationProfile(entry), conversationId, prompt, speaker: { kind: "sandbox", source: ASKED_MOVE_SOURCE } });
    };
    try {
        await deps.move(conversationId, { kind: "ownAgent", why: leaving.why });
    } catch (error) {
        if (deps.running(conversationId)) {
            // A turn took it first: the one that ends next takes it along.
            return;
        }
        await deps.drop(conversationId);
        const refused = clause(error);
        deps.logger.warn({ conversationId, runner, refused }, "asked move: the conversation stays on its runner");
        if (toldRefused.get(conversationId) === run) {
            toldRefused.delete(conversationId);
            await deps.note(conversationId, {
                role: "notice",
                text: `This chat asked to move here from the runner "${runner}" and could not: ${refused}.`,
                rowId: newRowId(),
                agentNotice: { level: "warning", source: ASKED_MOVE_SOURCE },
            });
            return;
        }
        const started = await goOn(`The move to the sandbox this conversation asked for did not happen: ${refused}. It still runs on the runner "${runner}".`);
        if (typeof started === "object") {
            toldRefused.set(conversationId, started.id);
        }
        return;
    }
    toldRefused.delete(conversationId);
    if (deps.wordsWait(conversationId)) {
        return;
    }
    const started = await goOn(
        `This conversation has moved off the runner "${runner}" and now runs in the sandbox itself, as it asked: ${leaving.why}\n\nIts checkout came along. This session is new and starts from the conversation's record. Carry on with what the move was for.`,
    );
    if (typeof started !== "object") {
        deps.logger.info({ conversationId, started }, "asked move: moved here, and something else has its next turn");
    }
};

/** Subscribes the reaction; bootstrap/boot-schedulers.ts calls it once. */
export const moveAsAsked = (services: Services): (() => void) => {
    const deps = askedMoveDeps(services);
    return services.events.subscribe("run.settled", (settled) =>
        onAskedMoveSettled(deps, settled).catch((cause: unknown) =>
            deps.logger.warn({ err: cause, conversationId: settled.conversationId }, "asked move: the conversation could not be moved off its runner"),
        ),
    );
};
