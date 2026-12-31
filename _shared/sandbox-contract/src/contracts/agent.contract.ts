import { procedure } from "../protocol/route-meta.js";
import { streamOf } from "../protocol/routes.js";
import { AgentCommandsQuerySchema, AgentCommandsSchema } from "../events/requests.js";
import { AttachFrameSchema } from "../events/agent-events.js";
import {
    AgentRunSchema,
    ConversationQueueSchema,
    MessageReceiptSchema,
    QueueResumedSchema,
    QueueTakenBackSchema,
    StartedTurnSchema,
} from "../schemas/agent.js";
import { AttachTurnSchema } from "../schemas/attach.js";
import { ChatRouteAskSchema, ChatRouteSchema } from "../schemas/chat-route.js";
import { PickServingSchema, ServingPickedSchema } from "../schemas/agent-pick.js";
import { RewindResultSchema, RewindTurnSchema } from "../schemas/history.js";
import {
    AgentReplySchema,
    ProviderRefusalsSchema,
    QueuedMessageRefSchema,
    QueueEditSchema,
    QueueContinueSchema,
    QueueRerouteSchema,
    QueueResumeSchema,
    QueueScheduleSchema,
    RerouteTurnSchema,
    ResumeTurnSchema,
    AccountSwitchedSchema,
    SteerSchema,
    SwitchAccountSchema,
    StopResultSchema,
    StopTurnSchema,
} from "../schemas/providers/plan-limits.js";
import { ChooseHandoffSchema, NextMessageQuerySchema, NextMessageStartSchema } from "../schemas/providers/handoff.js";
import { QuestionDraftReadSchema, QuestionDraftStateSchema, QuestionDraftWriteSchema } from "../schemas/composer-drafts.js";
import { OkSchema } from "../schemas/shared.js";

// Answered once the conversations are loaded and turns may run (protocol/boot-areas.ts).
const agentRoute = procedure.meta({ area: "agents" });

// A turn executes as a detached daemon-side run. `run` starts it, or says the message into the running turn, or queues it
// for the next; `attach` streams it to any number of clients (replay then live, no special stream for the initiator),
// `reply` un-parks it, `steer` injects a message, `stop` hard-cancels it, and the queue's four doors change what waits.
export const agentContract = {
    run: agentRoute
        .route({
            method: "POST",
            path: "/agent",
            summary: "Say something to an agent",
            description:
                "Answers at once with what became of the message: it starts a turn when the conversation is free, is said into the running turn where that turn takes words mid-way, and otherwise waits in the conversation's queue for the next turn, where every window sees it. The work runs inside the sandbox whether or not anybody stays connected; watch it by attaching. Naming a conversation that does not exist yet opens it. Give the message an id, and sending it again after a lost answer is met with what became of it the first time rather than a second delivery.",
        })
        // Driving agents is the collaborator grant; what leaves the sandbox stays at the maintainer default.
        .meta({ floor: "collaborator", guest: true, control: "editor" })
        .input(AgentRunSchema)
        .output(MessageReceiptSchema),
    attach: agentRoute
        .route({
            method: "POST",
            path: "/agent/attach",
            summary: "Watch a turn happen",
            description:
                "Streams everything the agent does: its words, the tools it reaches for, and the answers it gets. It opens with the turn's transcript whole as it stands, then sends every change as it lands, so a reload or a dropped connection loses nothing: attaching again hands over the whole transcript again. The window that started the turn holds no special claim, and any number of watchers on any number of devices see the same thing.",
        })
        // Watching a live turn is reading, POST or not, so the read rung reaches it too.
        .meta({ floor: "viewer", guest: true, stream: true, control: "read" })
        .input(AttachTurnSchema)
        .output(streamOf(AttachFrameSchema)),
    questionDraft: agentRoute
        .route({
            method: "GET",
            path: "/agent/question-draft",
            summary: "Read your partial answer to a pending question",
            description: "Only you can read your picks, words and files. The answer disappears when the question settles.",
        })
        .meta({ floor: "collaborator", guest: true, control: "editor" })
        .input(QuestionDraftReadSchema)
        .output(QuestionDraftStateSchema),
    writeQuestionDraft: agentRoute
        .route({
            method: "POST",
            path: "/agent/question-draft",
            summary: "Keep your partial answer to a pending question",
            description: "Shares your draft across your devices without submitting it. A stale write returns the newer answer with conflict set.",
        })
        .meta({ floor: "collaborator", guest: true, control: "editor" })
        .input(QuestionDraftWriteSchema)
        .output(QuestionDraftStateSchema),
    reply: agentRoute
        .route({
            method: "POST",
            path: "/agent/reply",
            summary: "Answer a question the agent asked",
            description:
                "Un-parks a turn that is waiting on you: approving a plan, choosing between options, or permitting a tool. The turn picks up where it stopped.",
        })
        .meta({ floor: "collaborator", guest: true, control: "editor" })
        .input(AgentReplySchema)
        .output(OkSchema),
    steer: agentRoute
        .route({
            method: "POST",
            path: "/agent/steer",
            summary: "Interrupt a running turn",
            description:
                "Slips a message into a turn already under way, without stopping it. This is how you redirect an agent mid-thought rather than waiting for it to finish being wrong. Give the message an id, and sending it again after a lost answer is met with what became of it the first time rather than saying it twice.",
        })
        .meta({ floor: "collaborator", guest: true })
        .input(SteerSchema)
        .output(MessageReceiptSchema),
    stop: agentRoute
        .route({
            method: "POST",
            path: "/agent/stop",
            summary: "Stop a turn now",
            description:
                "Cancels the running turn inside the sandbox. Whatever it had already written to disk stays written, and whatever waits in the conversation's queue is held there, for everyone, until somebody resumes it. A turn stopped before anything of it left for its model provider is called back whole, its messages waiting in that queue again (`unsent`). Name the run you mean: a stop that arrives after that run has ended cancels nothing, rather than whatever turn started next.",
        })
        .meta({ floor: "collaborator", guest: true })
        .input(StopTurnSchema)
        .output(StopResultSchema),
    // CONFLICT once the turn's request has left for its provider, or when that run is no longer the live one.
    rerouteTurn: agentRoute
        .route({
            method: "POST",
            path: "/agent/reroute",
            summary: "Move a turn before it is sent",
            description:
                "Moves a turn the sandbox is still preparing to another provider, loop, model or account: it is called back before anything of it leaves, and its messages start a new turn there at once, which the answer names. Refused once the turn's first request has left for its provider: that one is stopped, or left to finish.",
        })
        .meta({ floor: "collaborator", guest: true })
        .input(RerouteTurnSchema)
        .output(StartedTurnSchema),
    // PRECONDITION_FAILED when the message changed since it was read; NOT_FOUND when it is no longer waiting.
    queueEdit: agentRoute
        .route({
            method: "POST",
            path: "/agent/queue/edit",
            summary: "Reword a waiting message",
            description:
                "Changes what a message waiting in the conversation's queue says, keeping its place. Name the revision you read it at: if somebody changed it since, on this device or another, nothing is changed and you are told so.",
        })
        .meta({ floor: "collaborator", guest: true })
        .input(QueueEditSchema)
        .output(ConversationQueueSchema),
    // PRECONDITION_FAILED when the message changed since it was read; NOT_FOUND when it is no longer waiting.
    queueRemove: agentRoute
        .route({
            method: "POST",
            path: "/agent/queue/remove",
            summary: "Take back a waiting message",
            description:
                "Removes a message from the conversation's queue before the agent gets it. Name the revision you read it at: a message somebody reworded since is left alone, so you never take back words you have not seen. A message that opened its conversation by being scheduled, with nothing else in that conversation since, takes the conversation with it: the answer says so, and the words are the caller's to put back where they were written.",
        })
        .meta({ floor: "collaborator", guest: true })
        .input(QueuedMessageRefSchema)
        .output(QueueTakenBackSchema),
    queueResume: agentRoute
        .route({
            method: "POST",
            path: "/agent/queue/resume",
            summary: "Let waiting messages go",
            description:
                "Releases a queue held after a stop or a refusal: what waits goes out now as one turn when nothing is running, or after the running turn otherwise. Name who serves that turn when the conversation has been re-pointed since the messages were queued. Name messages by id to let only those go (a scheduled one now, ahead of its time), leaving every other booking on its time.",
        })
        .meta({ floor: "collaborator", guest: true })
        .input(QueueResumeSchema)
        .output(QueueResumedSchema),
    queueReroute: agentRoute
        .route({
            method: "POST",
            path: "/agent/queue/reroute",
            summary: "Move waiting messages to another model",
            description:
                "Points the person's messages waiting in the conversation's queue at another provider, loop, model or account, without letting them go: held ones stay held and booked ones keep their time, and when they go they go there. What a pick in the model picker does to words already waiting, which otherwise go out on the pick they were sent under. The sandbox's and an agent's own messages always go wherever the conversation runs, and are left alone.",
        })
        .meta({ floor: "collaborator", guest: true })
        .input(QueueRerouteSchema)
        .output(ConversationQueueSchema),
    // NOT_FOUND when nothing waits; BAD_REQUEST when the conversation named to wait for is unknown or archived.
    queueSchedule: agentRoute
        .route({
            method: "POST",
            path: "/agent/queue/schedule",
            summary: "Reschedule waiting messages",
            description:
                "Books what waits in the conversation's queue to go out by itself at another instant, or once another conversation has finished and its work has landed, holding it until then. Works on a queue that is held for any reason, or on messages waiting behind a running turn. Name messages by id to re-time only those; every other keeps its own booking. A time already past, or a conversation with nothing left to land, lets them go now.",
        })
        .meta({ floor: "collaborator", guest: true })
        .input(QueueScheduleSchema)
        .output(ConversationQueueSchema),
    // NOT_FOUND for a conversation the sandbox does not have; BAD_REQUEST when the conversation named to wait for cannot land.
    queueContinue: agentRoute
        .route({
            method: "POST",
            path: "/agent/queue/continue",
            summary: "Book a Continue for later",
            description:
                "Books the conversation to carry on from where its last turn stopped at an instant, or once another conversation has finished and its work has landed: a Continue that waits in the queue, drawn as scheduled, rather than words. Nothing is added to the conversation as your message. When it goes, a turn the sandbox still holds runs again as it was; otherwise the agent is told to continue in its own session. A turn that starts in the conversation before then makes it moot, and it is dropped. Take it back with queueRemove, send it sooner with queueResume, re-time it with queueSchedule.",
        })
        .meta({ floor: "collaborator", guest: true })
        .input(QueueContinueSchema)
        .output(ConversationQueueSchema),
    // CONFLICT while a turn already runs (the client follows it); NOT_FOUND when nothing is held (it falls back to `run`).
    resume: agentRoute
        .route({
            method: "POST",
            path: "/agent/resume",
            summary: "Run a refused turn again",
            description:
                "Sends the same turn again when the model provider's allowance refused it, with everything it originally carried except who serves it: the caller may name a different provider, harness or account, which is the usual answer to a spent allowance. It repeats the request rather than adding a new message to the conversation, so pressing it twice costs nothing and the agent is never told to continue work it has not started.",
        })
        // The same turn again with all it carried; refused, a collaborator's automation sticks at its first refusal.
        .meta({ floor: "collaborator", guest: true })
        .input(ResumeTurnSchema)
        .output(StartedTurnSchema),
    // CONFLICT while the model is generating (a turn parked on a card may move); NOT_FOUND for an unknown conversation;
    // BAD_REQUEST for a conversation on an API key, and for an account another provider lists (a provider move is a turn's).
    switchAccount: agentRoute
        .route({
            method: "POST",
            path: "/agent/account",
            summary: "Move a conversation to another account",
            description:
                "Points the conversation at another connected account of the provider it runs on, for every turn from now on; an account of another provider is refused, since moving there is a turn naming that provider and its model. It starts nothing by itself: with `run`, a turn held by a spent allowance or a stop runs again at once on that account, which is how a refused turn continues elsewhere. Without `carry` the next turn opens a fresh session seeded from the record.",
        })
        .meta({ floor: "collaborator", guest: true })
        .input(SwitchAccountSchema)
        .output(AccountSwitchedSchema),
    // NOT_FOUND for an unknown conversation; BAD_REQUEST for an account another provider lists. Never a conflict: a pick
    // made while a turn runs is the next turn's.
    pick: agentRoute
        .route({
            method: "POST",
            path: "/agent/pick",
            summary: "Pick what a conversation runs on next",
            description:
                "Records which provider, loop, model, effort and account the conversation's next turn runs on, whoever starts it: your next message, one already waiting, or a wake. Always taken, a running turn included: that turn finishes on what it started with. Messages of yours that wait follow the pick, and an account you name is tried even where the sandbox's records call its allowance spent. A turn that names its own provider, model or account wins over it, and the next turn to begin uses it up. It starts nothing by itself. The conversation's card carries it as `picked` until then.",
        })
        .meta({ floor: "collaborator", guest: true })
        .input(PickServingSchema)
        .output(ServingPickedSchema),
    // NOT_FOUND when no spent allowance holds a turn there, or the hand-off named is not one this turn can take.
    chooseHandoff: agentRoute
        .route({
            method: "POST",
            path: "/agent/handoff",
            summary: "Choose how a held turn continues",
            description:
                "Records how the turn a spent allowance is holding continues the conversation once it is sent again: carry the session as it is, trim it, or summarise it. Starts nothing: a press, a booked move or the reset sends it, and each uses this pick.",
        })
        .meta({ floor: "collaborator", guest: true })
        .input(ChooseHandoffSchema)
        .output(OkSchema),
    nextMessage: agentRoute
        .route({
            method: "GET",
            path: "/agent/next-message",
            summary: "What a conversation's next message starts from",
            description:
                "How much of a large conversation its next message re-reads: a trimmed copy of the session, all of it, or a fresh session, each with its estimated size, and which one happens unless the message asks otherwise. Starts and changes nothing.",
        })
        .meta({ guest: true })
        .input(NextMessageQuerySchema)
        .output(NextMessageStartSchema),
    // CONFLICT while a turn is running; NOT_FOUND when the message has no checkpoint; PRECONDITION_FAILED when the
    // position no longer holds the message named.
    rewind: agentRoute
        .route({
            method: "POST",
            path: "/agent/rewind",
            summary: "Go back to an earlier message",
            description:
                "Puts the files back as they stood at that point, drops every message after it, and forgets what the model remembered, so the next thing you say starts from there cleanly. Refused while a turn is running, because a restore cannot overwrite files an agent is editing; refused for a message with no saved state to return to; and refused when that position no longer holds the message you named, because the conversation moved since you read it.",
        })
        .meta({ floor: "collaborator", guest: true, guided: false })
        .input(RewindTurnSchema)
        .output(RewindResultSchema),
    commands: agentRoute
        .route({
            method: "GET",
            path: "/agent/commands",
            summary: "Shortcut commands the agent knows",
            description:
                "The commands a provider published the last time one of its turns ran, so a composer can offer them before this conversation has run anything. A running turn's own list wins over this one.",
        })
        .meta({ guest: true })
        .input(AgentCommandsQuerySchema)
        .output(AgentCommandsSchema),
    // Never throws: no offer, no roles, no model, or a deadline are all "nothing chosen" with a reason; the composer
    // is waiting.
    routeChat: agentRoute
        .route({
            method: "POST",
            path: "/agent/route-chat",
            summary: "Choose what a new chat opens on",
            description:
                "Reads a new chat's opening message once and answers whichever of two questions it still has: the model, effort and account that conversation should run on, from what is connected and still has allowance left, and which of this sandbox's roles should handle it. `model` and `role` on the ask say which halves to answer, and only those are put to the model. Asked once per chat, on the message actually sent, and never again: every turn after it runs on what the chat is wearing, which you are free to change. Answers with nothing, and a reason, whenever it cannot choose — a chat is never held up by this.",
        })
        // A read shaped as a POST, costing one model call the tier about to spend a whole turn may spend.
        .meta({ floor: "collaborator" })
        .input(ChatRouteAskSchema)
        .output(ChatRouteSchema),
    refusals: agentRoute
        .route({
            method: "GET",
            path: "/agent/refusals",
            summary: "The last time each provider said no",
            description:
                "What each model provider most recently refused and why. Read this alongside an account's usage: the usage says how full it was when last checked, this says whether it has since started turning work away.",
        })
        .meta({ guest: true })
        .output(ProviderRefusalsSchema),
};
