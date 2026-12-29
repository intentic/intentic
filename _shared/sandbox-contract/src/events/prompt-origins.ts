import { z } from "zod";

// What reached a conversation as a prompt, and what came with one, as its user row carries it: a watch, a need or another
// agent that woke it, and the file a person was looking at when they wrote it. Re-exported by transcript.ts.

// Every ending that wakes a conversation off a condition watch; composing and parsing the wake is watch-wake.ts.
export const WatchOutcomeSchema = z.enum(["met", "timeout", "restart-expired", "broken", "due"]);
export type WatchOutcome = z.infer<typeof WatchOutcomeSchema>;

// A condition watch waking the conversation, as the row carries it. The wake arrives as an ordinary turn prompt that
// nobody typed, so the row keeps that prompt verbatim rather than a summary of it.
export const TranscriptWatchWakeSchema = z.object({
    outcome: WatchOutcomeSchema.describe(
        "How the watch ended: the condition held, the deadline passed, a restart cut it short, its check could not run any more, or a time the agent set itself came (`due`).",
    ),
    note: z.string().describe("The agent's own line on what it was waiting for."),
    elapsed: z
        .string()
        .describe("How long the watch stood, already worded ('43m'): carried rather than recomputed, since the arming instant is not on the row."),
    sent: z.string().describe("The whole prompt the model was woken with, disclosed under the row."),
});
export type TranscriptWatchWake = z.infer<typeof TranscriptWatchWakeSchema>;

// A need's answer that reached this conversation as a prompt (need-wake.ts); the row keeps the prompt and names the need.
export const TranscriptNeedWakeSchema = z.object({
    outcome: z.enum(["met", "declined"]).describe("How the need ended: a person gave it, or said no."),
    title: z.string().describe("The need, as its card leads with it."),
    id: z.string().describe("The need's handle, which its live card is keyed by."),
    sent: z.string().describe("The whole prompt the model received, disclosed under the row."),
});
export type TranscriptNeedWake = z.infer<typeof TranscriptNeedWakeSchema>;

// The other sandbox a peer's words came from (sandbox-words.ts): a contact's task, a follow-up to one, or a note queued
// into a running conversation.
export const TranscriptSandboxSenderSchema = z.object({
    sent: z.enum(["task", "followUp", "note"]).describe("What it sent: a task it handed over, a follow-up to one, or a note into a running conversation."),
    address: z.string().optional().describe("The sandbox's address, where the words name one: a contact's."),
    person: z.string().optional().describe("The person the sandbox acted for, where it was not acting for itself."),
    files: z.number().int().optional().describe("How many files a note left waiting in Messages."),
});
export type TranscriptSandboxSender = z.infer<typeof TranscriptSandboxSenderSchema>;

// Another agent's words that reached this conversation as a prompt; the row keeps the prompt and names the sender.
export const TranscriptAgentWordsSchema = z.object({
    kind: z.enum(["peer", "child"]).describe("Who sent it: another conversation in the workspace, another sandbox's agent (`sandbox`), or a subagent this one started."),
    from: z.string().describe("The sending conversation's id; for another sandbox its address, or its name where the words give no address."),
    title: z.string().optional().describe("The sender's title, when it had one; another sandbox's name here."),
    sandbox: TranscriptSandboxSenderSchema.optional().describe("The other sandbox a peer's words came from; absent for a conversation in this workspace."),
    failed: z.boolean().optional().describe("A child's report on a turn that failed rather than finished."),
    stopped: z.boolean().optional().describe("A child's report on a turn somebody stopped rather than one that finished."),
    machine: z.string().optional().describe("The runner a child's turn ran on; absent for a child that ran in this sandbox."),
    review: z
        .enum(["review", "test"])
        .optional()
        .describe("A child's report from a code review or test pass a person opened on this conversation's work, not a subagent it spawned."),
    sent: z.string().describe("The whole prompt the model received, disclosed under the row."),
});
export type TranscriptAgentWords = z.infer<typeof TranscriptAgentWordsSchema>;

// What the sandbox told a conversation about one of its subagents between the start and the report (child-news.ts): a
// move, a stop, a restart, a message that did not go. The parent reads it as a prompt; the row keeps that prompt and
// names the subagent, so a reader never draws it as the owner's own words.
export const ChildNewsKindSchema = z.enum([
    "movedHere",
    "stopped",
    "restarted",
    "otherModel",
    "fellBack",
    "working",
    "notStarted",
    "allowed",
    "messageLost",
    "answerLost",
    "question",
    "landed",
    "landConflict",
    "drift",
    "waiting",
]);
export type ChildNewsKind = z.infer<typeof ChildNewsKindSchema>;

// How a sibling a subagent was told to start after keeps it from starting by itself (child-after.ts): its work waits on
// its branch, or it ended without its work in.
export const ChildBlockerStandsSchema = z.enum(["held", "failed", "cancelled", "gone"]);
export type ChildBlockerStands = z.infer<typeof ChildBlockerStandsSchema>;

export const ChildBlockerSchema = z.object({
    child: z.string().describe("The sibling's id."),
    stands: ChildBlockerStandsSchema.describe("Why it keeps the subagent waiting."),
});
export type ChildBlocker = z.infer<typeof ChildBlockerSchema>;

export const TranscriptChildNewsSchema = z.object({
    kind: ChildNewsKindSchema.describe("What became of the subagent."),
    from: z.string().describe("The subagent's id."),
    title: z.string().optional().describe("The subagent's title, when the news named one."),
    runner: z.string().optional().describe("The runner it could not start on (movedHere)."),
    model: z.string().optional().describe("The model it runs on now, where that is the news (otherModel, fellBack)."),
    blockers: z.array(ChildBlockerSchema).optional().describe("The siblings that keep it from starting by itself, and how each stands (waiting)."),
    cause: z
        .string()
        .optional()
        .describe("Why, in the sandbox's own words, where the news says: the same words for every subagent one cause hit, so a reader says it once."),
    sent: z.string().describe("The whole prompt the model received, disclosed under the row."),
});
export type TranscriptChildNews = z.infer<typeof TranscriptChildNewsSchema>;

// How a background job is going, said to the agent while its turn runs (arrivals/job-news.ts). The record keeps it as the
// prompt it was; a reader draws it on the job's own row, never as a row of words between the agent's.
export const TranscriptJobNewsSchema = z.object({
    job: z.string().describe("The job's id, which its own row (`backgroundJob`) carries too."),
    label: z.string().describe("What the job is called, as its own row says it."),
    elapsed: z.string().describe("How long it had run, already worded ('51s', '3m')."),
    output: z.string().optional().describe("What it printed since the news before, its last lines; absent when it printed nothing."),
    skipped: z.number().int().optional().describe("New lines printed before `output` that it leaves out."),
    waiting: z.string().optional().describe("The program blocked reading its terminal, where the job sits at a prompt."),
    sent: z.string().describe("The whole prompt the model received."),
});
export type TranscriptJobNews = z.infer<typeof TranscriptJobNewsSchema>;

// What a user row says the person was looking at when they sent it (the composer's "Viewing" chip): the file and the
// selected lines, never the selected text, which rode that one prompt and is not worth keeping on every copy of the row.
export const TranscriptEditorContextSchema = z.object({
    file: z.string().describe("The file open in the editor, as a workspace path."),
    startLine: z.number().int().min(1).optional().describe("First selected line, counting from one."),
    endLine: z.number().int().min(1).optional().describe("Last selected line, counting from one."),
});
export type TranscriptEditorContext = z.infer<typeof TranscriptEditorContextSchema>;

// The pointer a sent editor context leaves on its row: its file and lines, the selection's text dropped.
export const editorContextPointer = (context: TranscriptEditorContext): TranscriptEditorContext => {
    const pointer: TranscriptEditorContext = { file: context.file };
    if (context.startLine !== undefined) {
        pointer.startLine = context.startLine;
    }
    if (context.endLine !== undefined) {
        pointer.endLine = context.endLine;
    }
    return pointer;
};
