import { z } from "zod";
import { procedure } from "../protocol/route-meta.js";
import {
    S2sEditSchema,
    S2sFollowSchema,
    S2sFollowSetSchema,
    S2sFollowsSchema,
    S2sMessageSendOutcomeSchema,
    S2sMessageSendSchema,
    S2sOutboxSchema,
    S2sReactSchema,
    S2sTakenSchema,
    S2sTakeSchema,
    S2sThreadMessageSchema,
    S2sThreadSchema,
    S2sThreadsListSchema,
    S2sTypingInputSchema,
    S2sTypingSchema,
} from "../schemas/s2s.js";
import { OkSchema } from "../schemas/shared.js";
import { WorkspaceMediaTicketSchema } from "../schemas/workspace/workspace-tree.js";

// The inbox: each thread shown to the people it is for and to maintainers (the handler cuts the list); the `messages`
// command reads and sends with its turn proof. A message's file is its bytes, and stays raw
// (`GET /s2s/messages/{id}/files/{name}`).
const inbox = procedure.meta({ floor: "viewer", control: "never" });
const turnInbox = inbox.meta({ agent: true });
// (2026-12-22) A person's reactions on a message, new words for one they sent, and who is writing. No agent token: an agent
// answers in words of its own, which the owner's rules weigh.
const inboxPress = inbox.meta({ panel: false });
// (2026-12-31) What decides which chats a contact's messages start turns in is a collaborator's: they may write in those chats.
const following = turnInbox.meta({ floor: "collaborator" });
const ThreadIdSchema = z.object({ id: z.string() });

export const messagesContract = {
    threads: turnInbox
        .route({
            method: "GET",
            path: "/s2s/threads",
            summary: "The conversations with other sandboxes",
            description: "Newest first, each with its last message, how many are unread, and how many sent ones never arrived. Says too how many contact requests wait.",
        })
        .output(S2sThreadsListSchema),
    thread: turnInbox
        .route({
            method: "GET",
            path: "/s2s/threads/{id}",
            summary: "One thread and its messages",
            description: "Reading it does not mark it read.",
        })
        .input(ThreadIdSchema)
        .output(S2sThreadSchema),
    removeThread: inbox
        .route({
            method: "DELETE",
            path: "/s2s/threads/{id}",
            summary: "Delete a thread",
            description: "Here alone: the other sandbox keeps its own copy.",
        })
        .input(ThreadIdSchema)
        .output(OkSchema),
    markRead: inbox
        .route({
            method: "POST",
            path: "/s2s/threads/{id}/read",
            summary: "Mark a thread read",
            description: "The other sandbox is told its messages were read.",
        })
        .input(ThreadIdSchema)
        .output(OkSchema),
    send: turnInbox
        .route({
            method: "POST",
            path: "/s2s/messages",
            summary: "Send a contact a message",
            description:
                "Files ride in it as base64, at most 10 MB of them. It is queued and answered at once for a person; an agent's send waits a little for the first attempt, and the owner's rules may refuse it or ask a person first.",
        })
        .input(S2sMessageSendSchema)
        .output(S2sMessageSendOutcomeSchema),
    react: inboxPress
        .route({
            method: "POST",
            path: "/s2s/messages/{id}/reactions",
            summary: "React to a message, or take a reaction back",
            description: "One emoji on either side's message. The contact is told; answers the message as it then stands.",
        })
        .input(S2sReactSchema.extend({ id: z.string() }))
        .output(S2sThreadMessageSchema),
    edit: inboxPress
        .route({
            method: "POST",
            path: "/s2s/messages/{id}/edit",
            summary: "Change the words of a message you sent",
            description: "The contact is told and sees it marked edited; one that has not left yet simply goes with the new words.",
        })
        .input(S2sEditSchema.extend({ id: z.string() }))
        .output(S2sThreadMessageSchema),
    typing: inbox
        .route({
            method: "GET",
            path: "/s2s/typing",
            summary: "Which contacts are writing now",
            description: "Kept in memory for ten seconds after each last said so.",
        })
        .output(S2sTypingSchema),
    tellTyping: inboxPress
        .route({
            method: "POST",
            path: "/s2s/contacts/{id}/typing",
            summary: "Tell a contact you are writing to it, or stopped",
            description: "Told at once and never retried.",
        })
        .input(S2sTypingInputSchema.extend({ id: z.string() }))
        .output(OkSchema),
    follows: turnInbox
        .route({
            method: "GET",
            path: "/s2s/follows",
            summary: "The chats that follow a contact",
            description: "Each chat here that hears everything a contact sends, or everything in one of its threads, beside the chats its messages answer.",
        })
        .output(S2sFollowsSchema),
    follow: following
        .route({
            method: "POST",
            path: "/s2s/follows",
            summary: "Have a chat follow a contact or a thread",
            description: "From then on each message is said into that chat, opening a turn when it is idle. An agent's turn sets it for its own chat alone. Again for the same chat replaces what it is to do.",
        })
        .input(S2sFollowSetSchema)
        .output(S2sFollowSchema),
    unfollow: following
        .route({ method: "DELETE", path: "/s2s/follows/{id}", summary: "Stop a chat following", description: "The chat still hears answers to what it wrote itself." })
        .input(z.object({ id: z.string() }))
        .output(OkSchema),
    // Taking files writes into the workspace, so it is the collaborator's.
    take: turnInbox
        .route({
            method: "POST",
            path: "/s2s/messages/{id}/take",
            summary: "Copy a message's files into the workspace",
            description: "Into the folder named, all of them or only those named. A file already there refuses the whole take: nothing is overwritten.",
        })
        .meta({ floor: "collaborator" })
        .input(S2sTakeSchema.extend({ id: z.string() }))
        .output(S2sTakenSchema),
    mediaTicket: inbox
        .route({
            method: "POST",
            path: "/s2s/messages/{id}/media-ticket",
            summary: "Get a pass for one file of a message",
            description: "Mints the short-lived ticket a player, or the browser saving the file, hands to the streaming route, since neither can carry an ordinary header. It buys exactly the one file.",
        })
        .input(z.object({ id: z.string(), name: z.string() }))
        .output(WorkspaceMediaTicketSchema),
    outbox: turnInbox
        .route({
            method: "GET",
            path: "/s2s/outbox",
            summary: "Messages on their way out",
            description: "Each with how often it was tried, when it is tried next, and what the last attempt came to.",
        })
        .output(S2sOutboxSchema),
};
