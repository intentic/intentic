import type { AgentJob, AgentScriptRun, AgentSummary, AgentWatch, ReviewTally, TurnProof, TurnReach } from "@intentic/sandbox-contract/schemas/agents";
import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import type { AgentNeed } from "@intentic/sandbox-contract/schemas/needs";
import type { KeepWarm } from "@intentic/sandbox-contract/schemas/keep-warm";
import type { ParkKind } from "@intentic/sandbox-contract/schemas/providers/plan-limits";
import type { ProgramAsk, TodoItem } from "@intentic/sandbox-contract/events/requests";
import type { TurnCheckpoint } from "../../store/journals/turn-checkpoints.js";
import type { JournalledTurn } from "../../store/journals/turn-journal.js";
import type { HeldTurn } from "../../agent/run/turn/holds/held-turn.js";
import { opt } from "../../opt.js";
import type { FailedEnding, PersistedAgent, PriorEnding } from "../registry/agents-store.js";
import { holdOf, NO_QUEUE, type OutgoingItem, type TurnQueue, waitingOf } from "./conversation-queue.js";
import { type HeldReading, heldReopen, sendableAt } from "./limit-booking.js";

// One conversation's in-memory life as a value: which phase it is in, what its live turn has measured, and the
// leases and records that outlive a turn. Only conversation-decide.ts writes it, one event at a time; everything else
// reads it. A restart keeps none of it: the persisted entry, its queue included, and the turn journal rebuild it.

// `unsent`: called back before its request left for a provider (departure/departure.ts), so it settles as no turn at all.
export type StopEnding = "stopped" | "dismissed" | "unsent";

// A card parking a turn on a person; a `resolved` frame naming the same request releases it.
export interface ParkedCard {
    readonly requestId: string;
    readonly kind: ParkKind;
    // A permission's one line, what the card can offer an answer to without the transcript (AgentSummary.permissionAsk).
    readonly ask?: string;
    // The program a permission holds, already an excerpt where it ran long, so the card can show it on a hover.
    readonly program?: ProgramAsk;
}

/* ONE RECORD OF A TURN, FROM ITS CLAIM TO THE END OF ITS RUN. A turn was once told four ways, each with a start and an
   end of its own (its run, its begun phase, the stop and steering lent for it, a mark that it was on its way), so readers
   asked two or three of them, and a card between two of them jumped lanes. The phase is that record now: `starting` once
   a run (agent/run/turn/turn-runs.ts) is claimed for the conversation, `running` from its turn's `begin` to its `settle`,
   `closing` while the settled turn's run still unwinds. The run itself is held beside the state under the conversation's
   id (conversation-holdings.ts RUNS), and so is what the turn lent to be stopped and steered by, which goes as the
   phase ends. A turn a runner was sent has no run, its caller folding the frames: it is `running`, then idle. */

// A run is claimed and its turn has not begun: its record is opened, what it runs on is decided, its preflight passed.
export interface StartingPhase {
    readonly kind: "starting";
    readonly run: string;
}

// The turn has settled and its run is still unwinding: it changes nothing here any more, and the next one waits for it.
export interface ClosingPhase {
    readonly kind: "closing";
    readonly run: string;
}

// A live turn. Cards park only here, and each leaves by its own `resolved` frame, a stop, or the settle.
export interface RunningPhase {
    readonly kind: "running";
    readonly run?: string;
    readonly startedAt: number;
    readonly parked: readonly ParkedCard[];
    // Set the instant a stop or a dismissal lands, while the turn is still unwinding; a chosen ending outranks a park.
    readonly stopping: StopEnding | undefined;
}

// Held against its own turns while none runs: a rewind restoring files, or a checkout being put away (retire-hold.ts).
// `deleting`: the conversation is being deleted for good, so whoever comes is refused rather than kept waiting.
export interface RewindingPhase {
    readonly kind: "rewinding";
    readonly deleting?: true;
}

// The turn mutex's two holders: a turn, or a rewind, never both; `idle` is neither.
export type ConversationPhase = { readonly kind: "idle" } | RewindingPhase | StartingPhase | RunningPhase | ClosingPhase;

// What a turn spent, folded into the entry once at the settle rather than per frame.
export interface TurnUsage {
    readonly costUsd: number;
    readonly inputTokens: number;
    readonly outputTokens: number;
    readonly toolUses: number;
    // Children started, counted at birth; the live count comes from the subagent registry.
    readonly subagents: number;
    // Some usage frame counted tokens and named no price, so `costUsd` is less than the turn spent (#74).
    readonly unpriced?: boolean;
}

export interface TurnActivity {
    readonly tool?: string;
    readonly target?: string;
    readonly todo?: string;
}

// Everything `begin` starts afresh. The settle clears the turn's books (usage, session, failure, proof, reach, review) and leaves the
// readings a card keeps showing between turns (activity, context fill, cache deadline, checklist, landing, resuming).
export interface TurnRuntime {
    // The run that carries this turn, which its settle keeps: what a press made after it ended names (`chat` on the card),
    // so one made on an older ending than the last does nothing. Undefined until a turn begins here since boot.
    readonly run: string | undefined;
    // When the last frame arrived; a live card's recency, never a settled one's.
    readonly lastAt: number | undefined;
    // When the model provider last answered this turn: any frame but a failure or a person's reply to a card. Unlike
    // `lastAt` the turn's start does not stamp it, so a turn refused before the provider said anything leaves it unset.
    readonly answeredAt: number | undefined;
    readonly activity: TurnActivity | undefined;
    readonly contextTokens: number | undefined;
    readonly contextWindow: number | undefined;
    // Outlives the turn that set it: the cache entry goes on expiring whether or not this conversation runs.
    readonly promptCache: { readonly at: number; readonly ttlMs: number } | undefined;
    // Present when the daemon can keep this conversation's cache warm (cache-keepwarm.ts): how many refreshes a hold
    // may spend on it by its provider's prices.
    readonly keepable: { readonly budget: number } | undefined;
    // How long the cache was kept warm for the turn now running, stamped onto its first cache reading.
    readonly keptWarm: { readonly forMs: number; readonly refreshes: number } | undefined;
    // The agent's own checklist, whole, as of the last `todos` frame. `undefined` is a turn that has not seen the list,
    // which is not the same as an empty one.
    readonly checklist: readonly TodoItem[] | undefined;
    // The opening prompt, held until a session id exists to file it under.
    readonly promptToFile: string | undefined;
    // The session the live turn named, ahead of the settle that writes it to the entry.
    readonly sessionId: string | undefined;
    readonly usage: TurnUsage;
    // A failure the live turn hit, written whole from one frame, so a later refusal can't leave a stale code or countdown
    // behind from an earlier one; the ending the settle files. Its presence is what "errored" means.
    readonly failure: FailedEnding | undefined;
    // What the turn showed of its own work, noted as it settles and filed on the card by the settle; spent with the turn.
    readonly proof: TurnProof | undefined;
    // Where its work went besides its branch, noted as it closes and filed by the settle the same way.
    readonly reach: TurnReach | undefined;
    // The last code review the turn reported, counted from its `review` frame; the settle stamps and files it.
    readonly review: Omit<ReviewTally, "at"> | undefined;
    // A recovery the daemon is already running and will re-run on its own; the one ending that survives the settle.
    readonly resuming: boolean;
    // What the card shows of the land lease; `begin` hides it, the next acquisition shows it again.
    readonly landing: boolean;
    // When the card began showing it, the first holder's claim; the card's clock on its Landing line. Set and cleared
    // with `landing`.
    readonly landingSince: number | undefined;
    // The ending this turn's `begin` replaced (turn-failure.ts endingSetAside), kept for a refusal at the door to go back
    // to once none of its words wait; spent once the words come back. Undefined before any turn began here since boot.
    readonly endingBefore: PriorEnding | undefined;
    // The held turn this one took the place of (`resume-superseded`), kept as long as `endingBefore` and for the same
    // refusal: turned away at the door, it took nobody's place (turn-failure.ts onReturned).
    readonly heldBefore: HeldRecord | undefined;
    // What this turn's `begin` found on the entry, whole, for one called back unsent to leave as it was.
    readonly entryBefore: EntryBefore | undefined;
}

// How a conversation stood before a turn began in it: its ending, and the session and settings it would go on with.
export type EntryBefore = Pick<PersistedAgent, "ending" | "sessionId" | "profile" | "pick" | "typed" | "awaited">;

// The land lease's holders, the running land and those queued behind it; a count, so it outlives any one turn.
export interface LandLease {
    readonly held: number;
}

// A held turn with the resume pass's own bookkeeping: when it was held, whether its one dispatch went out, how many
// rungs of the stop ladder it inherited, and, for a spent allowance's, what the records last said about where it can go
// (limit-booking.ts HeldReading). The reading is the pass's alone to write (held-verdict.ts, `held-read`), kept here only
// because the card and the admission read it synchronously; never stored, so a restart reads it again.
export type HeldRecord = HeldTurn & { readonly recordedAt: number; readonly fired: boolean; readonly tries: number; readonly reading?: HeldReading };

/**
 * Whether a spent allowance holds this conversation and its window is known to be shut at `now`: a turn started then
 * is refused before the model sees it. The window is the route the held turn would go on, as the pass last read it,
 * else the refusal's own instant (limit-booking.ts heldReopen). No known instant is never shut, as the card reads it
 * (agentStatus.limitClosed). Shut until the grace after the reopen is out (limit-booking.ts sendableAt), so the held
 * turn's own re-run, booked for that instant, still goes ahead of the words waiting on it.
 */
export const windowShut = (held: HeldRecord | undefined, now: number): boolean => {
    const reopensAt = heldReopen(held);
    return reopensAt !== undefined && sendableAt(reopensAt) > now;
};

// The turn a wall stranded, until a press or the resume pass (turn-resume.ts) fires it or a new turn supersedes it.
export interface ResumeRecords {
    readonly held: HeldRecord | undefined;
    // (2026-12-28) The held turn a message took the place of before the door turned that message away, while its words
    // wait. Nothing fires it and no card offers it: it goes with those words (`resume-superseded` answers it, as it does a
    // hold), or is `held` again once none of them wait (turn-failure.ts withdrawRefusal).
    readonly setAside: HeldRecord | undefined;
    // A re-mint in flight, so a slow one isn't refired by the next pass underneath itself.
    readonly authFiring: boolean;
    // Rungs the stop ladder has spent without the run getting anywhere. Kept apart from `held`, which every turn start
    // wipes, since a count kept there would reset itself on the very fire it bounds.
    readonly stopTries: number;
}

// A steered message's before-state checkpoint, reserved the instant the turn accepts the message and filled once its
// capture resolves: position is fixed at reserve time, so two captures finishing out of order can't swap messages.
export interface SteerSlot {
    readonly id: number;
    readonly checkpoint: TurnCheckpoint | undefined;
}

export interface SteerSlots {
    // The id the next reservation takes; never reused, so a capture landing after its box was taken fills nothing.
    readonly next: number;
    readonly slots: readonly SteerSlot[];
}

export interface ConversationState {
    readonly phase: ConversationPhase;
    readonly turn: TurnRuntime;
    readonly land: LandLease;
    readonly resume: ResumeRecords;
    // Whether a person has steered the turn now running: proof somebody is at the composer, read live by the gates that
    // would otherwise refuse an unattended turn's asks. The next turn starts unwatched again.
    readonly steered: boolean;
    readonly steers: SteerSlots;
    // A permission granted on a card restored after a restart, taken once by the resumed turn's re-run of the same tool
    // so the gate doesn't ask twice.
    readonly grant: RestoredGrant | undefined;
    // What the card lists of its background jobs, running first and then how recent ones ended, as background-jobs.ts
    // last published it. No turn resets it: a job ends whenever its command does, as often as not between turns.
    readonly jobs: readonly AgentJob[];
    // Its workflow runs still going, as live-runs.ts last published them: a run outlives the turn that started it, so no
    // turn resets this either.
    readonly scriptRuns: readonly AgentScriptRun[];
    // Its armed watches as the card lists them, as watchers.ts last published them: armed as one turn ends, fired hours
    // later, so no turn resets this either.
    readonly watches: readonly AgentWatch[];
    // Which of those wait for a command its own turn left running, by id; every other waits for something outside.
    readonly jobWatches: readonly string[];
    // (2026-11-23) The jobs and watches a runner holds for a conversation that runs there, as its feed last said
    // (runners/live/runner-feed.ts): kept apart from this daemon's own, which its pumps replace whole, and shown beside
    // them on the card. Empty for every conversation that runs here, and once its runner's socket goes.
    readonly runnerJobs: readonly AgentJob[];
    readonly runnerWatches: readonly AgentWatch[];
    // What it still waits on people for, as needs.ts last published it: a need outlives the turn that raised it, so no
    // turn resets this either.
    readonly needs: readonly AgentNeed[];
    // The loop running on it and the workflow step it is, as their pumps last published them; a workflow step's is kept
    // after its run ends, since the card is read long after to say why the branch exists.
    readonly loop: NonNullable<AgentSummary["loop"]> | undefined;
    readonly workflow: NonNullable<AgentSummary["workflow"]> | undefined;
    // The in-flight record of the run that holds, or is about to hold, the turn (turn-journal.ts), and which run filed
    // it: unwritten until the `begin` that writes it with the turn's entry, so neither is ever on disk without the other.
    readonly journal: { readonly run: string; readonly entry: JournalledTurn; readonly written: boolean } | undefined;
    // What waits for its next turn (conversation-queue.ts), written onto the entry at every change and read back from it
    // by an actor made after a restart.
    readonly queue: TurnQueue;
    // What left the queue with a run whose turn is not stored yet: written with the queue, and waiting for nobody
    // (decide/outgoing-decide.ts).
    readonly outgoing: readonly OutgoingItem[];
    // A hold on the prompt cache while the conversation sits idle; the next turn to begin takes it.
    readonly keepWarm: KeepWarm | undefined;
}

export interface RestoredGrant {
    readonly tool: string;
    readonly always: boolean;
    readonly grantedAt: number;
}

const NO_RESUME: ResumeRecords = { held: undefined, setAside: undefined, authFiring: false, stopTries: 0 };

export const NO_USAGE: TurnUsage = { costUsd: 0, inputTokens: 0, outputTokens: 0, toolUses: 0, subagents: 0 };

type Spent = { readonly [K in Exclude<keyof TurnUsage, "unpriced">]?: number | undefined };

// What a frame spent, added to the turn's running usage (conversation-decide.ts's usage, tool_call and subagent frames).
export const counted = (turn: TurnRuntime, spent: Spent): TurnRuntime => ({
    ...turn,
    usage: {
        costUsd: turn.usage.costUsd + (spent.costUsd ?? 0),
        inputTokens: turn.usage.inputTokens + (spent.inputTokens ?? 0),
        outputTokens: turn.usage.outputTokens + (spent.outputTokens ?? 0),
        toolUses: turn.usage.toolUses + (spent.toolUses ?? 0),
        subagents: turn.usage.subagents + (spent.subagents ?? 0),
        ...opt("unpriced", turn.usage.unpriced),
    },
});

// A usage frame that counted tokens and named no price leaves the turn's cost a lower bound, which its settle files.
export const pricedBy = (turn: TurnRuntime, frame: Extract<AgentEvent, { kind: "usage" }>): TurnRuntime =>
    frame.costUsd === undefined && ((frame.inputTokens ?? 0) > 0 || (frame.outputTokens ?? 0) > 0 || (frame.cacheReadTokens ?? 0) > 0 || (frame.cacheCreationTokens ?? 0) > 0)
        ? { ...turn, usage: { ...turn.usage, unpriced: true } }
        : turn;

export const freshRuntime = (run?: string): TurnRuntime => ({
    run,
    lastAt: undefined,
    answeredAt: undefined,
    activity: undefined,
    contextTokens: undefined,
    contextWindow: undefined,
    promptCache: undefined,
    keepable: undefined,
    keptWarm: undefined,
    checklist: undefined,
    promptToFile: undefined,
    sessionId: undefined,
    usage: NO_USAGE,
    failure: undefined,
    proof: undefined,
    reach: undefined,
    review: undefined,
    resuming: false,
    landing: false,
    landingSince: undefined,
    endingBefore: undefined,
    heldBefore: undefined,
    entryBefore: undefined,
});

// Where a conversation this daemon has not heard from yet starts: after a boot, every one of them, holding whatever its
// entry kept waiting.
export const idleConversation = (queue: TurnQueue = NO_QUEUE): ConversationState => ({
    phase: { kind: "idle" },
    turn: freshRuntime(),
    land: { held: 0 },
    resume: NO_RESUME,
    steered: false,
    steers: { next: 0, slots: [] },
    grant: undefined,
    jobs: [],
    scriptRuns: [],
    watches: [],
    jobWatches: [],
    runnerJobs: [],
    runnerWatches: [],
    needs: [],
    loop: undefined,
    workflow: undefined,
    journal: undefined,
    queue,
    outgoing: [],
    keepWarm: undefined,
});

export const runningPhase = (state: ConversationState): RunningPhase | undefined => (state.phase.kind === "running" ? state.phase : undefined);

/** The run a turn beginning now goes by: the one its claim named, which not every claim does. */
export const claimedRun = (state: ConversationState): string | undefined => (state.phase.kind === "starting" ? state.phase.run : undefined);

/** Whether a turn is in flight: claimed, begun, or settled with its run still unwinding. */
export const turnInFlight = (state: ConversationState | undefined): boolean =>
    state !== undefined && state.phase.kind !== "idle" && state.phase.kind !== "rewinding";

/** Whether the conversation is being deleted for good right now. */
export const isDeleting = (state: ConversationState | undefined): boolean => state?.phase.kind === "rewinding" && state.phase.deleting === true;

/** Whether nothing holds the conversation that could still change its work: at rest, or a settled turn's run unwinding. */
export const resting = (state: ConversationState): boolean => state.phase.kind === "idle" || state.phase.kind === "closing";

// Mid-sentence rather than merely alive: a park or a chosen ending already counts as quiet enough to rebase under.
export const writing = (state: ConversationState): boolean => {
    const running = runningPhase(state);
    return running !== undefined && running.stopping === undefined && running.parked.length === 0;
};

// Whether a turn is unwinding or a land or resume holds the card; a settled card must not borrow `lastAt` for recency.
export const activityLive = (state: ConversationState): boolean => state.phase.kind === "running" || state.turn.resuming || state.turn.landing;

/**
 * What runs the conversation again with nobody pressing anything. `own`: its own work goes on, since a command its turn
 * left running ends (a watch that job was handed to as the turn closed), or words the sandbox or an agent sent wait in a
 * queue nothing holds (a booked one waits on its own time, not a wake). `outside`: only a watch or a time it set itself,
 * so what it did is done and it comes back if something elsewhere asks for more. Read from what the conversation holds,
 * never predicted: the turn's close arms every wake before its land asks, so no job is left whose wake is still to come.
 */
export type Wake = "none" | "own" | "outside";

export const wakeOf = (state: ConversationState): Wake => {
    const words = holdOf(state.queue) === undefined && waitingOf(state.queue).some((item) => item.voice !== "person");
    if (words || state.watches.some((watch) => state.jobWatches.includes(watch.id))) {
        return "own";
    }
    return state.watches.length > 0 ? "outside" : "none";
};

/** Whether it runs again by itself at all: the one reading fixStance and the card share (AgentSummary.awaitingWake). */
export const awaitingWake = (state: ConversationState): boolean => wakeOf(state) !== "none";

/**
 * Whether its work is not to land until that wake: the turn it brings finishes what this one began. A watch on something
 * outside holds nothing, or work that was finished waits hours for a release (2026-12-24: 6.5 h and 16 h, with no way to
 * land it but the diff). A `child` waits for any wake: its parent takes its work as finished when it hears from it.
 */
export const landWaits = (wake: Wake, child: boolean): boolean => wake === "own" || (child && wake === "outside");
