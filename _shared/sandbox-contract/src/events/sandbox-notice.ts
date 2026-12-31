import { z } from "zod";
import { HarnessProfileSchema } from "../models/harness/harness-profile.js";
import { TurnTimePartsSchema } from "../time/turn-time.js";

// When the daemon rebased a conversation's branch onto the main line: as its turn opened (`turn-open`), after the person
// answered a card it waited on (`answer`), or mid-turn between two of the agent's tool calls (`between-tools`), which the
// agent never waited for. The shinobi-society audit (2026-11-17): a mid-turn catch-up said "while this agent waited", and
// the agent hunted for what had reset its fix.
export const WorktreeSyncCauseSchema = z.enum(["turn-open", "answer", "between-tools"]);
export type WorktreeSyncCause = z.infer<typeof WorktreeSyncCauseSchema>;

// The sandbox's own notice rows (a land, a hold, a renewal, a stop), as a code and the facts they were worded from. The
// row's `text` stays the English sentence, which older apps, stored transcripts and agents reading their own history
// go on reading; `noticeCode` beside it is what lets an app say the same thing in the reader's language and words.
// Every sentence fits one row of a half-width chat, about 80 characters with its facts filled in (2026-11-20: a
// three-line rebase notice). What it would add beyond that belongs in the agent's prompt or behind a press, not here.

// On the wire a code is any string and its facts a flat record: a transcript page carrying a code newer than its reader
// still parses, and that reader draws `text`. The codes this build writes, with their facts typed, are
// SandboxNoticeSchema below.
export const NoticeCodeSchema = z.object({
    code: z.string().describe("Which of the sandbox's notices this row is, by name. A reader that does not know the name shows the row's text."),
    params: z
        .record(z.string(), z.union([z.string(), z.number(), z.boolean()]))
        .optional()
        .describe("The facts the notice was worded from, by name: counts, names, and the provider's own sentence where the notice quotes one."),
});
export type NoticeCode = z.infer<typeof NoticeCodeSchema>;

/** A failure's facts as every failure notice carries them (the `failure` params below), before the clause it adds. */
export interface FailureSaid {
    readonly message: string;
    readonly error?: string | undefined;
    readonly own?: boolean | undefined;
}

const count = z.number().int().nonnegative();

// A failure's own sentence, which the notice's clause follows, its failure code (`error`; absent for a failure nobody
// named), and whether the sandbox worded the sentence (`own`). Absent `own`, the sentence is the provider's or the
// harness's: a reader leads with its own line for the code and keeps those words behind a press.
const failure = {
    message: z.string(),
    error: z.string().optional(),
    own: z.boolean().optional(),
};

// The re-runs a resumed turn's row can name (events/resume.ts); a reason a reader does not know draws the row's text.
// `memory` (2026-11-05) is a turn the sandbox killed because it ran out of memory and sent again once memory had stayed
// free. Its own reason rather than `stopped`: filed there, its row read "the turn stopped short", which says nothing of
// why, nor that what it had left running is gone.
const ResumeNoticeReasonSchema = z.enum([
    "auth",
    "outage",
    "offline",
    "restart",
    "stopped",
    "memory",
    "limit",
    "switched",
    "carried",
    "trimmed",
    "summarized",
    "refused",
    "door",
    "overflow",
    "inputRefused",
    "flagged",
    "continued",
]);
export type ResumeNoticeReason = z.infer<typeof ResumeNoticeReasonSchema>;

// Every code this build writes, one per sentence shape, each with the facts that shape needs.
export const SandboxNoticeSchema = z.discriminatedUnion("code", [
    z.object({ code: z.literal("compacted") }),
    z.object({ code: z.literal("stopped") }),
    // The conversation's view of the workspace failed to come up, and `layers` of its dependency layers were set aside
    // for fresh ones before the turn went on (agent-events.ts workspace_repaired).
    z.object({ code: z.literal("workspaceRepaired"), params: z.object({ layers: count }) }),
    // The branch was rebased onto `commits` new commits, and/or could not be in the repos named in `blocked`; `cause` says
    // when (absent reads as a turn's opening, as before it was said), `base` the commit it now sits on.
    z.object({
        code: z.literal("synced"),
        params: z.object({ commits: count, blocked: z.string().optional(), cause: WorktreeSyncCauseSchema.optional(), base: z.string().optional() }),
    }),
    z.object({ code: z.literal("intoParent") }),
    z.object({ code: z.literal("intoParentClash"), params: z.object({ files: count }) }),
    z.object({ code: z.literal("landHeld") }),
    z.object({ code: z.literal("landConflict"), params: z.object({ files: count, repos: z.string() }) }),
    // `deps` dependencies the turn added or changed, installing now, or `queued` behind any other install.
    // `land` names this land, which a home conversation's card files its commit under (AgentSummary.commits).
    z.object({
        code: z.literal("landed"),
        params: z.object({ deps: count.optional(), queued: z.boolean().optional(), land: z.string().optional() }).optional(),
    }),
    z.object({ code: z.literal("retrying"), params: z.object({ ...failure, attempt: count, of: count }) }),
    z.object({ code: z.literal("retried"), params: z.object({ ...failure, made: count, of: count }) }),
    z.object({ code: z.literal("outageWaiting"), params: z.object(failure) }),
    // No internet connection: the turn goes on by itself once it is back, or where `press` waits for one, as the
    // conversation's answer to an outage says.
    z.object({ code: z.literal("offlineWaiting"), params: z.object({ ...failure, press: z.boolean().optional() }) }),
    z.object({ code: z.literal("renewing"), params: z.object(failure) }),
    z.object({ code: z.literal("renewalWithdrawn"), params: z.object(failure) }),
    z.object({ code: z.literal("reconnect"), params: z.object(failure) }),
    z.object({ code: z.literal("undelivered"), params: z.object({ ...failure, unattended: z.boolean().optional() }) }),
    // A door refusal that came after the turn had already run (a model refused on a later step): what it did stays, nothing is
    // held, and `switchModel` when another model gets past the refusal.
    z.object({ code: z.literal("stoppedPartway"), params: z.object({ ...failure, switchModel: z.boolean().optional() }) }),
    // A turn the sandbox kept whole, its message above; `memory` when a memory hold kept it.
    z.object({ code: z.literal("kept"), params: z.object({ ...failure, memory: z.boolean().optional() }) }),
    z.object({ code: z.literal("memoryHeld"), params: z.object(failure) }),
    // A failure the sandbox names by code and adds nothing to.
    z.object({ code: z.literal("failed"), params: z.object(failure) }),
    z.object({ code: z.literal("questionDismissed") }),
    z.object({ code: z.literal("planApproved") }),
    z.object({ code: z.literal("keptPlanning") }),
    // `note` is the agent's own words; `every` the interval, already worded ("5m").
    z.object({ code: z.literal("watching"), params: z.object({ note: z.string(), every: z.string() }) }),
    // The same for a time the agent set itself, which checks nothing: `after` is the wait, worded alike.
    z.object({ code: z.literal("timeSet"), params: z.object({ note: z.string(), after: z.string() }) }),
    z.object({ code: z.literal("restartInterrupted") }),
    // A turn that picked up a conversation the sandbox kept warm: `tokens` read from the cache ("305k"), or for
    // keptCold sent again, after `span` ("2h 5m") and `refreshes` refreshes.
    z.object({ code: z.literal("keptWarm"), params: z.object({ tokens: z.string(), span: z.string(), refreshes: count }) }),
    z.object({ code: z.literal("keptCold"), params: z.object({ tokens: z.string(), span: z.string(), refreshes: count }) }),
    // A turn sent thin for a small window ("16k") or on a harness profile that carries less than the full one: what was
    // left out, and whether the base instructions were swapped too. `window` is absent where the profile alone decided.
    z.object({
        code: z.literal("contextTrim"),
        params: z.object({ window: z.string().optional(), omitted: z.string().optional(), base: z.boolean(), profile: HarnessProfileSchema.optional() }),
    }),
    z.object({ code: z.literal("resumed"), params: z.object({ reason: ResumeNoticeReasonSchema }) }),
    // A Continue somebody scheduled, gone out by itself when its time came (the daemon's continuation.ts): `waited` how
    // long ago it was scheduled, already worded ("41h 3m"). The turn's own rows follow, whatever became of it.
    z.object({ code: z.literal("scheduledContinue"), params: z.object({ waited: z.string() }) }),
    // Where a long turn's wall time went (time/turn-time.ts), said at its end: `wallMs` and each part that took any, in
    // milliseconds.
    z.object({ code: z.literal("timeSpent"), params: TurnTimePartsSchema.extend({ wallMs: count }) }),
    // How a turn a spent allowance held continued the conversation (schemas/providers/handoff.ts): `tokens` the context
    // it started from and `from` the one carrying the session whole would have re-read (both worded, "118k"); `cleared`
    // older tool outputs a trimmed copy stubbed; `model` the one that wrote a summary. `fellBack` names the hand-off that
    // was asked for and could not be built, which then went on with the record's short hand-off instead.
    z.object({
        code: z.literal("handedOff"),
        params: z.object({
            mode: z.enum(["carry", "trim", "summary"]),
            tokens: z.string().optional(),
            from: z.string().optional(),
            cleared: count.optional(),
            model: z.string().optional(),
            fellBack: z.boolean().optional(),
            reason: z.string().optional(),
        }),
    }),
    // A long-lived conversation going on in a fresh session (schemas/providers/handoff.ts FreshStartSchema): `why` it did,
    // `from` the context the old session had grown to (worded, "182k"), `model` the one that wrote its summary, and
    // `summarized` false where it opened with the recent conversation alone, or, on a new topic, with no standing preferences.
    z.object({
        code: z.literal("freshStart"),
        params: z.object({
            why: z.enum(["budget", "cold", "asked", "topic", "cleared"]),
            from: z.string().optional(),
            model: z.string().optional(),
            summarized: z.boolean(),
        }),
    }),
    // A turn that went out on another provider, account, loop or model than the conversation's turn before it
    // (schemas/providers/switched.ts SwitchedSchema): `segment` what changed, `provider` the one it runs on now (an id),
    // `model` its model's id, `account` what the account is called in the sandbox, `loop` what its loop is called, and
    // `fresh` false where it went on in the same session on another model.
    z.object({
        code: z.literal("switched"),
        params: z.object({
            segment: z.enum(["provider", "account", "loop", "model"]),
            provider: z.string(),
            model: z.string().optional(),
            account: z.string().optional(),
            loop: z.string().optional(),
            fresh: z.boolean(),
        }),
    }),
    // The conversation moved to another account of its provider before its turn ran (the daemon's turn-plan.ts), why:
    // the account could not serve it (`refused`: its plan or organization does not allow it), the records call its
    // allowance used up (`spent`, which a person's own pick of it overrides), the people it works for may not use it
    // (`reach`), the conversation keeps off it (`avoided`), or its cache had expired and another account had clearly more
    // room (`cold`). `from` and `to` are the
    // accounts' own names, never ids; `said` is the provider's own sentence a refusal came with, or the records' reading.
    z.object({
        code: z.literal("accountMoved"),
        params: z.object({ why: z.enum(["refused", "spent", "reach", "avoided", "cold"]), from: z.string(), to: z.string(), said: z.string().optional() }),
    }),
    // An agent's own dependency install starting: into its conversation's own copy (`ownCopy`) or the main tree; the
    // workspace root (`root`) and up to three project folders named (`projects`, each with its slash, already joined),
    // and how many `more` were not named.
    z.object({
        code: z.literal("installing"),
        params: z.object({ ownCopy: z.boolean(), root: z.boolean().optional(), projects: z.string().optional(), more: count.optional() }),
    }),
]);
export type SandboxNotice = z.infer<typeof SandboxNoticeSchema>;

/** The wire form of one of this build's notices, facts nobody gave left off rather than sent as nothing. */
export const noticeCode = (notice: SandboxNotice): NoticeCode => {
    if (!("params" in notice) || notice.params === undefined) {
        return { code: notice.code };
    }
    const params = Object.fromEntries(
        Object.entries(notice.params).filter((entry): entry is [string, string | number | boolean] => entry[1] !== undefined),
    );
    return Object.keys(params).length === 0 ? { code: notice.code } : { code: notice.code, params };
};

/** One of this build's notices, read off a row; undefined for a row without one, or with a code or facts this build does not know. */
export const sandboxNoticeOf = (row: { readonly noticeCode?: NoticeCode | undefined }): SandboxNotice | undefined =>
    row.noticeCode === undefined ? undefined : SandboxNoticeSchema.safeParse(row.noticeCode).data;
