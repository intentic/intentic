import { AgentOriginSchema, AgentTurnSchema } from "@intentic/sandbox-contract/schemas/agent";
import { isRestorableRequest, ParkedRequestSchema } from "@intentic/sandbox-contract/events/requests";
import { RESUME_NOTES, type ResumeReason } from "@intentic/sandbox-contract/events/resume";
import { TranscriptRowSchema } from "@intentic/sandbox-contract/events/transcript";
import { z } from "zod";
import type { Services } from "../../composition.js";
import type { ConversationsDb } from "../conversations-db.js";
import { opt } from "../../opt.js";

// Persists what's needed to re-run an in-flight turn: process-local state (the run, steering, approval bridge) dies
// with the container, though frames and transcript survive elsewhere. A turn and an automation fire replay differently,
// so each is its own kind, re-run at boot by its own writer (turn-resume.ts, automations/fire-resume.ts).

// Covers a rebuild plus a long run, measured from the entry's start since nothing records when the daemon died.
const RESUME_MAX_AGE_MS = 6 * 60 * 60_000;

// Once: written as spent before the re-run starts, so the counter survives the crash it guards against. A re-run that
// plainly was not that loop (it made progress, or the restart was the sandbox's own) earns more, up to the ceiling
// (agent/run/turn/recovery/rerun-budget.ts, 2026-11-17).
const MAX_RESUME_ATTEMPTS = 1;
export const RESUME_ATTEMPTS_CEILING = 3;

// Re-resolved at resume time (fresh credentials, worktree state); intersected, not extended, so a turn invalid at the
// route can't be journalled either. `resume` is kept so a restart keeps the kind its prompt's note already names, and
// `memoryReruns` so a restart that cuts a memory kill's re-run still counts it (turn-starter.ts TurnInput).
const JournalledInputSchema = z.intersection(
    AgentTurnSchema,
    z.object({
        conversationId: z.string(),
        resume: z.enum(Object.keys(RESUME_NOTES) as [ResumeReason, ...ResumeReason[]]).optional(),
        memoryReruns: z.number().int().nonnegative().optional(),
    }),
);

// startedAt backs the staleness check on resume; attempts caps re-running a turn whose own output loops the daemon into
// OOM forever.
const inFlightSince = { startedAt: z.number(), attempts: z.number() };

// The run itself, so a turn parked on a person comes back AS that run rather than a new one telling it again: its id,
// which every row it drew is stamped with and which a window already showing it redraws in place (transcriptState.ts
// attachRun), and, while it is parked, the rows it had drawn, which no other store holds until it settles.
const JournalledRunSchema = z.object({
    id: z.string(),
    rows: z.array(TranscriptRowSchema).optional(),
    // The run ended, but the record did not take its rows: a boot records it (its run's log, else `rows`) and never runs
    // it again (turn-resume.ts, recordSettledTurn).
    settled: z.literal(true).optional(),
    // (2026-12-29) A stop landed on it, written as it was pressed, ahead of the seconds its unwind takes: a boot records
    // it as stopped and never runs it again (cut-turns.ts, recordStoppedTurn). An older build reads the row without it.
    stopped: z.literal(true).optional(),
});
export type JournalledRun = z.infer<typeof JournalledRunSchema>;

const JournalledTurnSchema = z.object({
    ...inFlightSince,
    kind: z.literal("turn"),
    turn: JournalledInputSchema,
    // The session last reported; resume continues from its partial work instead of starting the turn over.
    sessionId: z.string().optional(),
    // Parked cards, restored at boot so a turn waiting on the user isn't re-run; handover cards never appear here.
    parked: z.array(ParkedRequestSchema).optional(),
    // Absent on an entry an older build wrote, or one whose run this build cannot read: its cards still come back.
    run: JournalledRunSchema.optional(),
});
export type JournalledTurn = z.infer<typeof JournalledTurnSchema>;

// A sender lane as journalled: an absent role is the full toolbox reaching no account, as in the lane itself.
// `runAs` added 2026-10-26, optional: a fire journalled before it re-fires as the automation's own service.
const JournalledLaneSchema = z.object({ actsAs: z.string().optional(), runAs: z.string().optional(), requireApproval: z.boolean() });

export const JournalledFireSchema = z.object({
    ...inFlightSince,
    kind: z.literal("automation"),
    // A fire journalled at admission (automations/durable/fire-admission.ts) has its own key, since several may wait on one
    // conversation, and is `queued` until it runs. Absent on a row from before admissions were journalled.
    id: z.string().optional(),
    state: z.enum(["queued", "running"]).optional(),
    // The conversation id was minted at admission rather than handed by a thread, so a replay mints its own seat.
    minted: z.boolean().optional(),
    // The fire's own options, so a queued one replays as it was admitted (scheduler.ts, FireOptions).
    cleared: z.enum(["approval", "both"]).optional(),
    late: z.string().optional(),
    held: z.string().optional(),
    allowedTools: z.array(z.string()).optional(),
    // Its check passed, with what it saw: a replay carries the pass rather than checking against a moved baseline.
    checked: z.boolean().optional(),
    observed: z.string().optional(),
    observedValue: z.string().optional(),
    // The inbox rows (automations/durable/inbox-store.ts) this fire took over, dropped at boot before the inbox is replayed.
    inboxIds: z.array(z.string()).optional(),
    automationId: z.string(),
    // The stable conversation this fire opened; reused by restart so an interrupted wake resumes the same fleet card.
    conversationId: z.string(),
    // Trigger inputs snapshotted like a held wake in the approvals queue; a re-fire without them would run blind.
    payload: z.string().optional(),
    // (2026-12-24) The recorded inputs it stands for (blocks/inputs-store.ts), so one blocked while it waited starts nothing.
    inputs: z.array(z.string()).optional(),
    origin: AgentOriginSchema.optional(),
    title: z.string().optional(),
    // What the sender's rule decided (automations/senders.ts): a re-fire without it would wear the automation's own
    // role, wider than the one a stranger was put on. Absent for a fire nobody sent, and on rows written before.
    lane: JournalledLaneSchema.optional(),
    // The thread-sessions key the fire belongs to, so the re-fire settles the same thread and its next message resumes it.
    thread: z.string().optional(),
    // The provider session the fire runs in: the one it resumed, then the one its runtime reported, so the re-fire goes on
    // where the run was cut rather than restarting it.
    sessionId: z.string().optional(),
    // (2026-12-29) The run working on it, once it has one: what a boot records from its log (sessions/run-log.ts). An older
    // build reads the row without it, and fires it again as it did.
    run: z
        .object({
            id: z.string(),
            // A stop landed on it, written as it was pressed: a boot takes the fire off and never runs it again.
            stopped: z.literal(true).optional(),
            // A refusal ended it, so it is on the record, and its ladder is still finding the rung that carries the wake on
            // (automations/wake/wake-fallback.ts): over, but the fire is owed.
            refused: z.literal(true).optional(),
        })
        .optional(),
});
export type JournalledFire = z.infer<typeof JournalledFireSchema>;

export type JournalEntry = JournalledTurn | JournalledFire;

// How many boots may fail to put a parked turn's cards back before it is given up: a restore spends nothing, but one
// refused at every boot (its conversation archived, a card the build can no longer read) was tried forever.
export const MAX_PARKED_RESTORES = 3;

/** Whether a parked turn has failed to come back as often as it may; the attempts count its failed restores. */
export const parkedRestoreSpent = (entry: Pick<JournalEntry, "attempts">): boolean => entry.attempts >= MAX_PARKED_RESTORES;

// Why a boot leaves an entry interrupted rather than re-running it: its attempt is spent, or it is too old to be wanted.
// `another`: the entry earned re-runs past the first (rerun-budget.ts), still never past the ceiling.
export const resumeBars = (entry: JournalEntry, now: number, another = false): { readonly spent: boolean; readonly stale: boolean } => ({
    spent: entry.attempts >= (another ? RESUME_ATTEMPTS_CEILING : MAX_RESUME_ATTEMPTS),
    stale: now - entry.startedAt > RESUME_MAX_AGE_MS,
});

type JournalDeps = Pick<Services, "turnJournal" | "logger">;

// Takes the entry off the journal, its interruption left standing on whatever record it has.
export const consumeEntry = async (services: JournalDeps, entry: JournalEntry): Promise<void> => {
    const clear =
        entry.kind === "turn" ? services.turnJournal.clearTurn(entry.turn.conversationId) : services.turnJournal.clearFire(entry.id ?? entry.conversationId);
    await clear.catch((error: unknown) => services.logger.warn({ err: error }, "turn journal: interrupted entry not cleared"));
};

// A failed write is treated as unspendable: the entry drops, rather than risking a re-run that returns on every boot.
export const spendAttempt = async (services: JournalDeps, entry: JournalEntry): Promise<void> => {
    const next = { ...entry, attempts: entry.attempts + 1 };
    const write = next.kind === "turn" ? services.turnJournal.recordTurn(next) : services.turnJournal.recordFire(next);
    await write.catch(async (error: unknown) => {
        services.logger.warn({ err: error }, "turn journal: attempt not recorded, dropping the entry rather than risking a resume loop");
        await consumeEntry(services, entry);
    });
};

// Every change is on disk before it answers (ConversationsDb.flushed): an attempt is spent before its turn runs again, and a
// fire is admitted before what set it off is let go.
export interface TurnJournal {
    // Everything still in flight; after a boot, everything the daemon died under.
    readonly list: () => Promise<JournalEntry[]>;
    // Filed under the conversation, whose row must exist; a turn's opening entry is written with it by the fleet
    // (journalRows below), so this is the boot pass's rewrite of a spent attempt.
    readonly recordTurn: (turn: JournalledTurn) => Promise<void>;
    // Filed under the conversation the fire runs in, since an automation's fires overlap only on different
    // conversations (automations/scheduler.ts, FireLanes): the threads of a team-chat automation are worked on side by
    // side, each one fire in flight at most, and a fire no thread owns runs alone.
    readonly recordFire: (fire: JournalledFire) => Promise<void>;
    readonly clearTurn: (conversationId: string) => Promise<void>;
    readonly clearFire: (conversationId: string) => Promise<void>;
}

// The turn rows as statements, synchronous so a writer holding a transaction can put one inside it: the fleet writes a
// turn's opening entry and its journal row as one write (agents-registry.ts).
export interface TurnJournalRows {
    readonly putTurn: (turn: JournalledTurn) => void;
    readonly deleteTurn: (conversationId: string) => void;
}

interface TurnRow {
    readonly started_at: number;
    readonly attempts: number;
    readonly turn: string;
    readonly session_id: string | null;
    readonly parked: string | null;
    // Absent from a row read off a database an older build still has open.
    readonly run?: string | null;
}

interface FireRow {
    readonly automation_id: string;
    readonly conversation_id: string;
    readonly started_at: number;
    readonly attempts: number;
    readonly payload: string | null;
    readonly origin: string | null;
    readonly title: string | null;
    readonly lane: string | null;
    readonly thread: string | null;
    readonly session_id: string | null;
}

export const turnJournalRows = ({ db }: ConversationsDb): TurnJournalRows => {
    const upsert = db.prepare(`
        INSERT INTO turn_journal(conversation_id, started_at, attempts, turn, session_id, parked, run) VALUES (?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(conversation_id) DO UPDATE SET started_at = excluded.started_at, attempts = excluded.attempts,
            turn = excluded.turn, session_id = excluded.session_id, parked = excluded.parked, run = excluded.run
    `);
    const remove = db.prepare("DELETE FROM turn_journal WHERE conversation_id = ?");
    return {
        putTurn: (entry) => {
            upsert.run(
                entry.turn.conversationId,
                entry.startedAt,
                entry.attempts,
                JSON.stringify(entry.turn),
                entry.sessionId ?? null,
                entry.parked === undefined ? null : JSON.stringify(entry.parked),
                // Stamped with the start it belongs to: a build that does not write this column leaves it standing
                // under the next turn's start, and a later read must not take it for that turn's (runOf).
                entry.run === undefined ? null : JSON.stringify({ ...entry.run, startedAt: entry.startedAt }),
            );
        },
        deleteTurn: (conversationId) => {
            remove.run(conversationId);
        },
    };
};

// The run a row names, read on its own so a run this build cannot read costs only itself, never the entry: rows that no
// longer parse leave the id, and a column stamped with another start belongs to a turn before this one.
const StoredRunSchema = z.object({ id: z.string(), startedAt: z.number(), rows: z.unknown().optional(), settled: z.literal(true).optional(), stopped: z.literal(true).optional() });
const runOf = (row: TurnRow): JournalledRun | undefined => {
    if (row.run === undefined || row.run === null) {
        return undefined;
    }
    const stored = StoredRunSchema.safeParse(JSON.parse(row.run));
    if (!stored.success || stored.data.startedAt !== row.started_at) {
        return undefined;
    }
    const run: JournalledRun = { id: stored.data.id, ...opt("settled", stored.data.settled), ...opt("stopped", stored.data.stopped) };
    const rows = z.array(TranscriptRowSchema).safeParse(stored.data.rows);
    if (stored.data.rows !== undefined && rows.success) {
        run.rows = rows.data;
    }
    return run;
};

// compat(state<1.468.0): a gate's offer was parked with its turn until its ask became a need. Nothing puts one back now, so
// its turn is one a restart cut like any other, and the agent's next try asks again.
const parkedOf = (stored: string | null): readonly unknown[] | undefined => {
    const cards = stored === null ? [] : z.array(z.looseObject({ kind: z.string() })).parse(JSON.parse(stored)).filter(isRestorableRequest);
    return cards.length === 0 ? undefined : cards;
};

// A row this build can no longer read is skipped, never deleted: nothing here is worth a resume that runs blind.
const turnOf = (row: TurnRow): JournalledTurn[] => {
    const parsed = JournalledTurnSchema.safeParse({
        kind: "turn",
        startedAt: row.started_at,
        attempts: row.attempts,
        turn: JSON.parse(row.turn),
        ...(row.session_id === null ? {} : { sessionId: row.session_id }),
        ...opt("parked", parkedOf(row.parked)),
        ...opt("run", runOf(row)),
    });
    return parsed.success ? [parsed.data] : [];
};

const fireOf = (row: FireRow): JournalledFire[] => {
    const parsed = JournalledFireSchema.safeParse({
        kind: "automation",
        automationId: row.automation_id,
        conversationId: row.conversation_id,
        startedAt: row.started_at,
        attempts: row.attempts,
        ...(row.payload === null ? {} : { payload: row.payload }),
        ...(row.origin === null ? {} : { origin: JSON.parse(row.origin) }),
        ...(row.title === null ? {} : { title: row.title }),
        ...opt("lane", row.lane === null ? undefined : JSON.parse(row.lane)),
        ...opt("thread", row.thread ?? undefined),
        ...opt("sessionId", row.session_id ?? undefined),
    });
    return parsed.success ? [parsed.data] : [];
};

export const sqliteTurnJournal = (conversations: ConversationsDb): TurnJournal => {
    const { db, flushed } = conversations;
    const rows = turnJournalRows(conversations);
    const selectTurns = db.prepare("SELECT * FROM turn_journal ORDER BY started_at");
    const selectFires = db.prepare("SELECT * FROM fire_journal_by_conversation ORDER BY started_at");
    const selectAdmissions = db.prepare("SELECT entry FROM fire_admission ORDER BY position");
    const putAdmission = db.prepare("INSERT INTO fire_admission(id, entry) VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET entry = excluded.entry");
    const deleteAdmission = db.prepare("DELETE FROM fire_admission WHERE id = ?");
    const upsertFire = db.prepare(`
        INSERT INTO fire_journal_by_conversation(conversation_id, automation_id, started_at, attempts, payload, origin, title, lane, thread, session_id)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(conversation_id) DO UPDATE SET automation_id = excluded.automation_id, started_at = excluded.started_at,
            attempts = excluded.attempts, payload = excluded.payload, origin = excluded.origin, title = excluded.title,
            lane = excluded.lane, thread = excluded.thread, session_id = excluded.session_id
    `);
    const deleteFire = db.prepare("DELETE FROM fire_journal_by_conversation WHERE conversation_id = ?");
    const admissions = (): JournalledFire[] =>
        // SAFETY: this query selects the NOT NULL TEXT entry column; its contents are validated here.
        (selectAdmissions.all() as { entry: string }[]).flatMap((row) => JournalledFireSchema.safeParse(JSON.parse(row.entry)).data ?? []);
    return {
        list: async () => [
            ...(selectTurns.all() as unknown as TurnRow[]).flatMap(turnOf),
            ...(selectFires.all() as unknown as FireRow[]).flatMap(fireOf),
            ...admissions(),
        ],
        recordTurn: async (turn) => {
            rows.putTurn(turn);
            await flushed();
        },
        recordFire: async (fire) => {
            if (fire.id !== undefined) {
                putAdmission.run(fire.id, JSON.stringify(fire));
                await flushed();
                return;
            }
            upsertFire.run(
                fire.conversationId,
                fire.automationId,
                fire.startedAt,
                fire.attempts,
                fire.payload ?? null,
                fire.origin === undefined ? null : JSON.stringify(fire.origin),
                fire.title ?? null,
                fire.lane === undefined ? null : JSON.stringify(fire.lane),
                fire.thread ?? null,
                fire.sessionId ?? null,
            );
            await flushed();
        },
        clearTurn: async (conversationId) => {
            rows.deleteTurn(conversationId);
            await flushed();
        },
        clearFire: async (conversationId) => {
            deleteAdmission.run(conversationId);
            deleteFire.run(conversationId);
            await flushed();
        },
    };
};
