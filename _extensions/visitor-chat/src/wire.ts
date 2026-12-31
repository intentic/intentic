import { z } from "zod";

/* WHAT THE CONTACTS PAGE READS OF A VISITOR'S CHAT, over /x/intentic.visitor-chat: the list's rows and one conversation. One
   declaration for the backend that answers and the view that draws. */

export const VISITORS_ROUTE = `visitors`;

/** Where the conversations are kept: a write there has the browser read its `visitor-chats` again (`contributes.files`). */
export const VISITORS_DIR = `.intentic/records/visitor-chats`;

// Whoever wrote a message: the visitor, the agent, or one of the owner's people.
const WriterSchema = z.enum([`visitor`, `agent`, `person`]);

export const VisitorMessageSchema = z.object({
    seq: z.number(),
    at: z.number(),
    from: WriterSchema,
    text: z.string(),
    // Who of the owner's people wrote it, by name; never sent to the visitor.
    by: z.string().optional(),
});
export type VisitorMessage = z.infer<typeof VisitorMessageSchema>;

export const VisitorSummarySchema = z.object({
    // `webchat:<automation>:<conversation>`, which is also what a notification of it opens.
    id: z.string(),
    chat: z.string(),
    // What to call them: the name Google signed, else the one they typed; absent for one who gave none.
    name: z.string().optional(),
    // The address Google signed.
    email: z.string().optional(),
    // The site they write from.
    site: z.string().optional(),
    startedAt: z.number(),
    lastAt: z.number(),
    last: z.object({ from: WriterSchema, text: z.string() }).optional(),
    // Who answers their next message, and whether somebody chose that for this chat.
    answers: z.enum([`agent`, `person`]),
    held: z.boolean(),
    // Their last message has no answer, and a person is who it waits on.
    waiting: z.boolean(),
    // What of it nobody has read, while it waits.
    unread: z.number(),
    // The agent answers at this moment unless a person has.
    agentAt: z.number().optional(),
    writing: z.boolean(),
    // The agent was to answer and did not.
    failed: z.boolean(),
});
export type VisitorSummary = z.infer<typeof VisitorSummarySchema>;

export const VisitorsSchema = z.object({ visitors: z.array(VisitorSummarySchema) });

export const VisitorChatSchema = VisitorSummarySchema.extend({
    messages: z.array(VisitorMessageSchema),
    // The conversation in the sandbox the agent answers it in, once it has.
    conversationId: z.string().optional(),
});
export type VisitorChat = z.infer<typeof VisitorChatSchema>;

/** One reply is one message in a 360px panel; longer is a wall of text nobody reads. */
export const VISITOR_TEXT_MAX = 8_000;
export const VisitorReplySchema = z.object({ text: z.string().trim().min(1).max(VISITOR_TEXT_MAX) });
