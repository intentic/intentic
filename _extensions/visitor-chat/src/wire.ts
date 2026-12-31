import { z } from "zod";
import { FILES_MAX, REACTIONS, VISITOR_TEXT_MAX } from "./limits.js";

export { VISITOR_TEXT_MAX } from "./limits.js";

/* WHAT THE CONTACTS PAGE READS OF A VISITOR'S CHAT, over /x/intentic.visitor-chat: the list's rows and one conversation. One
   declaration for the backend that answers and the view that draws. */

export const VISITORS_ROUTE = `visitors`;

/** Where the conversations are kept: a write there has the browser read its `visitor-chats` again (`contributes.files`). */
export const VISITORS_DIR = `.intentic/records/visitor-chats`;

// Whoever wrote a message: the visitor, the agent, or one of the owner's people.
const WriterSchema = z.enum([`visitor`, `agent`, `person`]);

// A file of a message, as it is known everywhere but where its bytes are (server/files/files.ts).
export const VisitorFileSchema = z.object({
    id: z.string(),
    name: z.string(),
    type: z.string(),
    size: z.number(),
    // A picture's or a recording's own size, as the browser that sent it measured it: only ever room held for it.
    width: z.number().optional(),
    height: z.number().optional(),
    // Its bytes were let go to make room for newer ones.
    gone: z.literal(true).optional(),
});
export type VisitorFile = z.infer<typeof VisitorFileSchema>;

export const VisitorMessageSchema = z.object({
    seq: z.number(),
    at: z.number(),
    from: WriterSchema,
    text: z.string(),
    // Who of the owner's people wrote it, by name; never sent to the visitor.
    by: z.string().optional(),
    files: z.array(VisitorFileSchema).optional(),
    // The message it answers, by its seq.
    answers: z.number().optional(),
    // When its words were last changed.
    edited: z.number().optional(),
    // What each side left on it.
    reactions: z.object({ visitor: z.array(z.string()).optional(), team: z.array(z.string()).optional() }).optional(),
    // The browser's own name for it, so a message sent twice over a bad connection is filed once.
    nonce: z.string().optional(),
    // The thread's `rev` when it last changed after it was filed: how a page that has it already hears of the change.
    rev: z.number().optional(),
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
    last: z.object({ from: WriterSchema, text: z.string(), files: z.number().optional() }).optional(),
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

const NAME_MAX = 200;
// A picture's side in pixels, past which it is no picture.
const SIDE_MAX = 30_000;
const EmojiSchema = z.enum(REACTIONS);
const FileIdSchema = z.string().regex(/^[0-9a-f]{32}$/);
const FileIdsSchema = z.array(FileIdSchema).max(FILES_MAX);

/** A reply: its words, its files (put in the sandbox first, `visitors/<id>/files`), or both, and what it answers. */
export const VisitorReplySchema = z
    .object({ text: z.string().trim().max(VISITOR_TEXT_MAX), files: FileIdsSchema.optional(), answers: z.number().int().optional() })
    .refine(({ text, files }) => text !== `` || (files?.length ?? 0) > 0);
export const VisitorReactSchema = z.object({ seq: z.number().int(), emoji: EmojiSchema, on: z.boolean() });
export const VisitorEditSchema = z.object({ seq: z.number().int(), text: z.string().trim().min(1).max(VISITOR_TEXT_MAX) });
/** A file for a reply, as its request's query names it (`visitors/<id>/files`). */
export const VisitorUploadSchema = z.object({
    name: z.string().min(1).max(NAME_MAX),
    type: z.string().max(120),
    size: z.coerce.number().int().min(0),
    width: z.coerce.number().int().min(1).max(SIDE_MAX).optional(),
    height: z.coerce.number().int().min(1).max(SIDE_MAX).optional(),
});

/** What `visitors/<id>/live` answers: what no file is written for, asked while the chat is on screen. */
export const VisitorLiveSchema = z.object({ writing: z.boolean() });

/* WHAT THE WIDGET SENDS, over the public door (server/door.ts). A message is the contract's own with what it gained since:
   a page loaded before this build sends the contract's shape and is answered as it was. */

export const WidgetSendSchema = z.object({
    files: FileIdsSchema.optional(),
    answers: z.number().int().optional(),
    nonce: z.string().min(8).max(64).optional(),
    // 2: notices come as a code the widget has words for in the visitor's language, not as an English sentence.
    speaks: z.literal(2).optional(),
});

/** A file about to be sent, before any of its bytes: refused here when it may not be. */
export const WidgetUploadSchema = z.object({
    conversationId: z.string().min(1).max(200),
    key: z.string().min(16).max(200),
    name: z.string().min(1).max(NAME_MAX),
    type: z.string().max(120),
    size: z.number().int().min(0),
    width: z.number().int().min(1).max(SIDE_MAX).optional(),
    height: z.number().int().min(1).max(SIDE_MAX).optional(),
    // Who is asking, as a chat's first message would say it: a file may be the first thing it sends.
    turnstileToken: z.string().optional(),
    idToken: z.string().optional(),
});
export type WidgetUpload = z.infer<typeof WidgetUploadSchema>;

/** What else a visitor does in their own conversation. */
export const WidgetActSchema = z.object({
    conversationId: z.string().min(1).max(200),
    key: z.string().min(16).max(200),
    act: z.discriminatedUnion(`kind`, [
        VisitorReactSchema.extend({ kind: z.literal(`react`) }),
        VisitorEditSchema.extend({ kind: z.literal(`edit`) }),
        z.object({ kind: z.literal(`writing`) }),
    ]),
});
export type WidgetAct = z.infer<typeof WidgetActSchema>[`act`];
