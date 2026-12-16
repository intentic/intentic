// undertakings: long work a client started, which the daemon does not run as a job of its own (a runner registration
// waited on by the browser, a fan-out over the owner's computers), kept here so that a reload, another window or another
// computer finds it still going. A client CLAIMS a key; while that claim runs, a second claim of the key is refused or
// joins it, so two machines never both start the same thing. The claimant reports how far it got, renews its lease by
// doing so, and settles the record with its outcome; a claimant that stops renewing is released as abandoned. Not an
// agent's jobs (its background processes) and not the daemon's processes: nothing runs here, the record only says what
// a client is doing. Where the work is a request the daemon serves, the client names the record on that request
// (UNDERTAKING_HEADER, protocol/headers.ts): while the daemon serves it the record holds without the client, and its end
// settles the record, so a client that reloaded or closed meanwhile still leaves the true outcome behind.
import { z } from "zod";

// What the work is about, as the client names it. A path of segments, as the editor's operations ledger keys its runs.
export const UndertakingKeySchema = z
    .string()
    .min(1)
    .max(400)
    .regex(/^[^\u0000-\u001f\u007f]+$/u)
    .describe(
        "What the work is about, as the client names it: a path of segments, such as `changes/push/web`. One record per key; an extension's keys are under `ext/<publisher.name>/`.",
    );

// The prefix every extension's keys live under: `ext/<publisher.name>/`. An extension token claims, reports, settles and
// reads only below its own.
export const UNDERTAKING_EXTENSION_ROOT = "ext";
export const extensionUndertakingRoot = (extension: string): string => `${UNDERTAKING_EXTENSION_ROOT}/${extension}`;

// Whether `key` is `scope` itself or a key below `<scope>/`.
export const undertakingWithin = (scope: string, key: string): boolean => key === scope || key.startsWith(`${scope}/`);

// running: its claimant is at it, and has renewed its lease in time
// done: the claimant settled it with an answer
// failed: the claimant settled it with a refusal
// abandoned: the claimant stopped renewing its lease, so nobody knows how it ended
export const UndertakingStateSchema = z.enum(["running", "done", "failed", "abandoned"]);
export type UndertakingState = z.infer<typeof UndertakingStateSchema>;

// Small JSON the client's own: where the work is now, or its answer. Bounded, since every window reads every record.
const boundedJson = (most: number, what: string) =>
    z
        .json()
        .refine((value) => JSON.stringify(value).length <= most, { message: `${what} must be at most ${most} characters of JSON` });

const ProgressSchema = boundedJson(16 * 1024, "progress").describe(
    "Where the work is now, in the client's own shape (a sentence, a step, a count): whatever the claimant last reported.",
);
const LineSchema = z.string().max(2000);

// The sentence a refusal is said in: the app's own title, and the cause where it says more.
const FAILURE_TITLE_MOST = 500;
const FAILURE_DETAIL_MOST = 4000;
export const UndertakingFailureSchema = z.object({
    title: z.string().min(1).max(FAILURE_TITLE_MOST).describe("The client's own sentence for the refusal."),
    detail: z.string().max(FAILURE_DETAIL_MOST).optional().describe("The cause, where it says more than the title."),
});
export type UndertakingFailure = z.infer<typeof UndertakingFailureSchema>;

/**
 * A refusal as the editor words a caught one (its `noticeFrom`): the client's own sentence as the title, and the
 * refusal's message as the detail unless it is empty or says the title again. How the daemon settles a record whose
 * request it served ended in a refusal, so a reader sees what the client would have said.
 */
export const undertakingFailure = (sentence: string, message: string): UndertakingFailure => {
    const title = sentence.slice(0, FAILURE_TITLE_MOST);
    return message === "" || message === sentence ? { title } : { title, detail: message.slice(0, FAILURE_DETAIL_MOST) };
};

// The most lines a record keeps: the newest, as the claimant reported them.
export const UNDERTAKING_LINES_KEPT = 100;

// The lease a claim gets when it names none, and the longest it may name. Work that is one request the daemon serves
// needs no long one: the request names the record (UNDERTAKING_HEADER) and holds it while it runs. Work the client drives
// itself (a loop in the page) names a short one, since that work stops with the page.
export const UNDERTAKING_LEASE_DEFAULT_MS = 30_000;
export const UNDERTAKING_LEASE_MIN_MS = 5_000;
export const UNDERTAKING_LEASE_MAX_MS = 30 * 60_000;

export const UndertakingSchema = z.object({
    key: UndertakingKeySchema,
    id: z.string().describe("This claim's id: a key claimed again once its record settled is another undertaking with another id."),
    what: z.string().describe('What the work is, in the present tense, as its claimant said it: "Adding runner omen".'),
    tag: z.string().optional().describe("The claimant's own word for which of its acts this is, where one subject takes several."),
    state: UndertakingStateSchema.describe("Where it is: running, settled with an answer or a refusal, or abandoned by a claimant that stopped renewing."),
    progress: ProgressSchema.optional(),
    lines: z.array(LineSchema).describe(`The work's own output as its claimant reported it, the newest ${UNDERTAKING_LINES_KEPT} lines.`),
    value: z.json().optional().describe("The answer it settled with, in the client's own shape. Only on a record that is done."),
    failure: UndertakingFailureSchema.optional().describe("The refusal it settled with. Only on a record that failed."),
    mine: z.boolean().describe("Claimed by the same person or program as the reader: their own work, found again."),
    startedAt: z.number().describe("When it was claimed, in milliseconds on the sandbox's clock."),
    updatedAt: z.number().describe("When its claimant last reported, renewed or settled it."),
    endedAt: z.number().optional().describe("When it settled or was abandoned. Absent while it runs."),
    expectedMs: z.number().optional().describe("How long it should take, as its claimant declared, for a progress readout."),
    giveUpMs: z.number().optional().describe("When its claimant stops waiting on it, as declared."),
    leaseUntil: z.number().optional().describe("While it runs: when it is released as abandoned unless its claimant reports or renews first."),
    keptUntil: z.number().optional().describe("Once settled: when the sandbox forgets it."),
});
export type Undertaking = z.infer<typeof UndertakingSchema>;

export const UndertakingsQuerySchema = z.object({
    under: z
        .string()
        .max(400)
        .optional()
        .describe("Only the records whose key is this or below it (`<under>/…`). Absent: every record the caller may read."),
});
export type UndertakingsQuery = z.infer<typeof UndertakingsQuerySchema>;

export const UndertakingsSchema = z.object({
    undertakings: z.array(UndertakingSchema).describe("Running records and those settled recently, oldest claim first."),
    now: z.number().describe("The sandbox's clock as it answered, in milliseconds, for reading `leaseUntil` and `keptUntil`."),
});
export type Undertakings = z.infer<typeof UndertakingsSchema>;

export const UndertakingClaimSchema = z.object({
    key: UndertakingKeySchema,
    what: z.string().min(1).max(300).describe('What the work is, in the present tense: "Adding runner omen".'),
    tag: z.string().max(300).optional().describe("The client's own word for which of its acts this is."),
    progress: ProgressSchema.optional(),
    expectedMs: z.number().int().positive().optional().describe("How long it should take, for every reader's progress readout."),
    giveUpMs: z.number().int().positive().optional().describe("When the claimant stops waiting on it."),
    leaseMs: z
        .number()
        .int()
        .min(UNDERTAKING_LEASE_MIN_MS)
        .max(UNDERTAKING_LEASE_MAX_MS)
        .optional()
        .describe(
            `How long the record stays running without hearing from its claimant before it is released as abandoned; ${UNDERTAKING_LEASE_DEFAULT_MS} ms unless said. Each report renews it, and a request naming the record (the x-intentic-undertaking header) holds it for as long as the daemon serves it. Name the time the work could still be going without this client: short for work the client drives; work that is one request the daemon serves needs no more than the default.`,
        ),
    join: z
        .boolean()
        .optional()
        .describe("With a claim of the key still running: join it (answered `joined`, with its record) rather than be refused."),
    failed: z
        .string()
        .min(1)
        .max(FAILURE_TITLE_MOST)
        .optional()
        .describe(
            "The client's own sentence for a refusal of this work, which the daemon settles the record with (the refusal's message as its detail) when a request it served for the record ends in one. Absent: `what` is said instead.",
        ),
});
export type UndertakingClaim = z.infer<typeof UndertakingClaimSchema>;

export const UndertakingClaimAnswerSchema = z.object({
    claim: z
        .enum(["claimed", "joined", "refused"])
        .describe(
            "claimed: the key is this caller's now, and `lease` is what it reports and settles with. joined: a claim was running and the caller asked to join it. refused: a claim was running, and nothing started.",
        ),
    undertaking: UndertakingSchema.describe("The record as it stands: this caller's new claim, or the running one it joined or was refused by."),
    lease: z
        .string()
        .optional()
        .describe("Only when claimed: the claimant's own token, which reports and settles name. Nobody else is ever handed it."),
    serves: z
        .literal(true)
        .optional()
        .describe(
            "Only when claimed, by a daemon that serves a record named on the request doing its work: the x-intentic-undertaking header, `lease` its value. Absent, the daemon predates it and its preflight refuses the header, so a client names the record on no request.",
        ),
});
export type UndertakingClaimAnswer = z.infer<typeof UndertakingClaimAnswerSchema>;

const HeldSchema = z.object({
    key: UndertakingKeySchema,
    lease: z.string().min(1).max(200).describe("The token the claim was answered with."),
});

export const UndertakingReportSchema = HeldSchema.extend({
    progress: ProgressSchema.optional().describe("Where the work is now; absent keeps what was last reported."),
    lines: z.array(LineSchema).max(UNDERTAKING_LINES_KEPT).optional().describe("Lines of output heard since the last report, oldest first."),
});
export type UndertakingReport = z.infer<typeof UndertakingReportSchema>;

// The most JSON a settled record's answer holds; a larger answer settles it with none.
export const UNDERTAKING_VALUE_MOST = 64 * 1024;

export const UndertakingOutcomeSchema = z.discriminatedUnion("state", [
    z.object({
        state: z.literal("done"),
        value: boundedJson(UNDERTAKING_VALUE_MOST, "value").optional().describe("The answer, in the client's own shape."),
    }),
    z.object({ state: z.literal("failed"), failure: UndertakingFailureSchema }),
]);
export type UndertakingOutcome = z.infer<typeof UndertakingOutcomeSchema>;

export const UndertakingSettleSchema = HeldSchema.extend({
    outcome: UndertakingOutcomeSchema.describe("How it ended: with an answer, or with a refusal."),
});
export type UndertakingSettle = z.infer<typeof UndertakingSettleSchema>;

export const UndertakingHeldSchema = z.object({
    undertaking: UndertakingSchema.describe("The record as it stands after the report or the settle."),
});
export type UndertakingHeld = z.infer<typeof UndertakingHeldSchema>;
