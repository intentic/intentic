import type { Services } from "../../composition.js";
import type { ConversationActors } from "../../conversations/actor/conversation-actors.js";
import type { Holding } from "../../conversations/actor/conversation-holdings.js";
import { ROSTER, subagentRunning } from "../../conversations/actor/subagent-roster.js";
import { opt } from "../../opt.js";
import { checkResult, type ResultSchema, type ResultValue, turnResult } from "./child-result.js";
import { seatLine } from "./child-admission.js";
import { CHILD_RERUN_HORIZON_HOURS } from "./starting/limits.js";
import type { ChildRecord } from "./children.js";
import { type SpawnedChild, spawnedChildren, specOnFile, type StartHold } from "./spawned-children.js";
import { markSubagentEndingReported, settleSpawnedChild, type SubagentRecord } from "./subagents.js";

// A spawned child's record as everything beside the child engine reads it (children.ts drives it): where it is held, how
// its endings go out, its file across a restart, the horizon its spent turns re-run within, and the result it handed
// back. Kept apart from the engine so a reader of one of these needs none of the engine's moving parts.

// Where the records and every parent's seats are held: each conversation's actor.
type Actors = Pick<ConversationActors, "holdings">;

// A spawned child's record, held by its parent and filed about the child, so either one's dispose takes it.
export const CHILDREN: Holding<ChildRecord> = { name: "children" };

/** Who spawned a child and supervises it, the only conversation that may reach it: the one its record is held by. */
export const parentOf = (actors: Actors, childId: string): string | undefined => actors.holdings(CHILDREN).holder(childId);

/** A child's record, where this conversation is its parent. */
export const childOf = (actors: Actors, parent: string, childId: string): ChildRecord | undefined =>
    parentOf(actors, childId) === parent ? actors.holdings(CHILDREN).get(childId) : undefined;

/** A parent's children with their ids, in the order each was first held. */
export const childrenOf = (actors: Actors, parent: string): readonly (readonly [string, ChildRecord])[] =>
    actors
        .holdings(CHILDREN)
        .entries()
        .filter(([childId]) => parentOf(actors, childId) === parent);

/**
 * Whether a waiting start was called off: cancelled, or its record gone with a parent disposed while it waited, which
 * starting it would bring back.
 */
export const calledOff = (actors: Actors, childId: string): boolean => {
    const kid = actors.holdings(CHILDREN).get(childId);
    return kid === undefined || kid.turn?.cancelled === true;
};

// A parent's child turns, live and lifetime, held by the parent under its own id.
export const SEATS: Holding<{ readonly live: number; readonly total: number }> = { name: "child seats" };
// The run a person started in a spawned child's own chat, held by the child under its own id. A parent leaving stops the
// sandbox's turns on its children and never a person's (family/child-cancel.ts cancelFamily), and nothing on a run says
// who started it.
export const PERSON_RUNS: Holding<string> = { name: "person runs in child chats" };

// Starts past their parent's "at once" ceiling, waiting for a seat, oldest first per parent (child-admission.ts).
export const SEAT_LINE = seatLine();

// A lane wait that never ran returns both its live reservation and the lifetime turn it had reserved.
export const refundReservedSeat = (actors: Actors, parent: string): void => {
    const seats = actors.holdings(SEATS);
    const now = seats.get(parent);
    if (now !== undefined) {
        seats.hold(parent, parent, { live: Math.max(0, now.live - 1), total: Math.max(0, now.total - 1) });
    }
    SEAT_LINE.freed(parent);
};

/** How a child's turn ended, for what follows it beside its parent (a workflow run waiting on its worker). */
export interface ChildSettlement {
    readonly status: "completed" | "failed" | "killed";
    readonly report: string;
    readonly error?: string;
    // A failure on its provider's capacity (a spent allowance, a rate limit, an outage): what that provider's capacity
    // coming back answers (capacity-reopened.ts).
    readonly capacity?: boolean;
}

// The children whose last turn failed on their provider's capacity, held by the parent: the only failed ones a notice
// that capacity is back is about (capacity-reopened.ts). Any other ending of the child takes it off.
export const CAPACITY_FAILED: Holding<true> = { name: "children failed on capacity" };

// Told of every child turn's ending once its record and row have settled; in this process's memory, like the records.
const SETTLED = new Set<(childId: string, settlement: ChildSettlement) => void>();

/** Hears every spawned child's ending (not a pause, which is still to come); answers how to stop hearing. */
export const onChildSettled = (listener: (childId: string, settlement: ChildSettlement) => void): (() => void) => {
    SETTLED.add(listener);
    return () => void SETTLED.delete(listener);
};

// The one door a child's ending goes through: its roster row settles, a worker's ending counts as handed over (the run
// reads it, not a wait of its parent's), and whoever listens hears it.
export const settleChild = (actors: Pick<ConversationActors, "holdings" | "send">, childId: string, settlement: ChildSettlement): void => {
    settleSpawnedChild(actors, childId, settlement);
    const kid = actors.holdings(CHILDREN).get(childId);
    if (kid !== undefined) {
        kid.ended = settlement.status;
    }
    const parent = actors.holdings(ROSTER).get(childId)?.conversationId;
    if (settlement.status === "failed" && settlement.capacity === true && parent !== undefined) {
        actors.holdings(CAPACITY_FAILED).hold(parent, childId, true, childId);
    } else {
        actors.holdings(CAPACITY_FAILED).drop(childId);
    }
    if (kid?.spec.run !== undefined) {
        markSubagentEndingReported(actors, childId);
    }
    for (const listener of SETTLED) {
        listener(childId, settlement);
    }
};

/**
 * Where a child stands: its roster row's status, else how its last turn ended, since the roster keeps only the newest
 * hundred settled rows of the whole sandbox while the record lives as long as its parent supervises it.
 */
export const childStatusOf = (actors: Actors, childId: string): SubagentRecord["status"] | undefined =>
    actors.holdings(ROSTER).get(childId)?.status ?? actors.holdings(CHILDREN).get(childId)?.ended;

/**
 * A spawned child's last ending as its roster row settled it, with its whole closing message; undefined while a turn of
 * it is live (or waits to start), and for an id that names no spawned child.
 */
export const childSettlementOf = (actors: Actors, childId: string): ChildSettlement | undefined => {
    const row = actors.holdings(ROSTER).get(childId);
    if (row === undefined || row.kind !== "spawned" || (row.status !== "completed" && row.status !== "failed" && row.status !== "killed")) {
        return undefined;
    }
    return { status: row.status, report: actors.holdings(CHILDREN).get(childId)?.report ?? row.summary ?? "", ...opt("error", row.error) };
};

/** Whether a child is a workflow run's worker, whose endings its run reads rather than its parent (child-report.ts). */
export const isWorker = (actors: Actors, childId: string): boolean => actors.holdings(CHILDREN).get(childId)?.spec.run !== undefined;

/* HOW FAR OFF A RESET A CHILD WITH FALLBACKS IS STILL WORTH HOLDING FOR. A child's parent waits on it, and was told "do
   not give the task to another agent meanwhile" for a quota that reopened next week (2026-10-17). A child spawned with
   fallbacks keeps this horizon, so it moves to them rather than waiting; any other child waits as long as
   CHILD_RERUN_HORIZON_HOURS says (childRerunHorizonMs below, read by agent/run/frames/classify-failure.ts). */
const FAR_RERUN_MS = 90 * 60_000;

/**
 * How far off a reset a spawned child's spent turn is still booked to re-run by itself (classify-failure.ts): the
 * sandbox's horizon, or, for a child spawned with fallbacks, the 90 minutes after which it moves to them rather than wait.
 * Undefined for a conversation nobody spawned.
 */
export const childRerunHorizonMs = (actors: Actors, conversationId: string): number | undefined => {
    const kid = actors.holdings(CHILDREN).get(conversationId);
    if (kid === undefined) {
        return undefined;
    }
    return (kid.spec.fallbacks?.length ?? 0) > 0 ? FAR_RERUN_MS : CHILD_RERUN_HORIZON_HOURS * 3_600_000;
};

// What reads and writes a child's file: the history volume, and the log a failed write is said in.
export type KeepDeps = Pick<Services, "conversations" | "config" | "logger">;

export const ledgerOf = (services: Pick<Services, "config" | "logger">): ReturnType<typeof spawnedChildren> =>
    spawnedChildren(services.config.historyRoot, services.logger);

// The ending its roster row settled on, where it has one.
const endingOf = (row: SubagentRecordLike | undefined): SpawnedChild["ending"] => {
    if (row === undefined || subagentRunning(row) || (row.status !== "completed" && row.status !== "failed" && row.status !== "killed")) {
        return undefined;
    }
    return {
        status: row.status,
        at: row.endedAt ?? row.activityAt,
        ...opt("summary", row.summary),
        ...opt("error", row.error),
        ...opt("verification", row.verification),
    };
};

// The roster row fields a child's file carries.
type SubagentRecordLike = Pick<SubagentRecord, "status" | "summary" | "error" | "wall" | "verification" | "endedAt" | "activityAt">;

let startOrder = Date.now() * 1_000;

/** A start filed as waiting, after every start filed before it. */
export const newStartHold = (kind: StartHold["kind"], after: readonly string[] | undefined): StartHold => ({
    kind,
    order: ++startOrder,
    ...opt("after", after === undefined ? undefined : [...after]),
});

// A child as its file states it: its record, and how its roster row last ended or what it is paused on.
const childOnFile = (parent: string, kid: ChildRecord, row: SubagentRecordLike | undefined, now: number): SpawnedChild => {
    const state = kid.startHold !== undefined ? "held" : kid.turn !== undefined ? "running" : row?.status === "paused" ? "paused" : "settled";
    return {
        parent,
        spec: specOnFile(kid.spec),
        depth: kid.depth,
        cwd: "",
        opened: kid.opened,
        startedAt: kid.startedAt,
        state,
        turns: kid.turns,
        briefRead: kid.briefRead === true,
        at: now,
        ...opt("startHold", kid.startHold),
        ...opt("ending", state === "settled" ? endingOf(row) : undefined),
        ...opt("pausedOn", state === "paused" ? row?.wall : undefined),
        ...opt("report", kid.report === "" ? undefined : kid.report),
        ...opt("result", kid.result),
    };
};

/** Binds the history writer without changing a restored record before its turn has been adopted. */
export const bindChildFile = (services: KeepDeps, childId: string, parent: string, kid: ChildRecord): void => {
    startOrder = Math.max(startOrder, kid.startHold?.order ?? 0);
    kid.persist = () => ledgerOf(services).write(childId, childOnFile(parent, kid, services.conversations.holdings(ROSTER).get(childId), Date.now()));
};

/** Writes a child down as it stands now: what the next boot restores it from. Never throws, never waits. */
export const keepChild = (services: KeepDeps, childId: string): void => {
    const kid = services.conversations.holdings(CHILDREN).get(childId);
    const parent = parentOf(services.conversations, childId);
    if (kid === undefined || parent === undefined) {
        return;
    }
    bindChildFile(services, childId, parent, kid);
    kid.persist?.();
};

/**
 * What a child's ended turn handed back. One that failed or was stopped has only what its tool took before that: the tool
 * told the child its parent receives it, and on 2026-12-22 a worker's finished page was lost to the provider refusing the
 * closing words after it. Nothing is read off such a turn's text, and no missing value is held against it.
 */
export const endedTurnResult = (kid: Pick<ChildRecord, "spec" | "submitted">, closing: string, finished: boolean): ReturnType<typeof turnResult> =>
    finished ? turnResult(kid.spec.result?.schema, kid.submitted, closing) : kid.submitted;

/**
 * What a child spawned with a result schema handed back in the turn that ended with this closing message: its tool's value,
 * else a value read off the message, else why there is none. Undefined for a child spawned without one. Read the same way
 * by the report a parent is woken with and by the settle that files it (settleChildTurn), whichever comes first.
 */
export const childTurnResult = (actors: Actors, childId: string, closing: string, finished: boolean): ReturnType<typeof turnResult> => {
    const kid = actors.holdings(CHILDREN).get(childId);
    return kid === undefined ? undefined : endedTurnResult(kid, closing, finished);
};

/** A turn's result in the report's terms: the value written out as JSON, or why there is none. */
export const resultWords = (result: ReturnType<typeof turnResult>): { readonly json: string } | { readonly missing: string } | undefined => {
    if (result === undefined) {
        return undefined;
    }
    return "value" in result ? { json: JSON.stringify(result.value, undefined, 2) } : { missing: result.error };
};

/**
 * Where a child turn's `result` tool hands its value: the schema it takes, and the door that checks and files it. `error`
 * is why a value does not match; `refused`, said whole, is a door that files nothing (a runner's, whose parent did not
 * take the value: runners/held-turns/dispatched-child-notes.ts).
 */
export interface ChildResultDoor {
    readonly schema: ResultSchema;
    readonly take: (value: ResultValue) => { readonly value: ResultValue } | { readonly error: string } | { readonly refused: string };
}

/** The `result` tool's answer to what its door made of a value, in the model's words; one for every runtime's tool. */
export const resultTaken = (taken: ReturnType<ChildResultDoor["take"]>) => {
    if ("value" in taken) {
        return { ok: true, note: "Recorded: your parent receives this value with your report." };
    }
    return { ok: false, message: "refused" in taken ? taken.refused : `Not recorded, it does not match the schema: ${taken.error}` };
};

/**
 * The `result` tool's door for a turn of this conversation, where it is a spawned child its parent gave a result schema;
 * undefined for every other turn. The value it takes is the turn's until the next one starts.
 */
export const childResultDoor = (services: KeepDeps, conversationId: string | undefined): ChildResultDoor | undefined => {
    const kid = conversationId === undefined ? undefined : services.conversations.holdings(CHILDREN).get(conversationId);
    const schema = kid?.spec.result?.schema;
    if (conversationId === undefined || kid === undefined || schema === undefined) {
        return undefined;
    }
    return {
        schema,
        take: (value) => {
            const checked = checkResult(schema, value);
            if ("value" in checked) {
                kid.submitted = checked;
                keepChild(services, conversationId);
            }
            return checked;
        },
    };
};

/** A child's last settled turn's result, for the wait that hands its ending over; undefined for one spawned without a schema. */
export const childResultOf = (actors: Actors, childId: string): ChildRecord["result"] => actors.holdings(CHILDREN).get(childId)?.result;

/** The value a child's result tool took in its last turn, however that turn ended after it. */
export const childSubmittedOf = (actors: Actors, childId: string): ChildRecord["submitted"] => actors.holdings(CHILDREN).get(childId)?.submitted;

// A refused or cancelled start must not reappear as held on the next boot, even before its conversation exists.
export const closeUnstarted = (actors: Pick<ConversationActors, "holdings">, id: string): void => {
    const kid = actors.holdings(CHILDREN).get(id);
    if (kid !== undefined) {
        kid.turn = undefined;
        kid.startHold = undefined;
        kid.persist?.();
        actors.holdings(CHILDREN).drop(id);
    }
};
