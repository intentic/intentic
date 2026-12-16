import { z } from "zod";
import { ATTACHMENT_LIMIT, ConversationIdSchema, ForkOfSchema, FreshOfSchema, QueuedServingSchema } from "./agent.js";
import { AgentReactionSchema } from "./agent-people.js";

// A PERSON'S UNSENT WORDS FOR ONE CONVERSATION, held by the sandbox. Until 2026-10-20 a composer's words lived only in the
// browser: in each window's tab snapshot, moved into a per-browser "closed drafts" set when the tab closed and back out
// when it reopened, and broadcast between windows as previews. Every move was a chance to lose or duplicate them: a
// popped-out chat and the board each held a copy for a round trip, two windows wrote the same chat's words over each
// other, and another device never saw them at all. Now the sandbox holds the one record, per person and conversation, and
// a browser keeps only an optimistic copy of it. A draft never goes by itself (AgentSummary.next never names one), and it
// is not egress: no model reads it until the person sends it, when it becomes the message the privacy shield judges.

// The words as the composer holds them: what the message will say, its files, and who it will go to when it opens a
// conversation (the pick a draft for a conversation the sandbox has never seen has nowhere else to live).
const draftWords = {
    text: z.string().max(200_000).describe("The words, exactly as typed."),
    attachments: z
        .array(z.string().min(1))
        .max(ATTACHMENT_LIMIT)
        .optional()
        .describe("Files staged with it, as workspace paths already uploaded."),
    serves: QueuedServingSchema.optional().describe(
        "Who the message is to go to: the provider, loop, model, effort and account picked in the composer. Absent when nothing was picked.",
    ),
    forkOf: ForkOfSchema.optional().describe("Where the conversation this draft opens is cut from, when it is a fork no turn has started yet."),
    freshOf: FreshOfSchema.optional().describe("The work a fresh session this draft opens starts from, when no turn has started it yet."),
};

export const ComposerDraftSchema = z.object({
    conversationId: ConversationIdSchema.describe("The conversation the words are for. It may not exist yet: a new chat's words are a draft before its first turn."),
    ...draftWords,
    since: z.number().describe("When the composer first held these words unsent, in milliseconds."),
    revision: z
        .number()
        .int()
        .positive()
        .describe("Moves with every write of any of your drafts. A write or a clear naming an older one is answered with the newer draft instead."),
});
export type ComposerDraft = z.infer<typeof ComposerDraftSchema>;

// A count of one person's drafts and marks moving, kept by the daemon for its run: what a write answers with, what a
// list was read at, and what a `drafts` push names (system-events.ts `draftsGeneration`).
const DraftsGenerationSchema = z.number().int().nonnegative();

export const ComposerDraftsSchema = z.object({
    drafts: z.array(ComposerDraftSchema).describe("Every draft you hold in this sandbox, newest first. Only your own: another member's unsent words are theirs."),
    revision: z
        .number()
        .int()
        .nonnegative()
        .optional()
        .describe(
            "The newest revision handed out when this list was read. A draft you hold at a revision past it was written after the read, so its absence here says nothing about it.",
        ),
    generation: DraftsGenerationSchema.optional().describe(
        "How many times your drafts and marks had moved in this sandbox's run when this list was read: everything up to it is in the list. Absent from a sandbox that does not count.",
    ),
    reactions: z
        .record(z.string(), z.array(AgentReactionSchema))
        .optional()
        .describe(
            "Your marks on conversations no turn has started yet (`agents.reactDraft`), by conversation, each mark wearing only you. Kept apart from the words: a conversation may carry marks with no draft at all. Absent from a sandbox that keeps none.",
        ),
});
export type ComposerDrafts = z.infer<typeof ComposerDraftsSchema>;

export const DraftWriteSchema = z.object({
    id: ConversationIdSchema.describe("The conversation the words are for."),
    ...draftWords,
    since: z.number().optional().describe("When the words were first held unsent. Leave it out to keep the draft's own, or to start it now."),
    base: z
        .number()
        .int()
        .positive()
        .optional()
        .describe(
            "The draft's revision these words were edited from. When the draft has been written since (another window, another device), nothing is written and the newer draft comes back with `conflict`, so no one's words are overwritten unseen. Leave it out to write a draft you have never read.",
        ),
});
export type DraftWrite = z.infer<typeof DraftWriteSchema>;

export const DraftWrittenSchema = z.object({
    draft: ComposerDraftSchema.optional().describe("The draft as it now stands. Absent when there is none: it was cleared, or sent, before this write arrived."),
    conflict: z
        .literal(true)
        .optional()
        .describe("Nothing was written: the draft had moved past `base`. Merge your words into this one and write again from its revision."),
    generation: DraftsGenerationSchema.optional().describe(
        "The count of your drafts' moves this write or clear made (the list's `generation` after it). Absent when it moved nothing.",
    ),
});
export type DraftWritten = z.infer<typeof DraftWrittenSchema>;

export const DraftClearSchema = z.object({
    id: ConversationIdSchema.describe("The conversation whose draft to clear."),
    revision: z
        .number()
        .int()
        .positive()
        .optional()
        .describe("Clear it only while it is still this revision, so words written since in another window survive. Leave it out to clear whatever is there."),
});
export type DraftClear = z.infer<typeof DraftClearSchema>;

// A MARK ON A CONVERSATION NOBODY HAS STARTED YET. The registry keeps a conversation's reactions (`agents.react`), and has
// no entry until the first turn, so until then the sandbox keeps the person's marks beside their draft: private as the
// draft is, never touched by a write or a clear of the words, and moved onto the conversation's own card by its first turn.
export const DraftReactionsSchema = z.object({
    reactions: z
        .array(AgentReactionSchema)
        .describe("Your marks on the conversation as they now stand, one entry per emoji in the order you first used them, each wearing only you. Empty once you have taken back the last one."),
});
export type DraftReactions = z.infer<typeof DraftReactionsSchema>;

// A partial answer lasts exactly as long as its parked question. Each person has their own revision on that request.
const questionIndex = z.string().regex(/^\d+$/);
export const QuestionDraftSchema = z.object({
    selections: z.record(questionIndex, z.array(z.string())),
    otherTexts: z.record(questionIndex, z.string().max(200_000)),
    otherFiles: z.record(questionIndex, z.array(z.object({ name: z.string(), path: z.string() })).max(ATTACHMENT_LIMIT)).optional(),
});
export type QuestionDraft = z.infer<typeof QuestionDraftSchema>;

export const QuestionDraftReadSchema = z.object({ requestId: z.string().min(1) });
export const QuestionDraftWriteSchema = QuestionDraftReadSchema.extend({
    base: z.number().int().nonnegative().describe("The revision edited, or zero for a question with no draft yet."),
    draft: QuestionDraftSchema,
});
export const QuestionDraftStateSchema = z.object({
    pending: z.boolean().describe("False once the question has settled. A late save cannot bring its draft back."),
    revision: z.number().int().nonnegative(),
    draft: QuestionDraftSchema.optional(),
    conflict: z.literal(true).optional().describe("Another window edited this answer first. The draft returned is the one to edit from now."),
});
export type QuestionDraftState = z.infer<typeof QuestionDraftStateSchema>;
