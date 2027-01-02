// backlogs: a long list worked through in batches, by one chat, at a pace its owner sets
import { z } from "zod";
import { ConversationIdSchema } from "./agent.js";
import { AgentNextSchema, type AgentNext } from "./agent-next.js";
import { entryId } from "./internal.js";
import { ClockTimeSchema } from "./when-away.js";

/* A BACKLOG is anything that arrives faster than one agent run gets through: commits of another project, articles, posts,
   videos, findings. Whatever finds them adds items; one chat takes them a batch at a time, each batch read fresh, and
   records what came of each. The brief says what to do with an item, so nothing here knows what an item is. */

// `ask`: only a person can decide it. Their yes puts it back to `waiting`, marked `approved`.
export const BacklogItemStateSchema = z.enum(["waiting", "working", "done", "nothing", "ask"]);
export type BacklogItemState = z.infer<typeof BacklogItemStateSchema>;

export const BACKLOG_ITEM_ID_MAX = 200;
const itemId = z.string().min(1).max(BACKLOG_ITEM_ID_MAX).describe("What names the item at its source (a commit, a link, a video's id). One already on the list is not added again.");
const note = z.string().max(1000).describe("What came of it, in a line or two.");

const ItemFieldsSchema = z.object({
    id: itemId,
    title: z.string().min(1).max(300).describe("The item in a few words, as its source calls it."),
    url: z.url({ protocol: /^https?$/ }).max(2000).optional().describe("Where to read it."),
    group: z.string().min(1).max(80).optional().describe("Where it came from (a repository, a channel, an author), so one source can be worked through alone."),
    at: z.number().int().nonnegative().describe("When it appeared at its source, in milliseconds. The order the list is worked through in."),
    rank: z.number().optional().describe("How much it matters, higher first, for a list worked through best first."),
    detail: z.string().max(4000).optional().describe("Anything the agent needs to work on it beside its title and link."),
});

export const BacklogItemSchema = ItemFieldsSchema.extend({
    state: BacklogItemStateSchema,
    note: note.optional(),
    conversationId: ConversationIdSchema.optional().describe("The chat that last worked on it."),
    settledAt: z.number().int().optional(),
    tries: z.number().int().nonnegative().describe("Batches it was in that ended without saying what came of it."),
    approved: z.literal(true).optional().describe("A person said to go ahead after an agent asked."),
});
export type BacklogItem = z.infer<typeof BacklogItemSchema>;

// `state` lets a list that was kept elsewhere arrive with what was already settled there.
export const BacklogItemAddSchema = ItemFieldsSchema.extend({
    at: ItemFieldsSchema.shape.at.optional().describe("When it appeared at its source, in milliseconds. Left out: now."),
    state: BacklogItemStateSchema.exclude(["working"]).optional().describe("What is already known of it. Left out: waiting."),
    note: note.optional(),
});
export type BacklogItemAdd = z.infer<typeof BacklogItemAddSchema>;

export const BacklogMonthSchema = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, "A month as YYYY-MM.");

// What ends a run of batches by itself. A month also narrows it: only items up to its end are taken.
export const BacklogUntilSchema = z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("batches"), left: z.number().int().min(1).max(500).describe("Batches still to run.") }),
    z.object({ kind: z.literal("time"), at: z.number().int().positive().describe("No batch starts from this moment on, in milliseconds.") }),
    z.object({ kind: z.literal("month"), month: BacklogMonthSchema.describe("The last month, UTC, whose items are taken.") }),
]);
export type BacklogUntil = z.infer<typeof BacklogUntilSchema>;

export const BacklogPaceSchema = z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("off") }),
    z.object({ kind: z.literal("daily"), at: ClockTimeSchema.describe("One batch a day at this time, on the sandbox's clock.") }),
    z.object({
        kind: z.literal("going"),
        until: BacklogUntilSchema.optional().describe("Left out: batch after batch for as long as anything waits, and again as more arrives."),
    }),
]);
export type BacklogPace = z.infer<typeof BacklogPaceSchema>;

export const BacklogOrderSchema = z.enum(["oldest", "newest", "top"]);
export type BacklogOrder = z.infer<typeof BacklogOrderSchema>;

export const BACKLOG_BATCH_DEFAULT = 5;

// What a backlog is, as somebody wrote it; how fast it goes is kept apart, since that changes with every batch.
export const BacklogSchema = z.object({
    id: entryId,
    title: z.string().min(1).max(80).describe("What it is called on the board."),
    brief: z.string().min(1).max(8000).describe("What to do with each item, and what counts as done, as nothing to do, and as a question for you."),
    batch: z.number().int().min(1).max(50).default(BACKLOG_BATCH_DEFAULT).describe("How many items one batch takes."),
    order: BacklogOrderSchema.default("oldest").describe("Which items go first: the oldest, the newest, or the highest `rank`."),
    actsAs: entryId.optional().describe("Which role the batches act as. Without one they reach no signed-in account."),
});
export type Backlog = z.infer<typeof BacklogSchema>;

// WHAT THE DRIVING SESSION IS DOING WHILE A BATCH IS OPEN ON THE LEDGER. A batch's turn that hits a spent allowance or an
// outage is held by its conversation (AgentNext, resume.held) and re-run later — the ledger's batch stays open the whole
// wait, so batchNow alone cannot tell a turn running from a turn parked. The daemon reads the session's live facts:
// `live` when a run is in flight in it now, else `next` (what starts it again by itself, absent where only a person's press does).
export type BatchSession = { readonly live: true } | { readonly live: false; readonly next?: AgentNext };

export const BacklogStandingSchema = z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("running"), settled: z.number().int().nonnegative(), of: z.number().int().nonnegative(), last: z.boolean() }),
    z.object({
        kind: z.literal("held").describe("A batch is open on the list, and its session is not running a turn: held for its re-run or waiting on a person."),
        settled: z.number().int().nonnegative(),
        of: z.number().int().nonnegative(),
        next: AgentNextSchema.optional().describe("What moves the session on by itself (its re-run's instant, or memory room); absent where it waits on a person's press."),
    }),
    z.object({ kind: z.literal("waits"), at: z.number() }),
    z.object({ kind: z.literal("soon") }),
    z.object({ kind: z.literal("caughtUp") }),
    z.object({ kind: z.literal("off") }),
]);
export type BacklogStanding = z.infer<typeof BacklogStandingSchema>;

export const BacklogSummarySchema = BacklogSchema.omit({ brief: true }).extend({
    pace: BacklogPaceSchema,
    group: z.string().optional().describe("The one source it is kept to now."),
    counts: z.record(BacklogItemStateSchema, z.number().int().nonnegative()).describe("How many items stand where, in the source it is kept to."),
    groups: z.array(z.object({ name: z.string(), waiting: z.number().int().nonnegative() })).describe("Every source it has items from, most waiting first."),
    months: z.array(z.object({ month: BacklogMonthSchema, waiting: z.number().int().nonnegative(), settled: z.number().int().nonnegative() })).describe("How far it is through each month its items are from, UTC, oldest first."),
    batchNow: z.array(z.object({ id: itemId, title: z.string(), url: z.string().optional(), state: BacklogItemStateSchema })).describe("The batch's items, settled or not; non-empty for as long as a batch is open, held ones included."),
    standing: BacklogStandingSchema.describe("What the list is doing now, derived by the daemon from its ledger and the driving session's own standing; surfaces read it rather than batchNow."),
    conversationId: ConversationIdSchema.optional().describe("The chat its batches run in."),
    nextAt: z.number().int().optional().describe("When the next batch starts, in milliseconds, where that is known."),
    lastAt: z.number().int().optional().describe("When the last batch ended, in milliseconds."),
    trouble: z.string().optional().describe("Why it stopped, or what went wrong with the last batch, where something did."),
});
export type BacklogSummary = z.infer<typeof BacklogSummarySchema>;

export const BacklogsListSchema = z.object({ backlogs: z.array(BacklogSummarySchema) });

// A batch due within this window reads as starting rather than at its clock time, as standingWords counts it.
export const SOON_MS = 60_000;

const endsNow = (pace: BacklogPace): boolean => pace.kind === "off" || (pace.kind === "going" && pace.until?.kind === "batches" && pace.until.left <= 1);

/** THE ONE DERIVATION OF A LIST'S STANDING (BacklogSummary.standing). The daemon calls it with `session` while a batch is
 * open; no surface derives a running batch from batchNow on its own. */
export const deriveStanding = (input: Pick<BacklogSummary, "pace" | "batchNow" | "nextAt" | "counts">, now: number, session?: BatchSession): BacklogStanding => {
    if (input.batchNow.length > 0) {
        const settled = input.batchNow.filter(({ state }) => state !== "working" && state !== "waiting").length;
        const last = endsNow(input.pace);
        if (session?.live !== false) {
            return { kind: "running", settled, of: input.batchNow.length, last };
        }
        return { kind: "held", settled, of: input.batchNow.length, ...(session.next === undefined ? {} : { next: session.next }) };
    }
    if (input.nextAt !== undefined && input.nextAt - now > SOON_MS) {
        return { kind: "waits", at: input.nextAt };
    }
    if (input.nextAt !== undefined) {
        return { kind: "soon" };
    }
    return input.pace.kind === "off" || input.counts.waiting > 0 ? { kind: "off" } : { kind: "caughtUp" };
};

/** Whether a list's standing is work under way on the lane (a batch running, or starting now); a held or waiting one is not. */
export const underWay = (standing: BacklogStanding): boolean => standing.kind === "running" || standing.kind === "soon";

/** Whether the board draws a list at all: a list switched off with nothing in line and no batch open has nothing to say. */
export const onBoard = ({ pace, counts, batchNow }: Pick<BacklogSummary, "pace" | "counts" | "batchNow">): boolean =>
    pace.kind !== "off" || counts.waiting > 0 || batchNow.length > 0;

/** A list's standing on any surface: the daemon's own `standing` for an open batch (a held batch is not running), and the
 * clock read off the shared fields between batches so "at 08:00" turns to "starting" as the minute comes round. */
export const standingOf = (backlog: BacklogSummary, now: number): BacklogStanding => {
    if (backlog.batchNow.length > 0 && backlog.standing !== undefined && (backlog.standing.kind === "running" || backlog.standing.kind === "held")) {
        return backlog.standing;
    }
    return deriveStanding(backlog, now);
};

export const BacklogIdParamSchema = z.object({ id: entryId });
export const BacklogItemsQuerySchema = z.object({
    id: entryId,
    state: BacklogItemStateSchema.optional(),
    group: z.string().optional(),
    limit: z.coerce.number().int().min(1).max(500).default(100),
});
export const BacklogItemsSchema = z.object({
    items: z.array(BacklogItemSchema).describe("In the order they are taken; settled ones newest first."),
    total: z.number().int().nonnegative(),
});

export const BACKLOG_ADD_MAX = 1000;
export const BacklogAddSchema = z.object({ id: entryId, items: z.array(BacklogItemAddSchema).min(1).max(BACKLOG_ADD_MAX) });
export const BacklogAddedSchema = z.object({ added: z.number().int(), known: z.number().int().describe("How many were on the list already.") });

export const BacklogSettleSchema = z.object({
    id: entryId,
    items: z.array(itemId).min(1).max(500),
    state: BacklogItemStateSchema.exclude(["working"]).describe("What came of them: `done`, `nothing` to do, `ask` a person, or `waiting` to put them back."),
    note: note.optional(),
});
export const BacklogSettledSchema = z.object({ settled: z.array(itemId), unknown: z.array(itemId).describe("Named, but not on the list.") });

export const BacklogAnswerSchema = z.object({
    id: entryId,
    items: z.array(itemId).min(1).max(500),
    go: z.boolean().describe("true: do it, in the next batch. false: leave it."),
});

export const BacklogPaceSetSchema = z.object({
    id: entryId,
    pace: BacklogPaceSchema,
    group: z.string().min(1).max(80).nullable().optional().describe("Keep it to this source; null takes every one again. Left out: as it is."),
});
