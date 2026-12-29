import { refuseDeleting } from "../../conversations/agent-lookups.js";
import { withOpeningSeal } from "../../conversations/seal/seal-birth.js";
import type { AgentReply } from "@intentic/sandbox-contract/schemas/providers/plan-limits";
import { agentContract } from "@intentic/sandbox-contract/contracts/agent.contract";
import { type AgentRunSchema, type ConversationQueue, DEFAULT_PROVIDER, type FreshOf, type MessageReceipt } from "@intentic/sandbox-contract/schemas/agent";
import { noticeCode } from "@intentic/sandbox-contract/events/sandbox-notice";
import { providerLabel } from "@intentic/sandbox-contract/models/agent-catalog";
import { CONTINUE_MOVED_ON } from "@intentic/sandbox-contract/models/board/chat-situation";
import { offerOf } from "@intentic/sandbox-contract/schemas/chat-state";
import { speakerVoice } from "@intentic/sandbox-contract/schemas/speaker";
import { type AuditNote, noteAudit } from "../../audit/audit-http.js";
import { implement, ORPCError } from "@orpc/server";
import type { z } from "zod";
import { routeChat } from "../prompt/chat-router.js";
import type { Services } from "../../composition.js";
import { contextAs, type OrpcContext } from "../../app-env.js";
import { resolveWithin } from "../../workspace/files/workspace-files-paths.js";
import { type QueueChange, queueView } from "../../conversations/actor/conversation-queue.js";
import { rewindConversation } from "../checkpoints/rewind.js";
import { commandListOf, commandsOf } from "../providers/agent-commands.js";
import { type AccountSwitch, switchAccount } from "../providers/accounts/switch-account.js";
import { personActor } from "../../auth/actor.js";
import { holderOf } from "../../auth/connections.js";
import { runAsOf } from "../../auth/principal.js";
import { operatorHere } from "../../auth/operator.js";
import { speakerOf, spokenBy } from "../../seams/turn-speaker.js";
import { recordIfExtensionOpens } from "../../extensions/runtime/extension-conversations.js";
import { type AgentDoorCaller, callerAtAgentDoor } from "../../extensions/backend/caller-assertion.js";
import { extensionRunRouting } from "../../extensions/runtime/extension-run-routing.js";
import { onStandingPick } from "../../conversations/registry/pick/standing-pick.js";
import { memberRefusal } from "@intentic/sandbox-contract/protocol/member-reach";
import { liveRunOf, turnRunOf } from "../../conversations/actor/conversation-holdings.js";
import { runToAttach } from "./next-run.js";
import { provenanceOf, refuseUnlessVisible } from "../../auth/fleet-scope.js";
import { assistantsOf, refuseUnlessReachable } from "../../roles/role-reach.js";
import { opt } from "../../opt.js";
import { remoteRequestOf, replyOnRunner } from "../../runners/runner-requests.js";
import { nextMessageOffer } from "../run/turn/next-message.js";
import { applyReply, askOf, withSecretsKept } from "../run/turn/turn-interactions.js";
import { carryOnTurn } from "../run/turn/turn-resume.js";
import { freshRefusal } from "../context/fresh-session.js";
import { refuseFromBranch, withBranchFolder } from "./branch-start.js";
import { questionDrafts } from "../../conversations/drafts/question-drafts.js";
import { answeredAfterDraft, draftOwnerOf } from "../../conversations/drafts/composer-drafts.js";
import { takePart } from "../../conversations/people/take-part.js";
import { type HomeOpening, homeOpening, refuseUnlessHome } from "../../conversations/home/home-conversation.js";
import { refuseUnlessTheirsToStop, stopRefusal } from "../../conversations/home/home-role.js";
import { steeredBy } from "../context/speaker-note.js";

// What the audit trail keeps of an answer to a card: which card, what kind, and for a permission the decision itself.
const replyNote = (input: AgentReply): AuditNote => ({
    target: input.requestId,
    details: input.kind === "permission" ? { kind: input.kind, decision: input.decision } : { kind: input.kind },
});

// A fresh session reads its origin's work, so a caller who may not see that conversation may not start from it; asked
// first, so a refusal's words say nothing of a conversation the caller cannot see. Here at the door, ahead of the queue,
// so a scheduled send that opens one is refused now rather than at a moment nobody is watching.
const refuseFresh = (services: Services, context: OrpcContext, conversationId: string, freshOf: FreshOf | undefined): void => {
    const origin = freshOf === undefined ? undefined : services.agents.entry(freshOf.conversationId);
    if (origin !== undefined) {
        refuseUnlessVisible(context.actor.reach, provenanceOf(origin));
    }
    const refused = freshOf === undefined ? undefined : freshRefusal((id) => services.agents.entry(id), conversationId, freshOf);
    if (refused !== undefined) {
        throw new ORPCError("BAD_REQUEST", { message: refused });
    }
};

// What a conversation's opening turn latches from this door, refused first where it may not open: a fresh session on work
// the caller may not see, somebody else's home conversation (home-conversation.ts). The opening answer to whether its work
// lands by itself is a maintainer's alone, as `agents.autoLand` is, except that a home's is the route's own.
const openingOf = (
    services: Services,
    context: OrpcContext,
    conversationId: string,
    input: { readonly freshOf?: FreshOf | undefined; readonly isolated?: boolean | undefined; readonly conversationAutoLand?: boolean | undefined },
): HomeOpening => {
    refuseFresh(services, context, conversationId, input.freshOf);
    const home = homeOpening(services, context, { conversationId, isolated: input.isolated });
    const autoLand = home.conversationAutoLand ?? (operatorHere(services, context) ? input.conversationAutoLand : undefined);
    return { ...opt("home", home.home), ...opt("conversationAutoLand", autoLand) };
};

// A guest drives only its own conversations (auth/fleet-scope.ts); one the registry has never seen is nobody's yet, and
// becomes the caller's on its first turn.
const ownedBy = (services: Pick<Services, "agents">, context: OrpcContext, conversationId: string | undefined): void => {
    const entry = conversationId === undefined ? undefined : services.agents.entry(conversationId);
    if (entry !== undefined) {
        refuseUnlessVisible(context.actor.reach, provenanceOf(entry));
    }
};

// What a write into a conversation asks besides: a home-only member writes into their own home and nothing else
// (home-conversation.ts refuseUnlessHome). Reading a run, and answering a card, stay with `ownedBy`: the sessions their
// home started are theirs to watch, and a permission one of them waits on is their consent to give.
export const drivenBy = (services: Pick<Services, "agents" | "auth" | "conversations">, context: OrpcContext, conversationId: string): void => {
    ownedBy(services, context, conversationId);
    refuseUnlessHome(services, context, conversationId);
    refuseDeleting(services, [conversationId]);
};

// A change to waiting words asks as well that they are the caller's to stop once said (home-role.ts); no ids names every one.
const queueDrivenBy = (services: Services, context: OrpcContext, conversationId: string, ids: readonly string[] | undefined): void => {
    drivenBy(services, context, conversationId);
    for (const item of services.conversations.queued(conversationId).items) {
        if (ids === undefined || ids.includes(item.id)) {
            refuseUnlessTheirsToStop(context, item.speaker);
        }
    }
};

// Stops the turn where it is the caller's to stop. A stop holds what waits behind the turn for a press; what a guest could
// not have stopped goes on by itself.
const stopTheirs = async (services: Services, context: OrpcContext, input: Parameters<Services["turns"]["stop"]>[0]): ReturnType<Services["turns"]["stop"]> => {
    const live = liveRunOf(services.conversations, input.conversationId);
    if (live !== undefined) {
        refuseUnlessTheirsToStop(context, live.speaker);
    }
    const stopped = await services.turns.stop(input);
    const others = services.conversations.queued(input.conversationId).items.filter((item) => stopRefusal(context.actor.reach, item.speaker) !== undefined);
    if (stopped.stopped && others.length > 0) {
        void services.turns.release({ conversationId: input.conversationId, ids: others.map((item) => item.id) });
    }
    return stopped;
};

// What a move of who pays answers: the run it started, or why nothing moved.
const switchAnswer = (outcome: AccountSwitch): { readonly run?: string } => {
    if (outcome.kind === "unknown") {
        throw new ORPCError("NOT_FOUND", { message: "no conversation with that id" });
    }
    if (outcome.kind === "busy") {
        throw new ORPCError("CONFLICT", { message: "a turn is running in that conversation: move it once the turn ends" });
    }
    if (outcome.kind === "keyed") {
        throw new ORPCError("BAD_REQUEST", { message: "that conversation runs on an API key, which has no accounts: pick a model of the account's provider instead" });
    }
    if (outcome.kind === "elsewhere") {
        const owner = providerLabel(outcome.owner);
        throw new ORPCError("BAD_REQUEST", {
            message: `That account is ${owner}'s, and this conversation runs on ${providerLabel(outcome.runsOn)}: pick a ${owner} model and press Continue to move it there.`,
        });
    }
    return outcome.run === undefined ? {} : { run: outcome.run };
};

// (2026-11-26) Who a turn POST /agent starts is for, when an extension's backend asks on behalf of whoever pressed its
// button: the request's own caller, or the person a caller assertion the proxy minted for that extension names
// (extensions/backend/caller-assertion.ts), with their access as the roster has it now and this route's floor asked for
// them. A panel, an agent or a person's own bearer cannot present one; only the extension's token, beside it, can.
// (2026-12-14) Answered with what the assertion came to, which decides whether the routing the body names stands
// (extensions/runtime/extension-run-routing.ts).
export const actingContext = async (services: Services, context: OrpcContext): Promise<{ readonly context: OrpcContext; readonly acting: ActingAtDoor }> => {
    const acting = await callerAtAgentDoor(services, (name) => context.headers.get(name), (caller) => memberRefusal(caller, "POST", "/agent")?.error);
    if ("refused" in acting) {
        throw new ORPCError(acting.status === 401 ? "UNAUTHORIZED" : "FORBIDDEN", { message: acting.refused });
    }
    if (acting.kind !== "person") {
        return { context, acting };
    }
    return { context: contextAs(personActor(acting.caller), context), acting };
};
type ActingAtDoor = Exclude<AgentDoorCaller, { readonly refused: string }>;

// The first file handed over with an answer that names a path outside the workspace.
const escapingOf = (root: string, reply: AgentReply): string | undefined =>
    reply.kind !== "question"
        ? undefined
        : Object.values(reply.attachments ?? {})
              .flat()
              .find((rel) => resolveWithin(root, rel) === undefined);

/**
 * POST /agent: starts the turn detached, says the words into the running one, or queues them for the next; the answer says
 * which, with the run the message is in, and the turn keeps running regardless of this request. Also the door an agent put
 * on a problem an extension found starts through (extensions/problems/problems.routes.ts), as whoever that request is.
 */
export const sayAtAgentDoor = async (services: Services, received: OrpcContext, sent: z.output<typeof AgentRunSchema>): Promise<MessageReceipt> => {
    const { context, acting } = await actingContext(services, received);
    // An extension's own run (its token, nobody's press behind it) runs on its job's setup, whatever it named.
    const input = extensionRunRouting(services, (name) => context.headers.get(name), acting, sent);
    if (input.conversationId === undefined) {
        throw new ORPCError("BAD_REQUEST", { message: "conversationId required" });
    }
    const conversationId = input.conversationId;
    // Refused before the turn exists, so the words stay in the composer: an error frame instead would strand
    // them in a transcript whose turn never ran. Mentions get no such veto; they are guesses, not choices.
    const escaping = (input.attachments ?? []).find((rel) => resolveWithin(services.workspace.root, rel) === undefined);
    if (escaping !== undefined) {
        throw new ORPCError("BAD_REQUEST", { message: `invalid attachment path: ${escaping}` });
    }
    // The card has to work in the part of the workspace this caller holds, and a guest has to name one at all;
    // checked before anything is started. An unfenced caller pays no read for this.
    await refuseUnlessReachable(services, context.actor.reach, input.actsAs);
    drivenBy(services, context, conversationId);
    await refuseFromBranch(services, conversationId, input);
    const opening = await withOpeningSeal(services, context, conversationId, openingOf(services, context, conversationId, input), input.private);
    // Who is asking, from what the middleware verified on this request, never from the body.
    const speaker = speakerOf(context.actor);
    // An extension's backend opening a conversation hears its runs end (extension-conversations.ts), and the
    // conversation is latched as that extension's run of the job it named, which the board stacks by.
    const openedBy = await recordIfExtensionOpens(services, (name) => context.headers.get(name), conversationId);
    const extension = openedBy === undefined ? undefined : { id: openedBy, ...opt("job", input.job ?? input.runRole) };
    // A person's words reopen an archived conversation, here at their door; the engine refuses every archived one.
    await services.agents.clearArchived([conversationId]);
    // Push rides the run's own lifecycle, not this request, since a tab may be asleep.
    // A client composes only the land-conflict errand (the editor's own words); every other errand is the sandbox's,
    // so a request naming one would pass its sender's words off as the sandbox's. The opening answer to whether
    // work lands by itself is a maintainer's alone, as `agents.autoLand` is: a collaborator's work waits for a land.
    const { errand, continues, offer, carry, handoff, conversationAutoLand: _opening, draft, private: _private, ...asked } = withBranchFolder(input);
    // A Continue carries no words, so it skips the queue, which holds words: it starts the turn or is refused. One that
    // names the offer it takes goes only while the card still makes that offer.
    if (continues === true) {
        if (offer !== undefined && offer !== offerOf(services.agents.get(conversationId)?.chat, "continue")?.id) {
            throw new ORPCError("CONFLICT", { message: CONTINUE_MOVED_ON });
        }
        const started = await carryOnTurn(
            services,
            {
                ...onStandingPick({ ...asked, conversationId }, services.agents.entry(conversationId)),
                ...spokenBy(speaker),
                ...opt("areas", context.actor.reach.areas),
                ...opt("runAs", runAsOf(context.actor)),
            },
            { ...opt("carry", carry), ...opt("handoff", handoff) },
            true,
        );
        if (started === undefined) {
            throw new ORPCError("CONFLICT", { message: "a turn is already running in that conversation" });
        }
        return { delivered: "started", run: started.id };
    }
    const receipt = await services.turns.say({
        voice: speaker === undefined ? "person" : speakerVoice(speaker),
        turn: {
            ...asked,
            ...opening,
            ...opt("errand", errand === "land-conflict" ? errand : undefined),
            ...opt("extension", extension),
            conversationId,
            ...spokenBy(speaker),
            ...opt("areas", context.actor.reach.areas),
            ...opt("runAs", runAsOf(context.actor)),
        },
    });
    if ("invalid" in receipt) {
        throw new ORPCError("BAD_REQUEST", { message: receipt.invalid });
    }
    if ("why" in receipt) {
        throw new ORPCError("CONFLICT", { message: receipt.why });
    }
    return answeredAfterDraft(services, context, { conversationId, draft }, receipt);
};

export const createAgentRoutes = (services: Services) => {
    const i = implement(agentContract).$context<OrpcContext>();
    const own = (context: OrpcContext, conversationId: string | undefined): void => ownedBy(services, context, conversationId);
    const drive = (context: OrpcContext, conversationId: string): void => drivenBy(services, context, conversationId);
    // A change to a waiting message answered with the queue it left, or refused as the change found it.
    const queueAnswer = (conversationId: string, change: QueueChange): ConversationQueue => {
        if (change === "stale") {
            throw new ORPCError("PRECONDITION_FAILED", { message: "That message was changed since you read it: look again before changing it." });
        }
        if (change === "missing") {
            throw new ORPCError("NOT_FOUND", { message: "That message is no longer waiting: it has gone out, or somebody took it back." });
        }
        return queueView(services.conversations.queued(conversationId));
    };
    // The conversation a card belongs to: parked here, a gate's ask, or minted on a runner. Undefined when none knows it,
    // which the reply below reports as NOT_FOUND on its own.
    const answers = questionDrafts(services.conversations);
    const conversationOfRequest = async (requestId: string): Promise<string | undefined> =>
        services.cards.conversationOf(requestId) ?? remoteRequestOf(requestId)?.conversationId ?? (await askOf(services, requestId))?.conversationId;
    return {
        run: i.run.handler(({ input, context }) => sayAtAgentDoor(services, context, input)),
        // Re-runs a turn a spent allowance refused or a dead runtime cut short, with everything but who serves it,
        // renamed by the press. NOT_FOUND when nothing is held; never CONFLICT, since a running turn already cleared
        // the entry.
        resume: i.resume.handler(async ({ input, context }) => {
            drive(context, input.conversationId);
            // A person's press, which reopens an archived conversation at this door: the engine refuses every archived one.
            await services.agents.clearArchived([input.conversationId]);
            const run = await services.turns.resume(input.conversationId, input.routing, true);
            // A live turn already owns it (the resume pass's re-run, another window): the caller follows it, not re-sends.
            if (run === undefined && services.conversations.state(input.conversationId)?.phase.kind === "running") {
                throw new ORPCError("CONFLICT", { message: "a turn is already running in that conversation" });
            }
            if (run === undefined) {
                throw new ORPCError("NOT_FOUND", { message: "no held turn to run again for that conversation" });
            }
            return { run: run.id };
        }),
        // The one command that moves who pays (agent/providers/accounts/switch-account.ts); asked to `run`, a held turn re-runs there at once.
        switchAccount: i.switchAccount.handler(async ({ input, context }) => {
            drive(context, input.conversationId);
            return switchAnswer(await switchAccount(services, input));
        }),
        // A person's pick of how a held turn continues once its cache is cold (agent/providers/limit-handoff.ts).
        chooseHandoff: i.chooseHandoff.handler(async ({ input, context }) => {
            drive(context, input.conversationId);
            const taken = await services.conversations.send(input.conversationId, { kind: "handoff-chosen", handoff: input.handoff }).settled;
            if (!taken) {
                throw new ORPCError("NOT_FOUND", { message: "no turn a spent allowance holds there can continue that way" });
            }
            return { ok: true };
        }),
        nextMessage: i.nextMessage.handler(async ({ input, context }) => {
            own(context, input.conversationId);
            return opt("offer", await nextMessageOffer(services, input.conversationId));
        }),
        // Renders the run: its head, then every change as it lands, `end` when it settles.
        attach: i.attach.handler(async function* ({ input, context, signal }) {
            own(context, input.conversationId);
            const run = await runToAttach(services, input.conversationId, input.after, signal);
            if (run === undefined) {
                throw new ORPCError("NOT_FOUND", { message: "no live or recent turn for that conversation" });
            }
            const { head, entries, cut } = run.attach(
                () => new ORPCError("TIMEOUT", { message: "fell behind the run; attach again for its rows as they stand" }),
                signal,
            );
            // Registered like /events: a member removed, re-graded or re-fenced, or a control token revoked, stops
            // reading the run now, not at their next attach.
            const unregister = services.auth?.connections.register(holderOf(context.actor), () => cut(new ORPCError("FORBIDDEN", { message: "authorization revoked" })));
            try {
                yield head;
                for await (const entry of entries) {
                    yield entry;
                }
                yield { kind: "end" as const };
            } finally {
                unregister?.();
            }
        }),
        questionDraft: i.questionDraft.handler(async ({ input, context }) => {
            own(context, await conversationOfRequest(input.requestId));
            return answers.read(input.requestId, draftOwnerOf(context));
        }),
        writeQuestionDraft: i.writeQuestionDraft.handler(async ({ input, context }) => {
            own(context, await conversationOfRequest(input.requestId));
            return answers.write(input.requestId, draftOwnerOf(context), input.base, input.draft);
        }),
        // Un-parks a turn waiting on a card (plan/question/permission) by requestId; NOT_FOUND freezes it as stale. A
        // dismissed question ends the turn here, synchronously, so the board never shows it running again.
        reply: i.reply.handler(async ({ input: sent, context }) => {
            const conversationId = await conversationOfRequest(sent.requestId);
            own(context, conversationId);
            const input = await withSecretsKept(services, conversationId, sent);
            // Files with an answer are refused as a message's are when they name a path outside the workspace, before
            // the turn is un-parked, so the card stays up with the answer still in it.
            const escaping = escapingOf(services.workspace.root, input);
            if (escaping !== undefined) {
                throw new ORPCError("BAD_REQUEST", { message: `invalid attachment path: ${escaping}` });
            }
            const held = remoteRequestOf(input.requestId) === undefined ? conversationId : undefined;
            const run = held === undefined ? undefined : turnRunOf(services.conversations, held);
            // The decision's own line, written before the reply ends the turn.
            if (input.kind === "question" && input.cancelled === true) {
                run?.note({ role: "notice", text: "Question dismissed.", noticeCode: noticeCode({ code: "questionDismissed" }) });
            }
            noteAudit(replyNote(input));
            // Who's answering, carried into settlement; the card itself decides who may answer.
            const applied = await applyReply(services, input, context.identity);
            if (typeof applied === "object") {
                // The card is still parked, waiting for somebody who can answer; 403, not 404.
                throw new ORPCError("FORBIDDEN", { message: applied.refused });
            }
            if (applied === "settled") {
                // What waited behind the card goes into the turn it un-parked, for every window alike; who answered took part.
                void (held === undefined ? undefined : services.turns.drain(held));
                void takePart(services, held, context.identity, "answer");
                return { ok: true } as const;
            }
            // Remote: nothing held here is unusual, the question was minted on the runner instead.
            const remote = await replyOnRunner(services, input, context.identity);
            if (typeof remote === "object") {
                throw new ORPCError("FORBIDDEN", { message: remote.refused });
            }
            if (remote === "settled") {
                return { ok: true } as const;
            }
            throw new ORPCError("NOT_FOUND", { message: `no pending ${input.kind} for that request` });
        }),
        // Injects a message into a running turn, between tool calls; NOT_FOUND means nothing running takes words.
        // Composed exactly like a turn's own prompt, so a mid-turn attachment reads like one on a fresh message.
        steer: i.steer.handler(async ({ input, context }) => {
            drive(context, input.conversationId);
            const { conversationId, ...steer } = input;
            const speaker = speakerOf(context.actor);
            const steered = await services.turns.steerIn(conversationId, { ...steer, speaker, by: await steeredBy(services, conversationId, speaker) });
            if ("invalid" in steered) {
                throw new ORPCError("BAD_REQUEST", { message: steered.invalid });
            }
            if ("why" in steered) {
                throw new ORPCError("NOT_FOUND", { message: steered.why });
            }
            void takePart(services, conversationId, context.identity, { steer: steer.text });
            return steered;
        }),
        // Hard-cancels the conversation's running turn daemon-side; the browser's own fetch abort can't. Answers, rather
        // than refuses, a stop that found its run already over: the press raced the turn's own end.
        stop: i.stop.handler(async ({ input, context }) => {
            drive(context, input.conversationId);
            return stopTheirs(services, context, input);
        }),
        queueEdit: i.queueEdit.handler(async ({ input, context }) => {
            queueDrivenBy(services, context, input.conversationId, [input.id]);
            // Taking words back is what removal is for; an edit to nothing would send a message with nothing in it.
            if (input.text.trim().length === 0) {
                throw new ORPCError("BAD_REQUEST", { message: "A waiting message needs words: take it back instead of emptying it." });
            }
            return queueAnswer(input.conversationId, await services.turns.reword(input));
        }),
        queueRemove: i.queueRemove.handler(async ({ input, context }) => {
            queueDrivenBy(services, context, input.conversationId, [input.id]);
            const change = await services.turns.unqueue(input);
            // The message took the conversation it opened with it: answered with the queue the removal left, since nothing
            // reads one back from a conversation that is gone, and said so, for the window to make it a draft again.
            return typeof change === "object" ? { ...queueView(change.unopened), unopened: true } : queueAnswer(input.conversationId, change);
        }),
        queueResume: i.queueResume.handler(async ({ input, context }) => {
            drive(context, input.conversationId);
            // A press on a held queue is a person's say-so, as their message would be.
            await services.agents.clearArchived([input.conversationId]);
            const released = await services.turns.release(input);
            // Answered with the queue it left, since the roster's frame saying so can reach a busy browser long after the
            // turn it started: without it the window draws the words it just sent as still held beneath that turn.
            return { ...released, queue: queueView(services.conversations.queued(input.conversationId)) };
        }),
        // Books what waits for another instant or for after another conversation's work lands. Answered with the queue it
        // left, which is empty of these words when what they would wait for has already come and they went out.
        queueSchedule: i.queueSchedule.handler(async ({ input, context }) => {
            queueDrivenBy(services, context, input.conversationId, input.ids);
            const outcome = await services.turns.reschedule(input);
            if (outcome === "missing") {
                throw new ORPCError("NOT_FOUND", {
                    message: "Nothing you named waits in that conversation's queue to schedule: it has gone out, or was taken back.",
                });
            }
            if (outcome !== "booked" && outcome !== "released") {
                throw new ORPCError("BAD_REQUEST", { message: outcome.invalid });
            }
            return queueView(services.conversations.queued(input.conversationId));
        }),
        // Rewinds a message, its files, transcript and session together. CONFLICT rather than queuing behind a running
        // turn: by the time it finished, the workspace would have moved on from what the user is looking at.
        rewind: i.rewind.handler(async ({ input, context }) => {
            drive(context, input.conversationId);
            const outcome = await rewindConversation(services, input.conversationId, input);
            if (outcome === "busy") {
                throw new ORPCError("CONFLICT", { message: "This agent is running a turn, stop it before going back." });
            }
            if (outcome === "no-checkpoint") {
                throw new ORPCError("NOT_FOUND", { message: "That message has no saved file state to go back to." });
            }
            if (outcome === "stale") {
                throw new ORPCError("PRECONDITION_FAILED", {
                    message: "That message is no longer where you saw it: the conversation has moved since.",
                });
            }
            return outcome;
        }),
        // The provider's slash commands from its most recent turn; empty (not an error) if never run.
        commands: i.commands.handler(({ input }) => ({ commands: [...commandsOf(commandListOf(input.agent ?? DEFAULT_PROVIDER, "native"))] })),
        // What each provider last refused a turn with; empty is the common, healthy case. Beside it, each provider's
        // switch-offs this week, the facts a window ranks a flapping account by as the daemon's pick does.
        refusals: i.refusals.handler(async () => {
            const [filed, switchOffs] = await Promise.all([services.providerRefusals.onFile(), services.providerRefusals.everySwitchOff()]);
            return { refusals: Object.fromEntries(Object.entries(filed).map(([provider, refusals]) => [provider, [...refusals]])), switchOffs };
        }),
        // Never throws: no offer, no roles, no model, or a deadline are all "nothing chosen" with a reason; the
        // composer waits on this before the first turn goes out, so a failure here must cost that turn nothing but a
        // sentence. Read within the asker's own fence, so a role it lands on is one they may actually send through.
        routeChat: i.routeChat.handler(({ input, context, signal }) =>
            routeChat(services, input, context.actor.reach.areas, signal, assistantsOf(context.actor.reach), context.identity?.email),
        ),
    };
};
