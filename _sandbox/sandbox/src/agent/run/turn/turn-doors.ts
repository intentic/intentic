import { isNeedId } from "@intentic/sandbox-contract/schemas/needs";
import type { StopResult, StopTurn } from "@intentic/sandbox-contract/schemas/providers/plan-limits";
import { expectTurn, type LiveRun, liveRunOf } from "../../../conversations/actor/conversation-holdings.js";
import { holdOf, waitingOf } from "../../../conversations/actor/conversation-queue.js";
import type { Services } from "../../../composition.js";
import { opt } from "../../../opt.js";
import { credentialsTravel } from "../../../runners/runner-scheduler.js";
import type { TurnStarter } from "../../../seams/turn-starter.js";
import { cutTurnOnPick } from "../../../conversations/registry/pick/standing-pick.js";
import { createAdmission } from "./turn-admission.js";
import { applyReply, steerComposed } from "./turn-interactions.js";
import { conversationRun } from "./conversation-run.js";
import { fireHeldResume, startConversationTurn } from "./turn-resume.js";
import { withSignedInLoop } from "../decide/signed-in-loop.js";
import { routeTurn } from "./turn-routing.js";
import { startTurnRun } from "./turn-runs.js";
import { turnPulseOf } from "./turn-pulse.js";

// The turn engine behind the TurnStarter port: every door a subsystem starts or drives a turn through, over one turn
// body. Composition binds the body to streamAgent; a suite binds its own, and gets the real run, journal and card logic.

// Whether a stop that names its turn names the live one: by the run's id, or by a message the run carries.
const names = (target: Exclude<StopTurn, { readonly live: true }>, live: LiveRun | undefined): boolean => {
    if (live === undefined) {
        return false;
    }
    return "run" in target ? live.id === target.run : live.rows.some((row) => row.messageId === target.messageId);
};

// What a stop named: the run by id, a message the run carries, or whatever is live (a caller that cannot name one).
const namedBy = (target: StopTurn): Record<string, string> => {
    if ("live" in target) {
        return { named: "live" };
    }
    return "run" in target ? { named: "run", namedRun: target.run } : { named: "message", namedMessage: target.messageId };
};

// How far the live run had got when the stop came: no run at all, a run still setting up (worktree, preflight) whose
// runtime has not started, or a runtime running. A stop pressed before the turn was acknowledged left no line at all.
const phaseOf = (conversationId: string, live: LiveRun | undefined): string => {
    if (live === undefined) {
        return "no-run";
    }
    const pulse = turnPulseOf(conversationId);
    return pulse?.run === live.id && pulse.endedAt === undefined ? "running" : "setting-up";
};

// Hard-cancels the live turn, marks it stopped before the unwind, and joins the unwind, so a stop truly frees the lock.
// A stop naming a turn that is not the live one cancels nothing: it was pressed at one that has ended, or not begun.
// Each stop is one line, with what it named and how far the turn had got; the request id on the line says who pressed.
const stopTurn = async (
    daemon: Pick<Services, "conversations" | "logger">,
    target: StopTurn,
): Promise<StopResult> => {
    const { conversations } = daemon;
    const { conversationId } = target;
    const live = liveRunOf(conversations, conversationId);
    const said = { conversationId, ...namedBy(target), ...opt("run", live?.id), phase: phaseOf(conversationId, live) };
    if (!("live" in target) && !names(target, live)) {
        daemon.logger.info(said, "turn stop requested: it named no live turn, so nothing was stopped");
        return { stopped: false, ...opt("running", live?.id) };
    }
    // Both, since a turn still deciding what it runs on has lent the actor no abort yet: told only of the actor's, a stop
    // pressed right after the send cancelled nothing, waited the whole turn out and answered that it had stopped it.
    live?.cancel?.();
    const stopped = conversations.abort(conversationId);
    // A run can look gone while its pump still finishes cleanup; joining it avoids a race.
    if (!stopped && live === undefined) {
        daemon.logger.info(said, "turn stop requested: no turn was running, so nothing was stopped");
        return { stopped: false };
    }
    const askedAt = Date.now();
    conversations.send(conversationId, { kind: "stop", ending: "stopped" });
    await live?.waitUntilFinished();
    daemon.logger.info({ ...said, unwoundMs: Date.now() - askedAt }, "turn stop requested: the turn stopped");
    return { stopped: true };
};

// `services` is read per call, since the port is composed into the very object it reads. Every turn is routed as it comes
// in, by the one preamble (routeTurn): its role or run role has the chance to name provider, model and knobs, then
// provider and loop are named once, never defaulted again downstream. A turn that names its model or provider keeps it, so
// one that walked its own ladder (an automation's fire, a runner's dispatched turn) is not re-pinned.
export const turnDoors = (services: () => Services, body: TurnStarter["stream"]): TurnStarter => {
    // The boot pass alone counts attempts: its re-run of a turn the restart cut names what that turn ran on, by its own copy.
    const start: TurnStarter["start"] = (turn, options) =>
        startConversationTurn(services(), body, options?.attempts === undefined ? turn : cutTurnOnPick(turn, services().agents.entry(turn.conversationId)?.pick), options);
    const admission = createAdmission(services, start);
    return {
        start,
        resume: (conversationId, routing) => fireHeldResume(services(), conversationId, routing),
        run: (sent, options) => {
            const daemon = services();
            const run = startTurnRun(daemon, body, sent, { ...conversationRun(daemon, sent, options), journalled: options?.journalled === true });
            if (run === "archived") {
                daemon.logger.info({ conversationId: sent.conversationId }, "run not started: the conversation is archived, and only a person reopens it");
            }
            return run;
        },
        async *stream (turn, signal) {
            const routed = await routeTurn(services(), turn);
            // A runner's turn whose credential came with it needs no sign-in here; any other runs on one of this machine's.
            yield* body(credentialsTravel(routed.agent, routed.harness) ? routed : await withSignedInLoop(services(), routed), signal);
        },
        steer: (conversationId, steer) => steerComposed(services(), conversationId, steer),
        // A person's answer to a gate's ask comes through their own door (agent.routes.ts), never from a runner or a link.
        reply: async (reply) => (isNeedId(reply.requestId) ? "missing" : applyReply(services(), reply)),
        stop: (target) => stopTurn(services(), target),
        // A person's message, one at a time per conversation.
        ...admission,
        // A runner's own wake goes to the parent that owns the conversation, which dispatches its turn (runners/ownership/wake.ts).
        say: async (said) => (await services().runnerParent.current?.wake?.(said)) ?? (await admission.say(said)),
    };
};

/**
 * A turn ending is when what waited behind it goes, whoever queued it: drained on `run.settled`, which the settle's own
 * broadcast goes out well ahead of, so words waiting in a queue nothing holds were drawn behind the ending they were
 * about to answer (Finished, or Attention after a failure) until their turn began. They are a turn on its way from the
 * settle (conversation-holdings.ts) until the drain has let them go or found them held.
 */
export const drainBehindTurns = (
    services: Pick<Services, "conversations" | "events"> & { readonly turns: Pick<Services["turns"], "drain"> },
): void => {
    const behind = new Map<string, () => void>();
    services.conversations.observe((conversationId, event, before, after) => {
        if (event.kind === "settle" && before.phase.kind === "running" && holdOf(after.queue) === undefined && waitingOf(after.queue).length > 0) {
            behind.get(conversationId)?.();
            behind.set(conversationId, expectTurn(services.conversations, conversationId, "queued"));
        }
        // A rewind holds the conversation with no run whose end would let go what was said meanwhile.
        if (event.kind === "rewind-released") {
            void services.turns.drain(conversationId);
        }
    });
    services.events.subscribe("run.settled", ({ conversationId }) => {
        const waited = behind.get(conversationId);
        behind.delete(conversationId);
        void services.turns.drain(conversationId).finally(() => waited?.());
    });
};
