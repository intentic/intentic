import { z } from "zod";
import { AskQuestionSchema } from "../events/requests.js";
import { entryId } from "./internal.js";

// WHAT ONE SANDBOX MAY ASK OF ANOTHER beyond a message: a task handed over, its records read, a command run or a file
// written there. Contacts carry these shapes (s2s-wire.ts: a task and a follow-up as messages, the rest as calls), named
// for the links that carried them first. Everything the taking side does is decided there, by the grants on its own
// contact: which role a task wears, whether each waits for its owner, how many turns an hour. The asking side only asks,
// reads and stops, and operates the other sandbox only while a grant there says it may (`operate`).

// How many sandboxes a task may have crossed before the one it is asking across. A task a person started is at 0; a sandbox
// that took a task and hands part of it on asks at 1. Past this the asking sandbox refuses before it calls, and the taking
// sandbox refuses again, so two sandboxes cannot hand one task back and forth for ever.
export const LINK_MAX_HOPS = 2;
// The ceiling an hourly allowance of turns may be set to, and what a task grant is made with when its owner names none.
export const LINK_TURNS_PER_HOUR_MAX = 120;
export const LINK_TURNS_PER_HOUR_DEFAULT = 20;

// THE TERMS OF A TASK, set on the taking side and enforced there: what the asking side is told, never what it decides.
// A contact's task grant is these (s2s-identity.ts S2sTaskGrantSchema).
export const LinkTermsSchema = z.object({
    actsAs: entryId
        .optional()
        .describe(
            "The role every task it hands over wears: its accounts, its shelves, its folders, its model. Absent, the task runs with no signed-in account and the full toolbox, as any unattended wake does.",
        ),
    // Who its tasks act for (schemas/services.ts), the hard half beside the role's posture.
    runAs: entryId
        .optional()
        .describe(
            "The service every task it hands over acts as: whose authority it uses, held to that service's access profile. Absent means this sandbox's owner, limited only by the role.",
        ),
    approve: z
        .boolean()
        .describe("Each new task waits for this sandbox's owner to allow it before anything runs. Follow-up messages to a task already allowed do not.")
        .default(false),
    turnsPerHour: z
        .number()
        .int()
        .min(1)
        .max(LINK_TURNS_PER_HOUR_MAX)
        .describe("How many turns its tasks may start in an hour, new tasks and follow-ups alike. Words said into a turn already running are not counted.")
        .default(LINK_TURNS_PER_HOUR_DEFAULT),
    // One sandbox directing another (2026-12-26). Without it a task is an outside party's words: its turn starts no
    // subagents and asks before it acts on them, which is right for a stranger and leaves an owner's own second sandbox
    // unable to do the work.
    control: z
        .boolean()
        .optional()
        .describe(
            "The contact directs this sandbox: its tasks and follow-ups are taken as the owner's own words (on a person's contact, that person's) rather than as outside content, unless its own turn had taken some in.",
        ),
});
export type LinkTerms = z.infer<typeof LinkTermsSchema>;

// One task, opening one conversation (a `task` message). `requestId` is the asking side's own id for it: asking
// again under the same id answers with what became of the first ask, so a lost answer never opens a second conversation.
export const LinkTaskSchema = z.object({
    requestId: z
        .string()
        .min(1)
        .max(100)
        .regex(/^[A-Za-z0-9][A-Za-z0-9_.:-]*$/),
    task: z.string().min(1).max(60_000).describe("The whole task, self-contained: the taking agent sees nothing else."),
    title: z.string().max(80).optional().describe("A one-line name for the conversation it opens."),
    hops: z.number().int().min(0).max(10).default(0).describe("How many sandboxes the task already crossed before this one."),
    tainted: z
        .string()
        .max(500)
        .optional()
        .describe("What outside content the asking turn had taken in, when it had: the taking turn carries it on."),
    from: z
        .object({
            conversation: z.string().max(100).optional(),
            title: z.string().max(200).optional(),
        })
        .optional()
        .describe("The asking conversation, for the taking sandbox's own record."),
});
export type LinkTask = z.infer<typeof LinkTaskSchema>;

// Where a linked task stands, as the asking side reads it.
// held: waiting for the taking sandbox's owner to allow it. running: a turn is working on it. blocked: parked on a card;
// `question` carries one the asking agent may answer, anything else waits for the taking sandbox's owner. finished: its
// last turn ended, `report` is what it said. failed: its last turn failed. declined: the owner said no. stopped: the
// asking side stopped it, or its owner did.
export const LinkTaskStateSchema = z.enum(["held", "running", "blocked", "finished", "failed", "declined", "stopped"]);
export type LinkTaskState = z.infer<typeof LinkTaskStateSchema>;

export const LinkQuestionSchema = z.object({
    requestId: z.string(),
    questions: z.array(AskQuestionSchema),
});
export type LinkQuestion = z.infer<typeof LinkQuestionSchema>;

// Where what a task changed stands over there, which its turn ending does not say (2026-12-26).
export const LinkLandingSchema = z
    .enum(["landed", "waiting", "conflict"])
    .describe(
        "Where what the task changed stands: `landed` in that sandbox's workspace; `waiting` in its own copy for somebody there, or that sandbox's own rule, to land it; `conflict`, held off by other work there.",
    );
export type LinkLanding = z.infer<typeof LinkLandingSchema>;

export const LinkWorkersSchema = z
    .object({
        working: z.number().int().min(0).describe("How many are at work now."),
        started: z.number().int().min(0).describe("How many it has started, at any depth."),
    })
    .describe("The subagents the task started over there.");
export type LinkWorkers = z.infer<typeof LinkWorkersSchema>;

export const LinkTaskStatusSchema = z.object({
    conversationId: z.string(),
    state: LinkTaskStateSchema,
    title: z.string().optional(),
    report: z.string().optional().describe("The last settled turn's closing message, whole."),
    question: LinkQuestionSchema.optional(),
    waitingOn: z.string().optional().describe("What a blocked task waits on when it is not a question the asking agent may answer."),
    error: z.string().optional(),
    tainted: z
        .string()
        .max(500)
        .optional()
        .describe("What outside content the task's own turn had taken in, when it had: an asking sandbox that directs this one carries it on with the report."),
    landing: LinkLandingSchema.optional().describe("Absent while it runs, and when it changed nothing."),
    workers: LinkWorkersSchema.optional().describe("Absent when it started none. A task whose turn ended while some still work reads `running`: their reports open its next turn."),
    // Moves every time the task's state does, so a long poll can wait for a version it has not seen. A status under a
    // version already read brings only a moved `landing` or `workers`.
    version: z.number().int().nonnegative(),
    updatedAt: z.number(),
});
export type LinkTaskStatus = z.infer<typeof LinkTaskStatusSchema>;

// Follow-up words, said into the running turn or opening the next one (a `task-message` message).
export const LinkMessageSchema = z.object({
    message: z.string().min(1).max(60_000),
    messageId: z.string().min(1).max(128).optional(),
    tainted: z.string().max(500).optional(),
});
export type LinkMessage = z.infer<typeof LinkMessageSchema>;

// Picks for the question the task is parked on, and only a question.
export const LinkAnswerSchema = z.object({
    requestId: z.string().min(1),
    answers: z.record(z.string(), z.array(z.string())),
});
export type LinkAnswer = z.infer<typeof LinkAnswerSchema>;

/* OPERATING ANOTHER SANDBOX (the `operate` grant): the asking sandbox acting here as this sandbox's owner does in their own
   terminal, while its contact's grants allow it. Every door runs in the main checkout, as root or inside the jail a person's
   shell gets while conversations here can be private, and answers `jailed` so the asking agent knows which. */

// The longest a command may run, and what it is given when the asking side names nothing.
export const LINK_EXEC_TIMEOUT_S_MAX = 600;
export const LINK_EXEC_TIMEOUT_S_DEFAULT = 120;
// How long one call may be held for a command to end: under every edge's own patience, so a long command is followed by
// reading it again (`exec.read`) rather than by one request held for minutes.
export const LINK_OPERATE_WAIT_S_MAX = 25;
// The most a written file may hold, and the most a command's input may carry.
export const LINK_WRITE_MAX_BYTES = 2_000_000;

const OperateFromSchema = z
    .object({
        conversation: z.string().max(100).optional(),
        title: z.string().max(200).optional(),
    })
    .optional()
    .describe("The asking conversation, for this sandbox's log of what the contact did.");

const operatePath = z.string().min(1).max(4_096).describe("Absolute, or relative to the workspace root.");

// One command line, run by bash as a login shell.
export const LinkExecSchema = z.object({
    command: z.string().min(1).max(60_000),
    cwd: operatePath.optional().describe("Where it runs: absolute, or relative to the workspace root, which is the default."),
    timeoutS: z.number().int().min(1).max(LINK_EXEC_TIMEOUT_S_MAX).default(LINK_EXEC_TIMEOUT_S_DEFAULT),
    waitS: z
        .number()
        .int()
        .min(0)
        .max(LINK_OPERATE_WAIT_S_MAX)
        .default(LINK_OPERATE_WAIT_S_MAX)
        .describe("How long this call may be held for the command to end; past it the answer says `running`."),
    from: OperateFromSchema,
});
export type LinkExec = z.infer<typeof LinkExecSchema>;

// running: still going. exited: ended on its own (exitCode, or signal when something killed it). timeout: ended at its
// deadline. stopped: the asking side stopped it. failed: it could not start, or this sandbox could not place it.
export const LinkExecStateSchema = z.enum(["running", "exited", "timeout", "stopped", "failed"]);
export type LinkExecState = z.infer<typeof LinkExecStateSchema>;

export const LinkExecStatusSchema = z.object({
    id: z.string().describe("The command's id here, to read it again or stop it."),
    state: LinkExecStateSchema,
    exitCode: z.number().int().optional(),
    signal: z.string().optional(),
    stdout: z.string().describe("Its standard output so far, the end kept when it ran long."),
    stderr: z.string(),
    truncated: z.boolean().describe("Whether either stream ran past what is kept, its beginning dropped."),
    error: z.string().optional().describe("Why it could not start, when it could not."),
    cwd: z.string(),
    jailed: z.boolean().describe("Whether it ran inside the jail a person's shell gets here (no history volume), rather than as root."),
    startedAt: z.number(),
    endedAt: z.number().optional(),
});
export type LinkExecStatus = z.infer<typeof LinkExecStatusSchema>;

// A file's lines, or a directory's listing.
export const LinkReadSchema = z.object({
    path: operatePath,
    offset: z.number().int().min(1).optional().describe("The line to start from, counting from 1."),
    limit: z.number().int().min(1).max(20_000).optional().describe("How many lines (default 2000)."),
    from: OperateFromSchema,
});
export type LinkRead = z.infer<typeof LinkReadSchema>;

export const LinkReadAnswerSchema = z.object({
    path: z.string(),
    kind: z.enum(["file", "directory"]),
    content: z.string().describe("The lines asked for, or the directory's `ls -la`."),
    bytes: z.number().int().nonnegative().optional().describe("The file's whole size."),
    lines: z.number().int().nonnegative().optional().describe("How many lines the whole file has."),
    binary: z.boolean().optional().describe("The file is not text; `content` is empty."),
    truncated: z.boolean().describe("Whether the file goes on past the lines answered (read on with `offset`), or the answer was cut at its size."),
    jailed: z.boolean(),
});
export type LinkReadAnswer = z.infer<typeof LinkReadAnswerSchema>;

// A file's whole new contents, its folders made as needed.
export const LinkWriteSchema = z.object({
    path: operatePath,
    content: z.string().max(LINK_WRITE_MAX_BYTES),
    from: OperateFromSchema,
});
export type LinkWrite = z.infer<typeof LinkWriteSchema>;

export const LinkWriteAnswerSchema = z.object({
    path: z.string(),
    bytes: z.number().int().nonnegative(),
    jailed: z.boolean(),
});
export type LinkWriteAnswer = z.infer<typeof LinkWriteAnswerSchema>;
