import { isNeedId } from "@intentic/sandbox-contract/schemas/needs";
import type { RerouteTurn, StopResult, StopTurn } from "@intentic/sandbox-contract/schemas/providers/plan-limits";
import { expectTurn, expectWords, type LiveRun, liveRunOf } from "../../../conversations/actor/conversation-holdings.js";
import { holdOf, type QueuedItem, queueView, waitingOf } from "../../../conversations/actor/conversation-queue.js";
import type { Services } from "../../../composition.js";
import { opt } from "../../../opt.js";
import type { Said, TurnStarter } from "../../../seams/turn-starter.js";
import { cutTurnOnPick } from "../../../conversations/registry/pick/standing-pick.js";
import { createAdmission } from "./turn-admission.js";
import { type Admitted, CarriedWords, wordsSaid } from "./unsent/carried-words.js";
import { applyForwardedAsk, applyReply, steerComposed, withSecretsKept } from "./turn-interactions.js";
import { conversationRun } from "./conversation-run.js";
import { fireHeldResume, startConversationTurn } from "./turn-resume.js";
import { routeTurn } from "./turn-routing.js";
import { startTurnRun } from "./turn-runs.js";
import { turnPulseOf } from "./turn-pulse.js";
import { checkpointWorktree } from "../../checkpoints/checkpoint-worktree.js";
import { estimateSessionTrim } from "../../providers/limit-handoff.js";
import { nextMessageForParent } from "./next-message.js";

// The turn engine behind the TurnStarter port: every door a subsystem starts or drives a turn through, over one turn
// body. Composition binds the body to streamAgent; a suite binds its own, and gets the real run, journal and card logic.

// Whether a stop that names its turn names the live one: by the run's id, or by a message the run carries, which one
// already called back no longer draws.
const names = (target: Exclude<StopTurn, { readonly live: true }>, live: LiveRun | undefined, admitted: Admitted): boolean => {
    if (live === undefined) {
        return false;
    }
    return "run" in target
        ? live.id === target.run
        : live.rows.some((row) => row.messageId === target.messageId) || admitted.carries(target.conversationId, live)?.includes(target.messageId) === true;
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

// Calls the run back where nothing of it has left for its provider and its words are a person's, which the queue can take
// again; the ids of those messages, or undefined for a turn that can only be stopped.
const calledBack = (admitted: Admitted, conversationId: string, live: LiveRun | undefined): readonly string[] | undefined => {
    const messages = live === undefined ? undefined : admitted.carries(conversationId, live);
    return messages !== undefined && live?.departure?.callBack() === true ? messages : undefined;
};

// Hard-cancels the live turn, marks it stopped before the unwind, and joins the unwind, so a stop truly frees the lock.
// A stop naming a turn that is not the live one cancels nothing: it was pressed at one that has ended, or not begun.
// Each stop is one line, with what it named and how far the turn had got; the request id on the line says who pressed.
// One that comes before anything of the turn was sent calls it back whole, its messages in the queue again.
const stopTurn = async (
    daemon: Pick<Services, "conversations" | "logger">,
    admitted: Admitted,
    target: StopTurn,
): Promise<StopResult> => {
    const { conversations } = daemon;
    const { conversationId } = target;
    const live = liveRunOf(conversations, conversationId);
    const said = { conversationId, ...namedBy(target), ...opt("run", live?.id), phase: phaseOf(conversationId, live) };
    if (!("live" in target) && !names(target, live, admitted)) {
        daemon.logger.info(said, "turn stop requested: it named no live turn, so nothing was stopped");
        return { stopped: false, ...opt("running", live?.id) };
    }
    const messages = calledBack(admitted, conversationId, live);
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
    conversations.send(conversationId, { kind: "stop", ending: messages === undefined ? "stopped" : "unsent" });
    await live?.waitUntilFinished();
    const how = messages === undefined ? "the turn stopped" : "the turn was called back before anything of it was sent";
    daemon.logger.info({ ...said, unwoundMs: Date.now() - askedAt }, `turn stop requested: ${how}`);
    return messages === undefined ? { stopped: true } : { stopped: true, unsent: { messages: [...messages], queue: queueView(await admitted.returned(conversationId)) } };
};

// Moves a turn nothing of which has left yet: called back, its messages pointed at who `routing` names, and let go at once
// as a turn of their own. The card reads as a turn on its way throughout. Undefined once its request has left, or when
// it is not the live run: a stop would then end a turn already paid for. The pick stands either way (standing-pick.ts),
// on the card before the turn comes off it and for the words waiting behind, so one refused here is the next turn's.
const rerouteTurn = async (daemon: Services, admission: ReturnType<typeof createAdmission>, { conversationId, run, routing }: RerouteTurn): Promise<string | undefined> => {
    const { agent, harness, model, effort, account } = routing;
    await daemon.agents.pick(conversationId, { agent, harness, model, effort, account }, Date.now());
    daemon.conversations.send(conversationId, { kind: "queue-rerouted", routing });
    const live = liveRunOf(daemon.conversations, conversationId);
    if (live?.id !== run || live.departure?.here !== true || admission.carries(conversationId, live) === undefined) {
        return undefined;
    }
    const waited = expectTurn(daemon.conversations, conversationId, "rerouted");
    try {
        const { unsent } = await stopTurn(daemon, admission, { conversationId, run });
        return unsent === undefined ? undefined : (await admission.release({ conversationId, routing, ids: unsent.messages })).run;
    } finally {
        waited();
    }
};

// Words said to a conversation are a turn on its way from the call: handed to a live turn on another machine they take a
// round trip, and a turn that ended meanwhile, taking none of them, showed its ending until they opened the next. An
// auto-land's clash went back to its agent that way, its card in Attention offering Resolve for the two seconds. None for
// a send booked for later, nor for words that open a conversation, which has no card yet.
const wordsComing = ({ conversations, agents }: Pick<Services, "conversations" | "agents">, { turn, voice }: Said): (() => void) | undefined =>
    turn.sendAt !== undefined || turn.sendAfter !== undefined || agents.entry(turn.conversationId) === undefined
        ? undefined
        : expectWords(conversations, turn.conversationId, "words", voice);

// `services` is read per call, since the port is composed into the very object it reads. Every turn is routed as it comes
// in, by the one preamble (routeTurn): its role or run role has the chance to name provider, model and knobs, then
// provider and loop are named once, never defaulted again downstream. A turn that names its model or provider keeps it, so
// one that walked its own ladder (an automation's fire, a runner's dispatched turn) is not re-pinned.
export const turnDoors = (services: () => Services, body: TurnStarter["stream"]): TurnStarter => {
    // The boot pass alone counts attempts: its re-run of a turn the restart cut names what that turn ran on, by its own copy.
    const start: TurnStarter["start"] = (turn, options) =>
        startConversationTurn(services(), body, options?.attempts === undefined ? turn : cutTurnOnPick(turn, services().agents.entry(turn.conversationId)?.pick), options);
    const carried = new CarriedWords();
    const admission = createAdmission(services, start, carried);
    return {
        start,
        resume: (conversationId, routing, pressed) => fireHeldResume(services(), conversationId, routing, pressed),
        run: (sent, options) => {
            const daemon = services();
            const run = startTurnRun(daemon, body, sent, {
                ...conversationRun(daemon, sent, options),
                journalled: options?.journalled === true,
                logged: options?.logged === true,
            });
            if (run === "archived") {
                daemon.logger.info({ conversationId: sent.conversationId }, "run not started: the conversation is archived, and only a person reopens it");
            }
            return run;
        },
        async *stream (turn, signal) {
            const routed = await routeTurn(services(), turn);
            // A runner's turn: the sandbox that sent it chose its loop by the sign-ins both of them run on (conversation-run.ts).
            yield* body(routed, signal);
        },
        estimateTrim: async (params) => await estimateSessionTrim(services(), params),
        nextMessage: async (ask) => await nextMessageForParent(services(), ask),
        checkpoint: async (conversationId, repos, title) => await checkpointWorktree(services(), conversationId, repos, title),
        steer: async (conversationId, steer) => {
            const daemon = services();
            const live = liveRunOf(daemon.conversations, conversationId);
            const steered = await steerComposed(daemon, conversationId, steer);
            if (steered === true && live !== undefined) {
                carried.saidInto(conversationId, live, wordsSaid(daemon, conversationId, steer));
            }
            return steered;
        },
        // A person's answer to a gate's ask comes through their own door (agent.routes.ts), never from a link: except on a
        // runner, whose gates' asks are answered at its parent and forwarded here with whoever answered.
        reply: async (reply, caller) => {
            const daemon = services();
            if (isNeedId(reply.requestId)) {
                return daemon.runnerParent.current === undefined ? "missing" : await applyForwardedAsk(daemon, reply, caller);
            }
            return applyReply(daemon, await withSecretsKept(daemon, daemon.cards.conversationOf(reply.requestId), reply), caller);
        },
        stop: (target) => stopTurn(services(), admission, target),
        reroute: (move) => rerouteTurn(services(), admission, move),
        // A person's message, one at a time per conversation.
        ...admission,
        // A runner's own wake goes to the parent that owns the conversation, which dispatches its turn (runners/ownership/wake.ts).
        say: async (said, where) => {
            const waited = wordsComing(services(), said);
            try {
                const answer = (where === "here" ? undefined : await services().runnerParent.current?.wake?.(said)) ?? (await admission.say(said));
                // Its sender lets go of its copy at this answer (another sandbox's task, a channel's message, an automation's
                // wake), so whatever became of the words is on disk before it is given. Where the disk refuses, words that wait
                // or were taken in are here all the same and still being written; one that opened a turn was refused above.
                await services().conversations.flushed().catch(() => undefined);
                return answer;
            } finally {
                waited?.();
            }
        },
    };
};

// Whose words of these let the turn go soonest: a person's pass every hold the sandbox's wait behind, an agent's a cancel.
const speaksFirst = (items: readonly QueuedItem[]): QueuedItem["voice"] | undefined =>
    (["person", "agent", "sandbox"] as const).find((voice) => items.some((item) => item.voice === voice));

/**
 * A turn ending is when what waited behind it goes, whoever queued it: drained on `run.settled`, which the settle's own
 * broadcast goes out well ahead of, so words waiting in a queue nothing holds were drawn behind the ending they were
 * about to answer (Finished, or Attention after a failure) until their turn began. They are a turn on its way from the
 * settle (conversation-holdings.ts) until the drain has let them go or found them held, and so are words that join while
 * the ended turn still unwinds, which the same drain lets go.
 */
export const drainBehindTurns = (
    services: Pick<Services, "conversations" | "events"> & { readonly turns: Pick<Services["turns"], "drain"> },
): void => {
    const behind = new Map<string, () => void>();
    services.conversations.observe((conversationId, event, before, after) => {
        const ended = (event.kind === "settle" && before.phase.kind === "running") || (event.kind === "queue-joined" && after.phase.kind === "closing");
        const voice = ended && holdOf(after.queue) === undefined ? speaksFirst(waitingOf(after.queue)) : undefined;
        if (voice !== undefined) {
            // The earlier mark goes only once this one stands, or giving it back would tell the card its ending between them.
            const earlier = behind.get(conversationId);
            behind.set(conversationId, expectWords(services.conversations, conversationId, "queued", voice));
            earlier?.();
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
