import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import { endsTurn } from "@intentic/sandbox-contract/policy/failure-codes";
import type { AgentTurn } from "@intentic/sandbox-contract/schemas/agent";
import { onRerunGone } from "../agent/run/turn/holds/rerun-gone.js";
import { sumUsage, type UsageFrame } from "../agent/run/turn/turn-usage.js";
import type { Services } from "../composition.js";
import { type LiveRun, liveRunOf } from "../conversations/actor/conversation-holdings.js";

// ONE ROUND OF A LOOP IS ONE TURN SEEN TO ITS END, however often the sandbox has to send it. A turn that stops on a wall
// (a spent allowance, an outage, a lapsed sign-in, a stop its ladder retries) is held and goes again by itself, as any
// conversation's does. The loop used to take the stop for the round's end and start the next one at once, against the
// same wall: three rounds in a few seconds, each having changed nothing, and the loop ended as stalled.

export interface IterationOutcome {
    readonly report: string;
    readonly usage: UsageFrame | undefined;
    readonly sessionId: string | undefined;
    readonly failure: string | undefined;
}

// Whether a failure leaves the turn held for another go: one the sandbox booked itself, or a spent allowance, which waits
// for a person's press where the owner's answer to it is to wait.
const goesAgain = (event: Extract<AgentEvent, { kind: "error" }>): boolean => event.autoResume === "scheduled" || event.code === "rate_limit";

// A run followed to its end through the detached pump a composer's turn uses, so /agent/attach can watch it, reduced to
// what the loop needs.
const follow = async (run: Pick<LiveRun, "frames">): Promise<IterationOutcome & { readonly again: boolean }> => {
    const report: string[] = [];
    let usage: UsageFrame | undefined;
    let sessionId: string | undefined;
    let failure: string | undefined;
    let again = false;
    for await (const event of run.frames()) {
        if (event.kind === "delta") {
            report.push(event.text);
        }
        if (event.kind === "usage") {
            usage = sumUsage(usage, event);
        }
        if (event.kind === "session") {
            sessionId = event.sessionId;
        }
        if (event.kind === "error" && endsTurn(event.code)) {
            failure = event.message;
            again = goesAgain(event);
        }
    }
    return { report: report.join(""), usage, sessionId, failure, again };
};

// The run that carries the held turn on: its re-run, or the turn a person sent in its place. Undefined once nothing will
// run it, or the loop was stopped.
const nextRun = (conversations: Services["conversations"], conversationId: string, stop: AbortSignal): Promise<LiveRun | undefined> => {
    const { promise, resolve } = Promise.withResolvers<LiveRun | undefined>();
    let waiting = true;
    const end = (run?: LiveRun): void => {
        waiting = false;
        resolve(run);
    };
    const look = (): void => {
        const run = waiting ? liveRunOf(conversations, conversationId) : undefined;
        if (run !== undefined) {
            end(run);
        }
    };
    const stopped = (): void => end();
    stop.addEventListener("abort", stopped, { once: true });
    // A run is held as its claim is answered, a moment after the event that claimed the conversation.
    const unobserve = conversations.observe((id) => {
        if (id === conversationId) {
            queueMicrotask(look);
        }
    });
    onRerunGone(conversations, conversationId, () => waiting, stopped);
    look();
    return promise.finally(() => {
        unobserve();
        stop.removeEventListener("abort", stopped);
    });
};

/**
 * Runs one round's turn to its end, the re-runs of a held one included; `archived` when the conversation was filed away
 * between iterations, which only a person reopens. A turn already running on the conversation (a hand-sent message, a
 * re-run a restart brought back) is followed as this round's rather than raced.
 */
export const runIteration = async (
    services: Pick<Services, "conversations" | "logger" | "turns">,
    turn: AgentTurn & { conversationId: string },
    continuing: boolean,
    stop: AbortSignal,
): Promise<IterationOutcome | "archived"> => {
    const { conversationId } = turn;
    await services.conversations.untilLetGo(conversationId);
    const started = services.turns.run(turn, continuing ? { continuing } : undefined);
    if (started === "archived") {
        return started;
    }
    const run = started === "busy" ? liveRunOf(services.conversations, conversationId) : started;
    if (run === undefined) {
        services.logger.warn({ conversationId }, "loop iteration: the conversation is taken, by no turn");
        return { report: "", usage: undefined, sessionId: undefined, failure: "A turn was already running on this conversation." };
    }
    let { again, ...outcome } = await follow(run);
    while (again && !stop.aborted) {
        const next = await nextRun(services.conversations, conversationId, stop);
        if (next === undefined) {
            break;
        }
        const { usage, sessionId } = outcome;
        ({ again, ...outcome } = await follow(next));
        outcome = { ...outcome, usage: sumUsage(usage, outcome.usage), sessionId: outcome.sessionId ?? sessionId };
    }
    // Stopped while it waited: the round has nothing in flight to finish, so what was booked goes with the loop.
    if (again && stop.aborted && services.conversations.state(conversationId)?.resume.held?.fired === false) {
        services.conversations.send(conversationId, { kind: "resume-dropped", cancelled: true });
    }
    return outcome;
};
