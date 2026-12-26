import type { AgentSummary } from "@intentic/sandbox-contract/schemas/agents";
import type { SubagentSession } from "@intentic/sandbox-contract/schemas/terminal";
import type { WorkStage } from "../homeFacts";

// ONE PIECE OF WORK A REQUEST SET GOING, as its line reads: a task handed to another sandbox, or a subagent working here.
// Where a task in another sandbox stands is what that sandbox last pushed (SubagentSession `linked`); a subagent's here is
// the home ledger's stage (homeFacts.ts workLedger). One vocabulary for both, so a request spread over two sandboxes and
// this one reads as one list.

/**
 * - `sent`: handed over, not taken yet (that sandbox may be asleep or away). `allow`: waits there for its owner's yes.
 * - `working`, `paused` (its plan is spent, it goes on by itself), `asks`: a question or a card holds it.
 * - `checking`, `held`: done here, being reviewed or tested, or waiting for the assistant to take it.
 * - `applying`: taken, and landing as the assistant's turn ends.
 * - `landed`; `unlanded`, `conflict`: finished in another sandbox, its changes not in yet there; `done`: it changed nothing.
 */
export type LaneStage =
    | `sent`
    | `allow`
    | `working`
    | `paused`
    | `asks`
    | `checking`
    | `held`
    | `applying`
    | `landed`
    | `unlanded`
    | `conflict`
    | `done`
    | `failed`
    | `stopped`;

export interface HomeLane {
    readonly id: string;
    /** The other sandbox it runs in, by the name its contact has here; undefined for work in this one. */
    readonly sandbox: { readonly id: string | undefined; readonly name: string } | undefined;
    /** The conversation that does it, once there is one. */
    readonly conversationId: string | undefined;
    readonly title: string | undefined;
    readonly stage: LaneStage;
    /** What it waits for, or why it failed, in its own words. */
    readonly says: string | undefined;
    readonly startedAt: number;
    readonly endedAt: number | undefined;
    /** The subagents it has at work of its own. */
    readonly workers: number;
}

// Settled with nothing left for anybody to do.
const SETTLED: ReadonlySet<LaneStage> = new Set<LaneStage>([`landed`, `done`, `failed`, `stopped`]);
/** Whether anything is still to come of it: work under way, an answer, a landing. */
export const laneOpen = (lane: Pick<HomeLane, `stage`>): boolean => !SETTLED.has(lane.stage);

const WAITS_ON_SOMEONE: ReadonlySet<LaneStage> = new Set<LaneStage>([`allow`, `asks`, `unlanded`, `conflict`]);
/** Whether it stands still until somebody does something. */
export const laneWaits = (lane: Pick<HomeLane, `stage`>): boolean => WAITS_ON_SOMEONE.has(lane.stage);

const landingStage = (linked: SubagentSession[`linked`]): LaneStage => {
    switch (linked?.landing) {
        case `landed`:
            return `landed`;
        case `waiting`:
            return `unlanded`;
        case `conflict`:
            return `conflict`;
        case undefined:
            return `done`;
    }
};

const sessionStage = (session: SubagentSession): LaneStage => {
    switch (session.status) {
        case `pending`:
            return session.waits?.on === `owner` ? `allow` : `sent`;
        case `running`:
            return `working`;
        case `blocked`:
            return `asks`;
        case `paused`:
            return `paused`;
        case `completed`:
            return landingStage(session.linked);
        case `failed`:
            return `failed`;
        case `killed`:
            return `stopped`;
    }
};

const saysOf = (session: SubagentSession, stage: LaneStage): string | undefined =>
    stage === `asks` ? session.summary : stage === `failed` || stage === `paused` ? (session.error ?? session.summary) : undefined;

/** Work as the roster holds it: a task handed to another sandbox, or a subagent here with no card of its own yet. */
export const sessionLane = (session: SubagentSession): HomeLane => {
    const { linked } = session;
    const stage = sessionStage(session);
    return {
        id: session.id,
        sandbox: linked === undefined ? undefined : { id: linked.sandboxId, name: linked.sandbox },
        conversationId: linked === undefined || linked.conversationId === `` ? undefined : linked.conversationId,
        title: session.description,
        stage,
        says: saysOf(session, stage),
        startedAt: session.startedAt,
        endedAt: session.endedAt,
        workers: linked?.workers?.working ?? 0,
    };
};

const WORKER_STAGES: Readonly<Record<WorkStage, LaneStage>> = {
    working: `working`,
    reviewing: `checking`,
    testing: `checking`,
    held: `held`,
    merged: `applying`,
    landed: `landed`,
    waiting: `done`,
};

type Worker = Pick<AgentSummary, `id` | `title` | `status` | `failure` | `subagents`>;

const workerStage = (worker: Worker, stage: WorkStage): LaneStage => {
    if (stage !== `waiting`) {
        return WORKER_STAGES[stage];
    }
    switch (worker.status) {
        case `awaiting`:
            return `asks`;
        case `conflict`:
            return `held`;
        case `error`:
        case `interrupted`:
            return `failed`;
        case `stopped`:
            return `stopped`;
        default:
            return WORKER_STAGES[stage];
    }
};

/** A subagent at work in this sandbox: its card, the ledger's stage for it, and its roster row where the roster still has it. */
export const workerLane = (worker: Worker, stage: WorkStage, session: SubagentSession | undefined, startedAt: number): HomeLane => {
    const standing = workerStage(worker, stage);
    return {
        id: worker.id,
        sandbox: undefined,
        conversationId: worker.id,
        title: worker.title ?? session?.description,
        stage: standing,
        says: standing === `failed` ? worker.failure : undefined,
        startedAt,
        endedAt: session?.endedAt,
        workers: worker.subagents?.running ?? 0,
    };
};
