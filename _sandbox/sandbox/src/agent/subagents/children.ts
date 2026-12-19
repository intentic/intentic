import { within } from "@intentic/base/async";
import { errorMessage } from "@intentic/base/errors";
import type { WorkPlace } from "../../workload/resource-budget.js";
import { conversationProfile, worktreeOf } from "../../conversations/registry/agents-store.js";
import { parentOfActor } from "../../auth/principal.js";
import type { AgentCapabilities } from "@intentic/sandbox-contract/models/agent-runtimes";
import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import type { AgentHarness, AgentProvider, FreshOf, TurnProfile } from "@intentic/sandbox-contract/schemas/agent";
import type { AskQuestion, ChildAgentAsk, ChildMove, ChildRun } from "@intentic/sandbox-contract/events/requests";
import { turnBreaksOf } from "@intentic/sandbox-contract/schemas/sandbox-mode";
import type { LimitPolicy } from "@intentic/sandbox-contract/schemas/turn-break";
import { capabilitiesOf } from "@intentic/sandbox-contract/models/agent-catalog";
import { childRunOf } from "@intentic/sandbox-contract/events/child-run";
import {
    allowedWords,
    answerLostWords,
    fellBackWords,
    messageLostWords,
    movedHereWords,
    notStartedWords,
    stoppedWords,
    workingWords,
} from "@intentic/sandbox-contract/events/child-news";
import { newConversationId, SUBAGENT_PREFIX } from "@intentic/sandbox-contract/ids/conversation-ids";
import { type Holding, type LiveRun, liveRunOf } from "../../conversations/actor/conversation-holdings.js";
import type { ConversationActors } from "../../conversations/actor/conversation-actors.js";
import { type TurnStanding, turnStandingOf } from "../../conversations/actor/turn-standing.js";
import type { Services } from "../../composition.js";
import { markConversationTaint, RUNTIME_SOURCE } from "../../guard/turn-taint.js";
import { delegationLimits } from "./starting/limits.js";
import { type KillCause, killNote, runtimeKilled, witnessedKillCause } from "./child-death.js";
import { ownKillOf, recentMemoryKills } from "../run/turn/holds/memory-kill.js";
import { noteChildWork } from "./child-verification.js";
import { type SpawnableProvider, spawnableProviders, withChildEffort } from "./spawn-catalog.js";
import { heldResult, moveGate, moveUndone, type Placed, releasedGate, startGate } from "./fan-out-budget.js";
import {
    blockedMoveReporter,
    markSubagentEndingReported,
    noteSpawnedChild,
    openSpawnedChild,
    type SpawnedChildBirth,
    subagentEndingReported,
    type SubagentTurn,
    type SubagentWaitOptions,
} from "./subagents.js";
import { childLandingWords, runnerParentWords, sayToParent } from "../../conversations/land/child-lands.js";
import { runnerOfParent } from "../../conversations/land/land-target.js";
import { endPause, pauseChild } from "./paused-children.js";
import { FAN_OUT, type Lane, sameLane, siblingNewsWords } from "./fan-out-governor.js";
import { waitForWork, type WorkWaitOutcome } from "./waiting/work-wait.js";
import { deliverWake } from "../../seams/wake-delivery.js";
import { spokenBy } from "../../seams/turn-speaker.js";
import type { TurnInput } from "../../seams/turn-starter.js";
import type { DomainEventMap } from "../../seams/domain-events.js";
import { opt } from "../../opt.js";
import { dispatchOf, placementOf } from "../../runners/child-placement.js";
import { RUNNER_PREP_FAILED } from "../../runners/runner-dispatch.js";
import { replyOnRunner } from "../../runners/runner-requests.js";
import { childPlacementRefusal, placeStartingChild } from "./child-placement-live.js";
import type { DelegateAsk } from "../../links/linked-children.js";
import type { LinkListing } from "../../links/link-listing.js";
import { type ChildRehome, type ChildSpawnAsk, canonicalRehome, canonicalSpawn, childOpening, childRecordOf, childRouting, failedOnCapacity, movesOn, onceOnly, onOwnLane, type OwnLane, parentLaneOf, pendingOf, providerRefusal, rehomeChild, rehomedSpec, repointedNote, taskLine, wearingParent, withRun } from "./child-spec.js";
import { LINKED_MERGE, LINKED_REHOME, NOT_STARTED, START_SUMMARY, carryOnWords, heldAnswer, heldMessage, heldStart, movedWords, headingsOf, nowhereToAsk, questionWords, quoted, startedWhy } from "./child-words.js";
import { childEnding, takeServedModel } from "./child-listing.js";
import { type HeldChild, heldChildrenOf, mergeChild, noSuchChild, settleHeldChild } from "./child-held.js";
import { type ResultSchema, type ResultValue, turnResult } from "./child-result.js";
import { briefOf, opensWithBrief, takeBriefRead, withBrief } from "./starting/child-brief.js";
import { resetRoomLineForTest, wakeParentUnstarted } from "./starting/child-room.js";
import { admitAndStart, type StartedChildTurn } from "./starting/child-start.js";
import type { FirstRoom } from "./starting/child-room.js";
import { resetChildDiskRoomLineForTest } from "../run/placement/child-disk-room.js";
import { AFTER_SKIPPED, afterDue, afterMoved, afterRefusal, afterSummary, resetAfterForTest, startAfterNow, waitForSiblings } from "./starting/child-after.js";
import { CHILDREN, childResultOf, closeUnstarted, keepChild, PERSON_RUNS, refundReservedSeat, SEAT_LINE, SEATS, settleChild } from "./child-records.js";
import { ALL_CHILDREN, cancelChild, endUnstarted } from "./family/child-cancel.js";
import { haltOf, liftHalt, liftHaltOnStart } from "../../conversations/actor/conversation-halt.js";
import { type Admission, admit, askOwner, HELD_MOVES, labelOf, notYet, parentTaint, refusedByRules, restoredStartAnswer, TURN_GRANTS, unanswerableWhy, unmovable } from "./child-gates.js";
import { ROSTER } from "../../conversations/actor/subagent-roster.js";
import { spawnCheckoutCostNote } from "./starting/spawn-checkout-note.js";
import { quietLaneSpawnNote } from "./quiet-lane-words.js";
import { retryLink } from "./retries/retry-chains.js";
export type { ChildRehome, ChildSpawnAsk, OwnLane } from "./child-spec.js";

// Spawns, steers and answers full agents from inside a turn, on any connected provider; a child is an ordinary
// conversation on the same turn pump, queued until the box has memory for it. A parked question is the parent's to
// answer; a permission or plan hold is the owner's alone. A child outlives its parent's own turn.

/**
 * What a parent is told as its child starts, or, `held`, as it waits (for room, a seat, the owner), its note saying for
 * what. What the owner changed on the gate's card, when they did, leads, since it is what the parent must not report
 * wrongly.
 */
export const spawnedNote = (id: string, note?: string, held = false): string =>
    held ? `${note ?? ""} Supervise it with wait(target: "${id}").`.trim() : `${note === undefined ? "" : `${note} `}Started. Supervise it with wait(target: "${id}").`;

// Chars of the child's closing text kept inline on the roster row; the full text is in its own transcript.
const REPORT_KEPT = 2_000;
// Chars of it a wait hands over whole: a report is a message, not a transcript, so this bounds only a runaway one.
const REPORT_WHOLE = 60_000;

export interface ChildSpawnSpec {
    readonly prompt: string;
    // Shown on the roster row and as the child's title, which the naming pass keeps; falls back to the prompt's head,
    // which it names, if omitted.
    readonly description?: string;
    // Required with `model` once a door's ask is filled from its parent's own lane (child-spec.ts onOwnLane), taken
    // verbatim — except for a model spawn-catalog.ts measures as spent, which is refused before a seat is taken
    // (spentAsked). It gates nothing else: an unmeasured model is asked as named.
    readonly provider: AgentProvider;
    readonly model: string;
    readonly harness?: AgentHarness;
    readonly effort?: string;
    // Named only by an owner re-pointing the child on the gate's card; no door lets the agent set them.
    readonly thinking?: boolean;
    readonly fast?: boolean;
    readonly account?: string;
    // Runner id, or "here" to pin this sandbox; absent lets the fleet scheduler place it.
    readonly on?: string;
    // Where it goes by itself, in this order, when its own provider refuses it in a way no wait soon answers: an account
    // refused outright, a model off the plan, a spent allowance with no reset or one past FAR_RERUN_MS, the horizon such a
    // child keeps (childRerunHorizonMs). It moves in
    // its own worktree onto the next one the records do not call spent, and its parent is told.
    readonly fallbacks?: readonly ChildRehome[];
    // The JSON Schema its result must match (child-result.ts): it gets a `result` tool taking that shape, and a wait
    // hands the value over as `result`.
    readonly result?: { readonly schema: ResultSchema };
    // A worker of a workflow run (script-runs.ts): its endings go to the run, which reads them, and never wake its parent
    // as reports of their own.
    readonly run?: { readonly id: string };
    // A review or test session on the work of a subagent this parent spawned (child-gates.ts freshGate), reporting to it.
    readonly freshOf?: FreshOf;
    // Its parent's role, set by spawnChild over whatever was asked (child-spec.ts wearingParent).
    readonly actsAs?: string;
    // (2026-12-01) Whether a safety stop may move the child onto another model (AgentTurn.safeguardFallback): its parent
    // turn's own answer (child-spec.ts wearingParent), never the agent's ask.
    readonly safeguardFallback?: true;
    // Siblings it starts after: it waits, filed, until each has finished and its work is in the parent's checkout
    // (child-after.ts). Taken off the spec as the spawn files it.
    readonly after?: readonly string[];
    // Workspace-relative folders this child needs; persisted with its conversation and applied on every checkout.
    readonly paths?: readonly string[];
    // The settled child of the same parent this spawn retries, and the task id of the chain they share: the id of its
    // first child, set by the spawn (retry-chains.ts retryLink), never by the caller.
    readonly retryOf?: string;
    readonly taskId?: string;
}

export interface ChildParent {
    readonly conversationId: string;
    // Parent turn's working tree path, as the roster handle sees it.
    readonly cwd: string;
    // The provider and model the parent's live turn runs on: what a spawn naming neither runs on, and a lane its own
    // answers prove (governedStart). Absent for a parent rebuilt off a record, which spawns nothing new.
    readonly lane?: OwnLane | undefined;
}

export type ChildSpawnResult =
    // `id` is the child's conversation id: also the roster record's id and the wait tool's target. `note` says what the
    // owner changed before allowing it, so the parent's report names the model that actually did the work, or, `held`,
    // that the owner is still being asked.
    // `open`, on a refusal, is a need now asking a person for something before it can go (a delegate's pairing card).
    | { readonly ok: true; readonly id: string; readonly note?: string; readonly held?: true }
    | { readonly ok: false; readonly message: string; readonly open?: string };

export type ChildActionResult = { readonly ok: true; readonly note?: string } | { readonly ok: false; readonly message: string };

// Full card a child is parked on, not just a summary; lets `answer` show real options and enforce the kind rule.
export interface PendingChildCard {
    readonly kind: "question" | "permission" | "plan";
    readonly requestId: string;
    readonly questions?: readonly AskQuestion[];
}

// Everything known about one child, keyed by its conversation id. `spec`/`sessionId` are what a follow-up resumes with;
// `pending` is the escalation ladder's state. Held in memory and written down as it moves (keepChild below,
// spawned-children.ts), so a restart brings back what a parent supervises it by; the rest (a card it is parked on, a
// wait for memory) is this process's and starts afresh.
export interface ChildRecord {
    readonly parent: string;
    // Replaced only by a re-home (rehomeChild), never by a follow-up drifting.
    spec: ChildSpawnSpec;
    // What every turn of this child runs as, resolved once at spawn, so a follow-up never drifts to another model; a
    // re-home moves it whole.
    profile: TurnProfile;
    readonly depth: number;
    readonly cwd: string;
    sessionId: string | undefined;
    running: boolean;
    // A due automatic limit retry has reserved its live seat until run.started adopts the turn.
    resumeSeat?: boolean;
    // When `running` was last set; invariant.ts compares this to tell a not-yet-started record from a stale one.
    startedAt: number;
    pending: PendingChildCard | undefined;
    // Waiting for memory before its turn starts: `running`, with no turn yet to steer.
    queued: boolean;
    // Whether a model has read its brief: set on the first answer of a turn that carried it, or as such a turn finishes
    // (child-brief.ts), and kept on its file. Until then every turn the sandbox starts on it opens with the brief.
    briefRead?: boolean;
    // Waiting for a turn somebody else started on its conversation to end before this one starts: `running`, with no
    // turn of the parent's to steer either.
    behind: boolean;
    // What of it waits on the owner's answer to a card: its start, or the parent's last message to it; or its start,
    // held by the fan-out governor until a sibling on its provider is answered or a seat on it frees (`lane`); or its
    // start, waiting for one of its parent's running children to end (`seat`, child-admission.ts); or its start, waiting
    // for the siblings its spawn named (`after`, child-after.ts).
    held: "start" | "message" | "lane" | "seat" | "after" | undefined;
    // The siblings its start waits for, or waited for: its opening note says their work is in (child-preamble.ts).
    after?: readonly string[] | undefined;
    // Turns of it its parent paid a seat for (its start and every follow-up), which a restart counts back into the
    // parent's lifetime budget.
    turns: number;
    // What its parent's turn had taken in as it spawned it (child-gates.ts parentTaint): every turn that opens with its
    // brief starts tainted by it. Kept in memory only.
    briefOutside?: string | undefined;
    // The accepted start and its order across a restart; a lane hold already reserves one seat.
    startHold?: import("./spawned-children.js").SpawnedChild["startHold"];
    // Writes the current record through its history handle, including cancellations through the narrow cancel port.
    persist?: () => void;
    // The OOM killer's count as its current turn started, so its ending can tell a kill from its own failure.
    oomKillsAtStart: number | undefined;
    // Its last settled turn's whole closing message: what a wait hands over where the roster row's summary cut it.
    report: string | undefined;
    // What its last settled turn handed back against `spec.result`: the value, or why there was none.
    result: { readonly value: ResultValue } | { readonly error: string } | undefined;
    // The value its `result` tool took during the turn under way, which that turn's ending reads (child-result.ts).
    submitted: { readonly value: ResultValue } | undefined;
    // Its parent cancelled it: the turn that stops, or the start that is kept from happening, ends as killed.
    cancelled: boolean;
    // Its turn was refused in a way its spawn's fallbacks answer, or (`here`) its runner could not prepare the workspace
    // so it goes on in this sandbox (runHere): set the moment the refusal arrives, so the report of the run that ended is
    // not told to the parent as the end (child-report.ts), and cleared once the move is made or fails.
    movingOn: { readonly failure: string; readonly here?: true } | undefined;
    // Its turn ended on a wall the sandbox re-runs it past by itself: what stopped it, the run that ended so, and what
    // stops the watch that ends the pause as failed if the re-run never comes (paused-children.ts). Written on its file
    // as `paused`, so a restart brings it back with the child.
    paused: { readonly failure: string; readonly run: string | undefined; readonly stop: () => void } | undefined;
    // A turn not its parent's that started on it while its record still read running: the run, and how it started. The
    // turn it follows lets go of the conversation before it is on the record, and a held re-run starts in that gap, so
    // this run is taken once that turn settles (adoptLateStart). This process's alone, never written to its file.
    lateStart?: { readonly run: string; readonly started: DomainEventMap["run.started"] } | undefined;
}

// The supervisor a turn armed for the `/children` routes, which have no tool mount to gate; held under its own id.
const SUPERVISORS: Holding<ChildSupervisor> = { name: "child supervisors" };

// Where a conversation's children, seats and supervisor are held: each conversation's actor.
type Actors = Pick<ConversationActors, "holdings">;

/** Records that this conversation's shell may supervise children; `supervisor` is the exact object a tool call uses. */
export const armSupervisor = (actors: Actors, conversationId: string, supervisor: ChildSupervisor): void => {
    actors.holdings(SUPERVISORS).hold(conversationId, conversationId, supervisor);
};

/**
 * Takes back an earlier turn's arming: planned for every turn that may not supervise, since the arming is the gate the
 * shell's doors read, and one left standing let a later turn its role or outside content kept from spawning hand work on.
 */
export const disarmSupervisor = (actors: Actors, conversationId: string): void => {
    actors.holdings(SUPERVISORS).drop(conversationId);
};

/** The armed supervisor for a conversation, or undefined if none was armed. */
export const supervisorFor = (actors: Actors, conversationId: string): ChildSupervisor | undefined =>
    actors.holdings(SUPERVISORS).get(conversationId);

// Whether this conversation is a spawned child, per its parent's record (the `sub-` prefix is cosmetic, not
// authoritative). Used to stop anything starting a turn on a child whose report already reached its parent.
export const isSpawnedChild = (actors: Actors, conversationId: string): boolean => actors.holdings(CHILDREN).has(conversationId);

// How deep a conversation sits under the spawns above it; 0 for one nobody spawned.
export const spawnDepthOf = (actors: Actors, conversationId: string): number => actors.holdings(CHILDREN).get(conversationId)?.depth ?? 0;

// A spawned child may still spawn helpers of its own, but a hand-off to another sandbox stays with the conversation
// nobody spawned (2026-11-30). Said by every door a hand-off goes through, since each ends in the supervisor's `delegate`.
const SPAWNED_HAND_OFF =
    "This conversation may not hand work on: another conversation spawned it, and handing work to another sandbox stays with the conversation nobody spawned.";

// Why a turn no supervisor was armed for may not hand work on, as far as its standing says.
const unarmedWhy = (standing: TurnStanding | undefined): string => {
    const role = standing?.role === undefined ? "its role" : `its role (${standing.role.name})`;
    if (standing === undefined) {
        return "no turn that may delegate has been planned on it since the sandbox started.";
    }
    if (!standing.powers.delegate) {
        return `${role} does not delegate.`;
    }
    if (!standing.powers.shell || standing.powers.files !== "write") {
        return `${role} holds no shell or no write access, and a delegating turn holds both.`;
    }
    return "its turn was started by outside content, or sits at the owner's delegation depth.";
};

/**
 * Why this conversation may not hand work to another sandbox now, or undefined when it may: a turn no supervisor was armed
 * for, and a conversation another one spawned. The doors a turn's own tools reach ask it before the hand-off (the
 * `agents delegate` route, a link card's `delegate`); the supervisor's own `delegate` refuses a spawned child as well,
 * for the doors that reach it with no arming read (a contact's `delegate`, a runner's forwarded call).
 */
export const handOffRefusal = (actors: Actors, conversationId: string): string | undefined => {
    if (spawnDepthOf(actors, conversationId) > 0) {
        return SPAWNED_HAND_OFF;
    }
    return supervisorFor(actors, conversationId) === undefined ? `This conversation may not hand work on: ${unarmedWhy(turnStandingOf(actors, conversationId))}` : undefined;
};

// Every child this daemon knows of, for invariant.ts to cross-check against live turns. Settled children stay listed
// since a follow-up `send` resumes them.
export const childLedger = (
    actors: Actors,
): readonly {
    readonly conversationId: string;
    readonly parent: string;
    readonly running: boolean;
    readonly startedAt: number;
}[] =>
    actors
        .holdings(CHILDREN)
        .entries()
        .map(([conversationId, kid]) => ({ conversationId, parent: kid.parent, running: kid.running, startedAt: kid.startedAt }));

// Clears the child, seat and supervisor holdings for a fresh test.
export const resetChildrenForTest = (actors: Actors): void => {
    actors.holdings(CHILDREN).clear();
    actors.holdings(SEATS).clear();
    actors.holdings(SUPERVISORS).clear();
    actors.holdings(TURN_GRANTS).clear();
    actors.holdings(HELD_MOVES).clear();
    actors.holdings(PERSON_RUNS).clear();
    FAN_OUT.reset();
    SEAT_LINE.reset();
    resetRoomLineForTest();
    resetChildDiskRoomLineForTest();
    resetAfterForTest();
};

/**
 * Full question a blocked child is parked on. Undefined if it is parked on a consent hold (the owner's, never the
 * parent's) or not parked at all.
 */
export const pendingQuestionOf = (actors: Actors, childId: string): PendingChildCard | undefined => {
    const pending = actors.holdings(CHILDREN).get(childId)?.pending;
    return pending?.kind === "question" ? pending : undefined;
};

/**
 * Why a child's runtime was killed under it, as the ending its parent reads; undefined for a failure of its own. Judged
 * as any conversation's dead runtime is (failure-queries.ts memoryDeathOf): memory's by a kill on record of a process
 * the child started itself (memory-kill.ts ownKillOf), which names it the likely cause as its own hold does, else by the
 * budget's own witness; never by another conversation's kill alone. A witness that cannot be read leaves it outside.
 * `comesBack`: the child's failure frame promised a re-run the sandbox sends by itself (held for the memory release).
 */
export const childKillNote = async (
    services: Pick<Services, "conversations" | "resources" | "config" | "logger">,
    childId: string,
    failure: string,
    comesBack = false,
): Promise<string | undefined> => {
    if (!runtimeKilled(failure)) {
        return undefined;
    }
    const kills = await recentMemoryKills(services.config.historyRoot, Date.now()).catch((error: Error) => {
        services.logger.warn({ err: error, conversationId: childId }, "subagent: the memory kills on record could not be read, the child's death is judged by the budget alone");
        return [];
    });
    const own = ownKillOf(kills, childId);
    const cause =
        own === undefined
            ? await witnessedKillCause(services, childId).catch((error: Error): KillCause => {
                  services.logger.warn({ err: error, conversationId: childId }, "subagent: the budget's readings could not be read, the child's death is named from outside");
                  return "outside";
              })
            : "memory";
    return killNote(cause, failure, own, comesBack);
};

// What a child's turn has shown so far, as its frames are followed; the report is its last closed bubble.
export interface ChildTurnTally {
    bubble: string;
    report: string;
    toolUses: number;
    tokens: number;
    failure: string | undefined;
    // A re-run of this same turn the sandbox booked for itself, as its failure frame states it.
    rerun: { readonly at?: number | undefined } | undefined;
    // Whether the provider answered at all: what proves its lane to the fan-out governor.
    answered: boolean;
    // The failure frame's code, which says whether a wait answers it (a spent allowance) or nothing here does.
    code: string | undefined;
    // Whether its parent was told this turn runs on another model than it was spawned on.
    substituted: boolean;
    // Whether the failure came as an error frame of its turn, rather than a start the sandbox could not make.
    errored: boolean;
    // Whether the turn opens with the child's brief, so its first answer means a model read it (child-brief.ts).
    carriesBrief: boolean;
    // It waited out the room ceiling and never started: its parent is woken to hear it (child-room.ts).
    ceiling: boolean;
}

const freshTally = (carriesBrief: boolean): ChildTurnTally => ({ bubble: "", report: "", toolUses: 0, tokens: 0, failure: undefined, rerun: undefined, answered: false, code: undefined, substituted: false, errored: false, carriesBrief, ceiling: false });

// The first frame the provider itself produced proves the child's lane, and starts whatever waited on it.
const takeAnswer = (childId: string, tally: ChildTurnTally, event: AgentEvent): void => {
    if (tally.answered || !ANSWERS.has(event.kind) || ("parentToolUseId" in event && event.parentToolUseId !== undefined)) {
        return;
    }
    tally.answered = true;
    FAN_OUT.answered(childId);
};
const ANSWERS: ReadonlySet<AgentEvent["kind"]> = new Set(["delta", "thinking", "tool_call"]);

// The child's own prose, top level only: a sub-delegation's words are not its report.
const takeProse = (tally: ChildTurnTally, event: Extract<AgentEvent, { kind: "delta" | "text_end" }>): void => {
    if (event.parentToolUseId !== undefined) {
        return;
    }
    if (event.kind === "delta") {
        tally.bubble += event.text;
        return;
    }
    // The last closed bubble is the report; earlier text is only a greeting.
    tally.report = tally.bubble.trim() === "" ? tally.report : tally.bubble;
    tally.bubble = "";
};

// Wakes the parent with a question its child parked on, where no wait of the parent's took it: a parent with no live turn
// hears of nothing else until the child ends, so the child would sit blocked until a person happened to look. Said
// through the door a child's report takes (child-report.ts): into the parent's live turn, else a turn of its own.
// `reported` files the move as handed over once the parent has it, so a later wait does not return it again. Never
// throws: it runs off a frame of the child's turn, which must not fail with it.
const askParent = async (
    services: Services,
    childId: string,
    kid: ChildRecord,
    questions: readonly AskQuestion[],
    reported: () => void,
): Promise<void> => {
    const entry = services.agents.entry(kid.parent);
    if (entry === undefined || entry.archivedAt !== undefined) {
        return;
    }
    try {
        const receipt = await deliverWake(
            { turns: services.turns },
            {
                conversationId: kid.parent,
                prompt: questionWords(childId, kid.spec, questions),
                voice: "sandbox",
                source: "subagents",
                profile: conversationProfile(entry),
            },
        );
        if ("invalid" in receipt || "why" in receipt) {
            services.logger.info(
                { child: childId, parent: kid.parent, receipt },
                "child question: its parent took nothing, it waits on a wait or the owner",
            );
            return;
        }
        reported();
    } catch (error) {
        services.logger.warn({ err: error, child: childId }, "child question: could not be said to its parent");
    }
};

// A card the child parked on: blocked, saying on what, with the whole card kept for `answer`. A question no parked wait
// took also wakes the parent, which is the one to answer it; a permission or plan card is the owner's, and the owner's
// own devices hear of it (the awaiting push), never the parent.
const takeParked = (services: Services, childId: string, kid: ChildRecord | undefined, event: AgentEvent): void => {
    const parked = pendingOf(event);
    if (parked === undefined) {
        return;
    }
    if (kid !== undefined) {
        kid.pending = parked.card;
    }
    noteSpawnedChild(services.conversations, childId, { status: "blocked", summary: parked.summary });
    // Asked in the same step as the move: a wait answers inside it, so nothing can take the move in between.
    const reported = parked.card.kind === "question" ? blockedMoveReporter(services.conversations, childId) : undefined;
    if (kid !== undefined && reported !== undefined) {
        void askParent(services, childId, kid, parked.card.questions ?? [], reported);
    }
};

// The failure frame of a child's turn onto its tally, and whether it moves on: to its spawn's next fallback, or here,
// where its runner could not prepare the workspace (runHere).
const takeFailure = (kid: ChildRecord | undefined, tally: ChildTurnTally, event: Extract<AgentEvent, { kind: "error" }>): void => {
    tally.failure = event.message;
    tally.code = event.code;
    tally.errored = true;
    tally.rerun = event.autoResume === "scheduled" ? { at: event.nextAt } : undefined;
    if (kid === undefined) {
        return;
    }
    if (movesOn(kid, event)) {
        kid.movingOn = { failure: event.message };
        return;
    }
    // allow(dependency-text): this daemon's own words for the refusal (runner-dispatch.ts); unmatched, the child ends failed as before
    if (!kid.cancelled && event.message.startsWith(RUNNER_PREP_FAILED)) {
        kid.movingOn = { failure: event.message, here: true };
    }
};

// One frame of a child's turn onto its roster row and its tally. Normalized frames make this work across providers, and
// a child's own sub-delegations still count as its proof.
const takeChildFrame = (services: Services, childId: string, kid: ChildRecord | undefined, tally: ChildTurnTally, event: AgentEvent): void => {
    noteChildWork(services.conversations, event, childId);
    takeAnswer(childId, tally, event);
    if (takeBriefRead(kid, tally.carriesBrief, event)) {
        keepChild(services, childId);
    }
    switch (event.kind) {
        case "init":
            takeServedModel(services, childId, kid, tally, event.model);
            return;
        case "session":
            if (kid !== undefined && kid.sessionId !== event.sessionId) {
                kid.sessionId = event.sessionId;
                keepChild(services, childId);
            }
            return;
        case "delta":
        case "text_end":
            takeProse(tally, event);
            return;
        case "tool_call":
            if (event.parentToolUseId === undefined) {
                tally.toolUses += 1;
                noteSpawnedChild(services.conversations, childId, { toolUses: tally.toolUses, lastTool: event.name });
            }
            return;
        case "usage":
            tally.tokens += (event.inputTokens ?? 0) + (event.outputTokens ?? 0);
            noteSpawnedChild(services.conversations, childId, { tokens: tally.tokens });
            return;
        case "resolved":
            if (kid !== undefined) {
                kid.pending = undefined;
            }
            noteSpawnedChild(services.conversations, childId, { status: "running" });
            return;
        case "error":
            takeFailure(kid, tally, event);
            return;
        default:
            takeParked(services, childId, kid, event);
    }
};

// A live seat given back as a child's turn ends; the lifetime count keeps it.
const freeSeat = (services: Services, parent: string): void => {
    const seats = services.conversations.holdings(SEATS);
    const now = seats.get(parent);
    if (now !== undefined) {
        seats.hold(parent, parent, { live: Math.max(0, now.live - 1), total: now.total });
    }
    // A start waiting for a seat goes now (child-admission.ts).
    SEAT_LINE.freed(parent);
};

// Onto the first fallback the records do not call spent and the owner's rules let through without a card (a move the
// owner must allow is theirs to make, not the sandbox's), its seat given back first since the move takes one of its own.
// Answers whether it moved; a child that could not is put back on what it ran on.
const moveOnward = async (services: Services, childId: string, parent: string, kid: ChildRecord, failure: string, giveSeatBack: () => void): Promise<boolean> => {
    const from = kid.spec;
    const options = from.fallbacks ?? [];
    for (const [index, option] of options.entries()) {
        const target = await withChildEffort(services, rehomedSpec(from, option, options.slice(index + 1)));
        // A move the owner must allow is theirs to make, not the sandbox's: held counts as no.
        if ((await admit("fallback", { services, parent, spec: target, kid }, childId)).kind !== "proceed") {
            continue;
        }
        giveSeatBack();
        const sent = await moveAndFollow(services, { conversationId: parent, cwd: kid.cwd }, { kid, childId, to: target, message: carryOnWords(from, target, failure) });
        if (sent.ok) {
            void sayToParent(
                services,
                parent,
                fellBackWords({ child: childId, title: taskLine(from) }, `${from.provider}/${from.model}`, `${kid.spec.provider}/${kid.spec.model}`, failure),
            );
            return true;
        }
        return false;
    }
    return false;
};

// A child's record as its turn ends: nothing running or waiting, its whole closing message as its report, and, for one
// spawned with a result schema, what this turn handed back: its tool's value, else one read off that message. A turn that
// failed or was cancelled hands nothing back. What the tool took stays until the next turn starts, so the report read at
// the run's end reads the same (childTurnResult). A turn that carried the brief and finished delivered it.
const closeChildTurn = (kid: ChildRecord, whole: string, finished: boolean, carried: boolean): void => {
    kid.briefRead = kid.briefRead === true || (finished && carried);
    kid.running = false;
    kid.queued = false;
    kid.pending = undefined;
    kid.cancelled = false;
    kid.report = whole.slice(0, REPORT_WHOLE);
    if (finished) {
        kid.result = turnResult(kid.spec.result?.schema, kid.submitted, whole) ?? kid.result;
    }
};

// Settles a child's turn from its tally: its closing text as the report, a kill named from outside, a re-run the sandbox
// booked making it paused rather than failed, and its seat freed.
const settleChildTurn = async (
    services: Services,
    childId: string,
    parent: string,
    kid: ChildRecord | undefined,
    tally: ChildTurnTally,
): Promise<void> => {
    // What the room admitted for this turn goes back first: one refused or cancelled before it ran never showed in a
    // reading, and its reservation held its siblings' retries for room nothing used (2026-12-01, ADEMark C1).
    services.resources.release(childId);
    const whole = (tally.bubble.trim() !== "" ? tally.bubble : tally.report).trim();
    const closing = whole.slice(0, REPORT_KEPT);
    // Read while the record still says running, so a `send` cannot start a follow-up this settle then overwrites.
    const killed = tally.failure === undefined ? undefined : await childKillNote(services, childId, tally.failure, tally.rerun !== undefined);
    const cancelled = kid?.cancelled === true;
    FAN_OUT.ended(childId, { answered: tally.answered, failure: cancelled ? undefined : providerRefusal(tally) });
    const giveSeatBack = onceOnly(() => freeSeat(services, parent));
    const moving = await movedOn(services, { childId, parent, kid, whole }, { cancelled, killed }, giveSeatBack);
    if (moving === "moved") {
        return;
    }
    const { error, rerun } = await childEnding(services, childId, kid, tally, { cancelled, killed });
    if (kid !== undefined) {
        closeChildTurn(kid, whole, tally.failure === undefined && !cancelled, tally.carriesBrief);
    }
    if (rerun !== undefined && tally.failure !== undefined && error !== undefined && kid !== undefined) {
        pauseChild(services, childId, parent, kid, tally.failure, error);
    } else {
        settleChild(services.conversations, childId, {
            status: cancelled || killed !== undefined ? "killed" : tally.failure !== undefined ? "failed" : "completed",
            report: closing,
            ...opt("error", error), capacity: failedOnCapacity(tally),
        });
    }
    giveSeatBack();
    keepChild(services, childId);
    // Its report was held back while it was to move (child-report.ts): the parent hears how it ended after all.
    if (moving !== undefined && error !== undefined && kid !== undefined) {
        const why = moving === "stayed" ? "none of its fallbacks could take it" : "it could not run here instead either";
        void sayToParent(services, parent, stoppedWords({ child: childId, title: taskLine(kid.spec) }, `${why}. ${error}`));
    }
    adoptLateStart(services, childId, kid);
};

// A child whose refusal its fallbacks answer is moved before its turn settles: `moved` ends the settle there, `stayed`
// settles it as it ended and tells its parent, whose report was held back for the move; undefined is no move at all.
const movedOn = async (
    services: Services,
    ended: { readonly childId: string; readonly parent: string; readonly kid: ChildRecord | undefined; readonly whole: string },
    outside: { readonly cancelled: boolean; readonly killed: string | undefined },
    giveSeatBack: () => void,
): Promise<"moved" | "stayed" | "stayed here" | undefined> => {
    const { childId, parent, kid, whole } = ended;
    const moving = kid?.movingOn;
    if (kid === undefined || moving === undefined) {
        return undefined;
    }
    if (outside.cancelled || outside.killed !== undefined) {
        kid.movingOn = undefined;
        return undefined;
    }
    kid.running = false;
    kid.report = whole.slice(0, REPORT_WHOLE);
    const moved = moving.here === true ? await runHere(services, childId, parent, kid, moving.failure, giveSeatBack) : await moveOnward(services, childId, parent, kid, moving.failure, giveSeatBack);
    kid.movingOn = undefined;
    return moved ? "moved" : moving.here === true ? "stayed here" : "stayed";
};

/* A CHILD WHOSE RUNNER COULD NOT PREPARE ITS WORKSPACE RUNS HERE. Nothing ran on the runner, so the task is the sandbox's
   to place again: six children of one parent died at once on "Preparing the runner's workspace failed" (the
   shinobi-society audit, 2026-11-17), each with only a re-spawn left. It is taken off the runner and its turn goes again
   here, in the worktree its runner turns mirror into, opening on its brief while no model has read it; its parent hears
   where it went. One that cannot start here either stays stopped, and its parent hears why. */
const runHere = async (services: Services, childId: string, parent: string, kid: ChildRecord, failure: string, giveSeatBack: () => void): Promise<boolean> => {
    const runner = worktreeOf(services.agents.entry(childId))?.runner;
    if (runner === undefined || (await services.agents.placeHere(childId)) === undefined) {
        return false;
    }
    giveSeatBack();
    const words = `The runner "${runner}" could not prepare its copy of the workspace, so nothing of your last turn ran there: you now run here, in this sandbox, in the same worktree.`;
    const sent = await followUp(services, { conversationId: parent, cwd: kid.cwd }, kid, childId, words);
    if (sent.ok) {
        void sayToParent(services, parent, movedHereWords({ child: childId, title: taskLine(kid.spec) }, runner, failure));
    }
    return sent.ok;
};

// Follows a run of the child's to its end onto its roster row, whoever started it; one that never started settles as the tally says.
const followChildRun = async (
    services: Services,
    childId: string,
    parent: string,
    kid: ChildRecord | undefined,
    run: { readonly frames: () => AsyncGenerator<AgentEvent> } | undefined,
    tally: ChildTurnTally,
): Promise<void> => {
    try {
        if (run !== undefined) {
            for await (const event of run.frames()) {
                takeChildFrame(services, childId, kid, tally, event);
            }
        }
    } catch (error) {
        tally.failure = errorMessage(error);
    } finally {
        await settleChildTurn(services, childId, parent, kid, tally);
    }
};

// Pumps one child turn onto the roster once the box has room for it; shared by spawn and follow-up send. Detached: the
// caller returns with the child queued, and every ending, a refusal included, settles the record and frees its seat.
// `carriesBrief`: the turn opens with the child's brief (child-brief.ts). Answers the room's first verdict
// (child-room.ts), or why the start ended without one, so a spawn says whether its child started.
const runChildTurn = (
    services: Services,
    childId: string,
    parent: string,
    turn: TurnInput & { conversationId: string },
    where: WorkPlace,
    carriesBrief: boolean,
    holdStart?: (reason: string) => void,
): Promise<FirstRoom> =>
    new Promise((tell) => {
        void (async () => {
            const kid = services.conversations.holdings(CHILDREN).get(childId);
            const tally = freshTally(carriesBrief);
            let run: StartedChildTurn | undefined;
            try {
                const outcome = await admitAndStart(services, childId, kid, turn, where, tally, tell, holdStart);
                if (outcome === "held") {
                    // The lane now owns the original seat and task. Nothing has run to settle.
                    return;
                }
                run = outcome;
            } catch (error) {
                tally.failure = errorMessage(error);
            }
            // Heard already where the room spoke first; this is a start that ended before it did.
            tell(run === undefined ? { held: tally.failure ?? NOT_STARTED.cancelled } : { admitted: true });
            await followChildRun(services, childId, parent, kid, run, tally);
            if (tally.ceiling && kid !== undefined) {
                await wakeParentUnstarted(services, childId, kid, tally.failure ?? "");
            }
        })();
    });

// How long a spawn's answer waits for its child's first verdict on room (a reading at most a second old, judged at once):
// past it, the answer says the child is still being admitted rather than that it started.
const FIRST_ROOM_MS = 5_000;
const STILL_ADMITTING = "Not started yet: its turn is still being admitted for memory, and wait shows it as pending if it waits for room.";

// Why a child its room has not admitted waits, in its row's words (child-room.ts), for the spawn's answer to lead with;
// undefined once it was admitted. Such a child did not start, and its parent is told so (2026-11-30).
const roomHeld = async (first: Promise<FirstRoom>): Promise<string | undefined> => {
    const room = await within(first, FIRST_ROOM_MS, { held: STILL_ADMITTING }, { unref: true });
    return "held" in room ? room.held : undefined;
};

// The roster handle a child's records are filed through: under its parent.
export const rosterHandle = (services: Services, parent: string): SubagentTurn => ({
    conversationId: parent,
    conversations: services.conversations,
    subagentsDir: undefined,
});

// A child's roster row as it opens: named by its task, wearing its provider's label, its model and its tier. Every turn
// of the child reopens it the same way, so a follow-up never retitles it with its own words.
const childBirth = (id: string, spec: ChildSpawnSpec, depth: number): SpawnedChildBirth => {
    const { provider, model } = childRouting(spec);
    return { id, description: taskLine(spec), agentType: labelOf(provider), provider, spawnDepth: depth, model, ...opt("effort", spec.effort) };
};

/**
 * A turn that starts on a spawned child without its parent (a re-run the sandbox fired itself once an allowance reopened
 * or a turn stopped short, a watch it left, another conversation's message) is still the
 * parent's to supervise: the child's row reopens and counts as live, its ending reaches the parent like any other, and a
 * parent with a live turn hears that it is working, so it neither sends the task again nor hands it to another agent. A
 * person's own turn in the child's chat stays theirs, and a turn the parent started is already followed.
 */
export const adoptChildTurn = (services: Services, started: DomainEventMap["run.started"]): void => {
    // Words somebody wrote lift a cancel's halt from any conversation (conversations/actor/conversation-halt.ts), before adoptRun reads it.
    liftHaltOnStart(services.conversations, started);
    const childId = started.conversationId;
    const kid = services.conversations.holdings(CHILDREN).get(childId);
    const run = liveRunOf(services.conversations, childId);
    if (started.speaker?.kind === "person" && run !== undefined && parentOfActor(services.agents.entry(childId)?.identity.startedBy) !== undefined) {
        services.conversations.holdings(PERSON_RUNS).hold(childId, childId, run.id);
    }
    if (kid === undefined || run === undefined || started.speaker?.kind === "person") {
        return;
    }
    // Still running by its record: a run its parent started, which is followed already, or one that started while the
    // turn it follows was still being written down. Noted, and taken once that turn settles if it is this run.
    if (kid.running) {
        kid.lateStart = { run: run.id, started };
        return;
    }
    adoptRun(services, childId, kid, run, started);
};

const adoptRun = (services: Services, childId: string, kid: ChildRecord, run: LiveRun, started: DomainEventMap["run.started"]): void => {
    // A cancel stopped it (conversations/actor/conversation-halt.ts) and nothing anybody wrote has started it since: a door the cancel did not
    // close let the sandbox start it, so the turn is stopped again at once, and it is nobody's news.
    if (haltOf(services.conversations, childId) !== undefined) {
        services.logger.info({ conversationId: childId, run: run.id, startedBy: started.speaker?.kind, resume: started.resume }, "subagents: a turn the sandbox started on a cancelled child was stopped");
        void services.turns.stop({ conversationId: childId, run: run.id });
        return;
    }
    followAdopted(services, childId, kid, run, opensWithBrief(kid, started));
    void sayToParent(
        services,
        kid.parent,
        workingWords({ child: childId, title: taskLine(kid.spec) }, startedWhy(started)),
    );
};

/* A RE-RUN THAT BEATS ITS OWN TURN'S RECORD IS STILL THE PARENT'S. A run lets go of its conversation the moment it
   finishes and is on the record only after its transcript is written (turn-runs.ts), and a refused credential's re-run
   fires in that gap. Adoption then read the child as running and let the re-run go, the settle that followed marked the
   child paused and told the parent so, and the re-run worked on for hours with nobody following it: three children of
   one parent at once, the daemon's own invariant saying so every sweep (2026-11-19). Taken here, once the settle closed
   the turn it follows, if that run is still the live one. */
const adoptLateStart = (services: Services, childId: string, kid: ChildRecord | undefined): void => {
    const late = kid?.lateStart;
    if (kid === undefined || late === undefined) {
        return;
    }
    kid.lateStart = undefined;
    const run = liveRunOf(services.conversations, childId);
    if (kid.running || run === undefined || run.id !== late.run) {
        return;
    }
    adoptRun(services, childId, kid, run, late.started);
};

// Takes a turn its parent did not start under the parent's supervision: live again, a seat taken, its row reopened (or,
// restored at boot as waiting to see whether its turn resumes, marked working), and its frames followed to their end.
// `carried`: the turn opens with the child's brief, as a re-run of a turn that did opens with it again.
export const followAdopted = (services: Services, childId: string, kid: ChildRecord, run: LiveRun, carried = kid.briefRead !== true): void => {
    endPause(kid);
    FAN_OUT.adopt(childId, childRouting(kid.spec));
    kid.lateStart = undefined;
    kid.running = true;
    kid.startedAt = Date.now();
    kid.submitted = undefined;
    if (kid.resumeSeat) {
        kid.resumeSeat = false;
    } else {
        const seats = services.conversations.holdings(SEATS);
        const ledger = seats.get(kid.parent) ?? { live: 0, total: 0 };
        seats.hold(kid.parent, kid.parent, { live: ledger.live + 1, total: ledger.total });
    }
    openSpawnedChild(rosterHandle(services, kid.parent), { ...childBirth(childId, kid.spec, kid.depth), again: true });
    // A row restored at boot still says it waits to see whether its turn resumes: this is that turn.
    if (services.conversations.holdings(ROSTER).get(childId)?.status === "pending") {
        noteSpawnedChild(services.conversations, childId, { status: "running", summary: "" });
    }
    keepChild(services, childId);
    void followChildRun(services, childId, kid.parent, kid, run, freshTally(carried));
};

// A child on a runtime with rulebook "none" has no gating of its own, so the parent's turn taints, the same as reading
// a fetched page. No loop today lacks a seam (each has hooks or an approval channel); the floor stays for one that does.
export const composeRuntimeFloor = (parent: string, provider: AgentProvider, capabilities: Pick<AgentCapabilities, "rulebook">): void => {
    if (capabilities.rulebook === "none") {
        markConversationTaint(parent, `${RUNTIME_SOURCE}${provider}`);
    }
};

// Reads and reserves the live/lifetime budget in one synchronous step so two concurrent spawns cannot both pass the
// same check. `release` refunds only a reservation whose turn never started. `limitPolicy` is the sandbox's standing
// answer to a spent allowance, from the same read, which the admitted turn opens by (childOpening): no second read
// comes between the seat and the turn that takes it.
const admitChildTurn = async (
    services: Services,
    parent: string,
): Promise<
    | { readonly ok: true; readonly release: () => void; readonly limitPolicy: LimitPolicy }
    // `atOnce`: refused only for the "at once" ceiling, which a running child's ending frees, so a start may wait for it.
    | { readonly ok: false; readonly message: string; readonly atOnce?: { readonly live: number; readonly ceiling: number } }
> => {
    const settings = await services.sandboxSettings.get();
    const seats = services.conversations.holdings(SEATS);
    const ledger = seats.get(parent) ?? { live: 0, total: 0 };
    const limits = delegationLimits(services.conversations);
    if (ledger.live >= limits.atOnce) {
        return {
            ok: false,
            message: `${ledger.live} children are already running: wait for one before starting another.`,
            atOnce: { live: ledger.live, ceiling: limits.atOnce },
        };
    }
    if (ledger.total >= limits.perTurn) {
        return { ok: false, message: `This conversation has started ${ledger.total} child turns, its lifetime budget.` };
    }
    seats.hold(parent, parent, { live: ledger.live + 1, total: ledger.total + 1 });
    return reservedSeat(services, parent, turnBreaksOf(settings).limit);
};

// A reservation already counted in SEATS, also used for a lane hold restored at boot.
const reservedSeat = (services: Services, parent: string, limitPolicy: LimitPolicy): Seat => {
    let refunded = false;
    return {
        ok: true,
        limitPolicy,
        release: (): void => {
            if (refunded) {
                return;
            }
            refunded = true;
            refundReservedSeat(services.conversations, parent);
        },
    };
};

// What the gate's card says about a child: its run, task and machine off the call's spec or the child's own record,
// never the parent's prose about them.
const childAsk = (move: ChildMove, spec: ChildSpawnSpec): ChildAgentAsk => {
    const ask: ChildAgentAsk = { move, ...childRunOf(spec), task: taskLine(spec) };
    if (spec.on !== undefined) {
        ask.on = spec.on;
    }
    return ask;
};

// The parent's words as the card carries them: the quote, and the section names of the whole, where it has sections.
const wordsAsk = (words: string): Pick<ChildAgentAsk, "message" | "headings"> => ({ message: quoted(words), ...opt("headings", headingsOf(words)) });

// A start, with the prompt it would open on: what the owner is really allowing. A start the parent did not describe is
// already titled by that prompt's head, so it quotes nothing a second time.
const startAsk = (spec: ChildSpawnSpec): ChildAgentAsk =>
    spec.description === undefined ? childAsk("spawn", spec) : { ...childAsk("spawn", spec), ...wordsAsk(spec.prompt) };

// The same for a child that already exists, with the words the parent would say to it.
const askAbout = (kid: ChildRecord, move: ChildMove, childId: string, message: string): ChildAgentAsk => ({
    ...childAsk(move, kid.spec),
    child: childId,
    ...wordsAsk(message),
});

// A parent on a runner cannot take the child's work, which the spawn tool's own words promise (land-target.ts runnerOfParent).
const runnerParentNote = (services: Pick<Services, "agents">, parentId: string): string | undefined => {
    const runner = runnerOfParent(services.agents.entry(parentId));
    return runner === undefined ? undefined : runnerParentWords(runner);
};

// A started child's answer: where it runs first, then whatever else its start has to say.
// `held`: the child has not started, and its note leads with why it waits.
const startedWith = (id: string, parts: readonly (string | undefined)[], held = false): ChildSpawnResult => {
    const note = parts.filter((part) => part !== undefined).join(" ");
    if (note === "") {
        return { ok: true, id };
    }
    return held ? { ok: true, id, note, held: true } : { ok: true, id, note };
};

// A start the gate let through, or held until the owner answers: what was asked, how deep it goes, and the id it runs as.
interface ChildStart {
    readonly asked: ChildSpawnSpec;
    readonly depth: number;
    readonly id: string;
    // The siblings it starts after (child-after.ts), and the parent's words that started it before they were done.
    readonly after?: readonly string[];
    readonly message?: string;
    // What the parent's turn had taken in as it asked (child-gates.ts parentTaint): the child's first turn starts tainted
    // by it. Kept in memory only, like the rest of a start, so a start a restart brings back starts clean.
    readonly outside?: string;
}

// Rebuilding a wait keeps its original ordering token instead of moving it behind newer starts.
const fileHeldStart = (services: Services, parent: ChildParent, start: ChildStart, held: "seat" | "lane" | "start" | "after", spec: ChildSpawnSpec): void => {
    const records = services.conversations.holdings(CHILDREN);
    const before = records.get(start.id);
    const kid = Object.assign(childRecordOf(parent, spec, start.depth, held), opt("after", start.after));
    kid.startHold = before?.startHold === undefined ? undefined : { ...before.startHold, kind: held };
    records.hold(parent.conversationId, start.id, kid, start.id);
};

// A seat reserved for a child's turn (admitChildTurn): what a start held by the governor keeps while it waits, so a held
// child costs its parent's budgets exactly as a running one does, and refunds it if it never starts.
type Seat = Extract<Awaited<ReturnType<typeof admitChildTurn>>, { readonly ok: true }>;

type GovernedStart = ChildStart & { readonly spec: ChildSpawnSpec; readonly repointed?: ChildRun };

// A start the governor let go, placed by the fan-out budget (fan-out-budget.ts), or held on its lane with its seat by
// either. A held one is filed as a waiting child, and its result says why and that it starts by itself.
const governedStart = async (services: Services, parent: ChildParent, start: GovernedStart, seat: Seat): Promise<ChildSpawnResult | Placed> => {
    const lane: Lane = { provider: start.spec.provider, model: start.spec.model };
    // The parent's live turn was answered on its own lane to ask for this spawn: siblings there wait for no canary.
    const own = parent.lane === undefined ? undefined : parentLaneOf(services.agents, parent.conversationId, parent.lane);
    if (own?.model !== undefined && liveRunOf(services.conversations, parent.conversationId) !== undefined && sameLane(lane, { provider: own.provider, model: own.model })) {
        FAN_OUT.served(lane);
    }
    const gate = await startGate(services, start.id, start.spec, lane);
    if ("refused" in gate) {
        seat.release();
        return { ok: false, message: gate.refused };
    }
    if (!("held" in gate)) {
        return gate;
    }
    holdOnLane(services, parent, { ...start, seat }, lane, gate.held);
    return heldResult(start.id, gate.held, lane);
};

// Filed as a waiting child, so `wait` parks on it and `send` says why it has not started; the governor starts it.
const holdOnLane = (services: Services, parent: ChildParent, start: GovernedStart & { readonly seat: Seat }, lane: Lane, reason: string): void => {
    fileHeldStart(services, parent, start, "lane", start.spec);
    openSpawnedChild(rosterHandle(services, parent.conversationId), childBirth(start.id, start.spec, start.depth), true);
    noteSpawnedChild(services.conversations, start.id, { status: "pending", summary: `Held: ${reason}.` });
    keepChild(services, start.id);
    const giveUp = async (why: string): Promise<void> => {
        start.seat.release();
        await abandonChildStart(services, parent.conversationId, start.id, why);
    };
    // Cancelled once off its lane (cancelRecord): ends killed, and its parent, answered already, hears nothing more.
    const cancelled = (): boolean => services.conversations.holdings(CHILDREN).get(start.id)?.cancelled !== false;
    FAN_OUT.hold({
        childId: start.id,
        lane,
        // Asked of the records again first: the sibling it waited on may have filed the refusal that makes it pointless.
        start: async () => {
            try {
                const gate = await releasedGate(services, start.id, start.spec);
                if (cancelled()) {
                    moveUndone(start.id);
                    start.seat.release();
                    endUnstarted(services, start.id);
                    return false;
                }
                if ("wait" in gate) {
                    return gate;
                }
                const started = "refused" in gate ? { ok: false as const, message: gate.refused } : await startChild(services, parent, { ...start, spec: gate.spec });
                if (!started.ok && cancelled()) {
                    start.seat.release();
                    endUnstarted(services, start.id);
                } else if (!started.ok) {
                    await giveUp(`Not started, and nothing spent on it: ${started.message}`);
                }
                return started.ok;
            } catch (error) {
                await giveUp(errorMessage(error));
                return false;
            }
        },
        abandon: giveUp,
        cancel: () => start.seat.release(),
    });
};

// Whether this parent has a seat free among its children right now, as admitChildTurn reads it.
const seatFree = (services: Services, parent: string): boolean =>
    (services.conversations.holdings(SEATS).get(parent)?.live ?? 0) < delegationLimits(services.conversations).atOnce;

/**
 * A start past its parent's "at once" ceiling, filed as a waiting child so `wait` parks on it and `send` says why it has
 * not started; the seat line starts it, oldest first, when one of its parent's children ends (child-admission.ts). Before
 * this it was refused, and a fan-out wider than the ceiling lost whatever its parent did not think to spawn again.
 */
const waitForSeat = (
    services: Services,
    parent: ChildParent,
    start: GovernedStart,
    full: { readonly live: number; readonly ceiling: number },
): ChildSpawnResult => {
    fileHeldStart(services, parent, start, "seat", start.spec);
    openSpawnedChild(rosterHandle(services, parent.conversationId), childBirth(start.id, start.spec, start.depth), true);
    const reason = `${full.live} of your children are running, the most that may run at once (${full.ceiling}), so it starts by itself when one of them ends`;
    noteSpawnedChild(services.conversations, start.id, { status: "pending", summary: `Waiting for a seat: ${reason}.` });
    keepChild(services, start.id);
    SEAT_LINE.wait(parent.conversationId, {
        childId: start.id,
        start: async () => {
            // Cancelled, or its record gone with a parent disposed while it waited, which starting it would bring back.
            if (services.conversations.holdings(CHILDREN).get(start.id)?.cancelled !== false) {
                endUnstarted(services, start.id);
                return true;
            }
            if (!seatFree(services, parent.conversationId)) {
                return false;
            }
            try {
                const started = await startChild(services, parent, { ...start, fromLine: true });
                if (!started.ok) {
                    await abandonChildStart(services, parent.conversationId, start.id, `Not started, and nothing spent on it: ${started.message}`);
                }
            } catch (error) {
                await abandonChildStart(services, parent.conversationId, start.id, errorMessage(error));
            }
            return true;
        },
    });
    return { ok: true, id: start.id, held: true, note: `Waiting for a seat: ${reason}.` };
};

// Starts a child the gate let through: on the owner's pick when they re-pointed it (`repointed`), else as asked. `seat`
// is the one a start the governor held kept while it waited; it is already counted on its lane.
const startChild = async (
    services: Services,
    parent: ChildParent,
    // `fromLine`: a start the seat line released, which goes back to the line rather than joining it again.
    start: GovernedStart & { readonly seat?: Seat; readonly fromLine?: true },
): Promise<ChildSpawnResult> => {
    const { asked, depth, id, repointed } = start;
    if (start.spec.provider !== asked.provider) {
        const refused = refusedByRules(services, parent.conversationId, start.spec.provider);
        if (refused !== undefined) {
            return { ok: false, message: refused };
        }
    }
    const admitted = start.seat ?? (await admitChildTurn(services, parent.conversationId));
    if (!admitted.ok) {
        return admitted.atOnce !== undefined && start.fromLine === undefined ? waitForSeat(services, parent, start, admitted.atOnce) : admitted;
    }
    const governed = start.seat === undefined ? await governedStart(services, parent, start, admitted) : { spec: start.spec, note: undefined };
    if ("ok" in governed) {
        return governed;
    }
    const { provider, harness } = childRouting(governed.spec);

    // Seat is claimed here; every exit must hand it to a running turn or refund it, or the cap drops permanently.
    let handedOff = false;
    try {
        composeRuntimeFloor(parent.conversationId, provider, capabilitiesOf(provider, harness));
        const placed = await placeStartingChild(services, governed.spec, { id, parent: parent.conversationId });
        if (placed.kind === "refused") {
            return { ok: false, message: placed.message };
        }
        // A held start its parent cancelled while this was placing it: the fresh record below would wipe the cancel.
        if (start.seat !== undefined && services.conversations.holdings(CHILDREN).get(id)?.cancelled !== false) {
            return { ok: false, message: NOT_STARTED.cancelled };
        }
        const record = Object.assign(childRecordOf(parent, governed.spec, depth), opt("after", start.after), opt("briefOutside", start.outside));
        const turn: TurnInput & { conversationId: string } = {
            // A start its parent's message brought on before its siblings were done opens on its task, then those words.
            prompt: start.message === undefined ? briefOf(governed.spec) : withBrief({ spec: governed.spec }, start.message),
            conversationId: id,
            // By the settings as it starts, which for a start the owner allowed later is when they allowed it.
            ...childOpening(governed.spec, admitted.limitPolicy),
            // Its starter is the parent, which is also how it inherits the parent's owner (agents-registry.ts).
            ...spokenBy({ kind: "agent", conversationId: parent.conversationId }),
            // Its brief is its parent's words: whatever the parent's turn had taken in, its turn has taken in too.
            ...opt("outsideWake", start.outside),
            ...opt("placement", placementOf(placed)),
            ...record.profile,
        };
        services.conversations.holdings(CHILDREN).hold(parent.conversationId, id, record, id);
        // Files under the parent's conversation, what `wait` matches; a held start's waiting row gives way to this one.
        openSpawnedChild(rosterHandle(services, parent.conversationId), childBirth(id, governed.spec, depth), true);
        record.turns = (services.conversations.holdings(CHILDREN).get(id)?.turns ?? 0) + 1;
        const first = runChildTurn(services, id, parent.conversationId, turn, dispatchOf(placed), true, (reason) =>
            holdOnLane(services, parent, { ...start, seat: admitted }, { provider, model: start.spec.model }, reason));
        handedOff = true;
        keepChild(services, id);
        const costNote = placed.kind === "here" ? await spawnCheckoutCostNote(services, parent.conversationId, id, governed.spec) : undefined;
        // A child here shares this sandbox's quiet lane with every other conversation's timed runs (quiet-lane-words.ts).
        const laneNote = placed.kind === "here" ? await quietLaneSpawnNote(services.conversations, parent.conversationId) : undefined;
        const held = await roomHeld(first);
        return startedWith(id, [
            held,
            placed.note,
            runnerParentNote(services, parent.conversationId),
            repointed === undefined ? undefined : repointedNote(childRunOf(asked), repointed),
            governed.note,
            siblingNewsWords(FAN_OUT.news(provider)),
            costNote,
            laneNote,
        ], held !== undefined);
    } finally {
        if (!handedOff) {
            admitted.release();
            FAN_OUT.ended(id, { answered: false, failure: undefined });
        }
    }
};

// A start that names siblings waits for them first (child-after.ts), filed as a waiting child; any other starts now.
// `answering`: the spawn's own answer says what already keeps it waiting, rather than a word to the parent after it.
const startOrAfter = (services: Services, parent: ChildParent, start: GovernedStart, answering = false): Promise<ChildSpawnResult> =>
    start.after === undefined || afterDue(services, start.after) ? startChild(services, parent, start) : Promise.resolve(waitAfter(services, parent, start, start.after, answering));

const waitAfter = (services: Services, parent: ChildParent, start: GovernedStart, after: readonly string[], answering: boolean): ChildSpawnResult => {
    fileHeldStart(services, parent, start, "after", start.spec);
    openSpawnedChild(rosterHandle(services, parent.conversationId), childBirth(start.id, start.spec, start.depth), true);
    noteSpawnedChild(services.conversations, start.id, { status: "pending", summary: afterSummary(after) });
    keepChild(services, start.id);
    const { after: _waited, ...early } = start;
    const stuck = waitForSiblings(
        services,
        {
            childId: start.id,
            parent: parent.conversationId,
            after,
            start: async (message, outside) => {
                // Cancelled, or its record gone with a parent disposed while it waited, which starting it would bring back.
                if (services.conversations.holdings(CHILDREN).get(start.id)?.cancelled !== false) {
                    return { ok: false, message: NOT_STARTED.cancelled };
                }
                // Started by its parent's message before its siblings were done, it does not say their work is in.
                const go =
                    message === undefined
                        ? startChild(services, parent, start)
                        : startChild(services, parent, { ...early, message, ...opt("outside", early.outside ?? outside) });
                const started = await go.catch((error: Error) => ({ ok: false as const, message: errorMessage(error) }));
                if (!started.ok) {
                    await abandonChildStart(services, parent.conversationId, start.id, `Not started, and nothing spent on it: ${started.message}`);
                }
                return started;
            },
        },
        !answering,
    );
    return { ok: true, id: start.id, held: true, note: stuck === undefined ? afterSummary(after) : `${afterSummary(after)} Already: ${stuck}.` };
};

// A start waiting on the owner, filed as a child already, so `wait` parks on it and `send` refuses it with the reason.
const holdChildStart = (services: Services, parent: ChildParent, start: ChildStart, reason: string): void => {
    fileHeldStart(services, parent, start, "start", start.asked);
    openSpawnedChild(rosterHandle(services, parent.conversationId), childBirth(start.id, start.asked, start.depth));
    noteSpawnedChild(services.conversations, start.id, { status: "pending", summary: START_SUMMARY });
    keepChild(services, start.id);
    const kid = services.conversations.holdings(CHILDREN).get(start.id);
    if (kid?.startHold !== undefined) {
        kid.startHold = { ...kid.startHold, reason };
        keepChild(services, start.id);
    }
};

// A held start that will not run: its waiting row ends failed with why, and a parent in its turn is told, unless its wait
// already took the ending.
const abandonChildStart = async (services: Services, parent: string, id: string, message: string): Promise<void> => {
    settleChild(services.conversations, id, { status: "failed", report: "", error: message });
    closeUnstarted(services.conversations, id);
    if (subagentEndingReported(services.conversations, id)) {
        return;
    }
    if (await sayToParent(services, parent, notStartedWords(id, message))) {
        markSubagentEndingReported(services.conversations, id);
    }
};

// What becomes of a held start once the owner answers: it starts on what they allowed, or ends failed. A parent still in
// its turn hears what its wait cannot show it, a re-point.
const startAllowed = async (services: Services, parent: ChildParent, start: ChildStart, admission: Admission): Promise<void> => {
    try {
        const started = admission.ok
            ? await startOrAfter(services, parent, {
                  ...start,
                  spec: admission.run === undefined ? start.asked : withRun(start.asked, admission.run),
                  ...opt("repointed", admission.run),
              })
            : admission;
        if (!started.ok) {
            await abandonChildStart(services, parent.conversationId, start.id, started.message);
            return;
        }
        if (started.note !== undefined) {
            void sayToParent(services, parent.conversationId, allowedWords(start.id, started.note));
        }
    } catch (error) {
        await abandonChildStart(services, parent.conversationId, start.id, errorMessage(error));
    }
};

/** Re-arms an accepted start after boot has adopted the turns that came back and counted their seats. */
export const resumeHeldChild = async (services: Services, id: string, kid: ChildRecord): Promise<void> => {
    const hold = kid.startHold;
    if (hold === undefined || kid.cancelled) {
        return;
    }
    const parent = { conversationId: kid.parent, cwd: kid.cwd };
    // Its siblings go with it whatever held it last, so a start the owner allows later still waits for them.
    const start = { id, depth: kid.depth, asked: kid.spec, spec: kid.spec, ...opt("after", kid.after) };
    if (hold.kind === "start") {
        const run = liveRunOf(services.conversations, kid.parent);
        if (run === undefined) {
            await abandonChildStart(services, kid.parent, id, "The sandbox restarted before the owner allowed this start. Its parent's turn did not resume, so there is no live turn on which to raise its approval card. Send the child a message to carry on.");
            return;
        }
        const approval = hold.requestId !== undefined && services.cards.conversationOf(hold.requestId) === kid.parent
            ? restoredStartAnswer(services, kid.parent, run, startAsk(kid.spec), hold.requestId)
            : askOwner(services, kid.parent, run, startAsk(kid.spec), hold.reason ?? "This start still needs the owner's approval.", id);
        void approval.then((admission) => startAllowed(services, parent, start, admission));
        return;
    }
    if (hold.kind === "after") {
        await startOrAfter(services, parent, { ...start, after: kid.after ?? [] });
        return;
    }
    if (hold.kind === "seat") {
        const live = services.conversations.holdings(SEATS).get(kid.parent)?.live ?? 0;
        waitForSeat(services, parent, start, { live, ceiling: delegationLimits(services.conversations).atOnce });
        SEAT_LINE.freed(kid.parent);
        return;
    }
    const seat = reservedSeat(services, kid.parent, turnBreaksOf(await services.sandboxSettings.get()).limit);
    const governed = await governedStart(services, parent, start, seat);
    if ("ok" in governed && !governed.ok) {
        await abandonChildStart(services, kid.parent, id, governed.message);
    } else if (!("ok" in governed)) {
        await startAllowedWithSeat(services, parent, { ...start, spec: governed.spec }, seat);
    }
};

// A restored lane reservation is handed to its turn once the governor lets it go, or refunded on every failed exit.
const startAllowedWithSeat = async (services: Services, parent: ChildParent, start: GovernedStart, seat: Seat): Promise<void> => {
    try {
        const started = await startChild(services, parent, { ...start, seat });
        if (!started.ok) {
            seat.release();
            await abandonChildStart(services, parent.conversationId, start.id, started.message);
        }
    } catch (error) {
        seat.release();
        await abandonChildStart(services, parent.conversationId, start.id, errorMessage(error));
    }
};

/**
 * Starts a child agent and returns once it is queued; on a box short of memory it waits as `pending` before its turn
 * runs. Budget/depth refusals and a model the records call spent come back immediately; any other provider refusal
 * surfaces later as the child's own failure. A start the owner must allow comes back at once as well, `held`, its row
 * waiting until they answer.
 */
export const spawnChild = async (services: Services, parent: ChildParent, spec: ChildSpawnSpec): Promise<ChildSpawnResult> => {
    const linked = retryLink(services.conversations, parent.conversationId, spec);
    if ("refused" in linked) {
        return { ok: false, message: linked.refused };
    }
    const result = await spawnLinked(services, parent, linked.spec);
    return result.ok && linked.note !== undefined ? { ...result, note: result.note === undefined ? linked.note : `${result.note} ${linked.note}` } : result;
};

// A spawn once its place in a retry chain is settled.
const spawnLinked = async (services: Services, parent: ChildParent, { after: named, ...ask }: ChildSpawnSpec): Promise<ChildSpawnResult> => {
    const outside = parentTaint(parent.conversationId);
    const asked = await withChildEffort(services, wearingParent(services.conversations, parent, ask));
    const after = named === undefined || named.length === 0 ? undefined : [...new Set(named)];
    const unwaitable = afterRefusal(services.conversations, parent.conversationId, after);
    if (unwaitable !== undefined) {
        return { ok: false, message: unwaitable };
    }
    const depth = spawnDepthOf(services.conversations, parent.conversationId) + 1;
    const most = delegationLimits(services.conversations).depth;
    const verdict = await admit("spawn", { services, parent: parent.conversationId, spec: asked, depth: { at: depth, most } });
    if (verdict.kind === "refuse") {
        return { ok: false, message: verdict.message };
    }
    // A machine it cannot run on is said now, before a seat or an owner's card, not as a failure after it started.
    const refused = await childPlacementRefusal(services, asked);
    if (refused !== undefined) {
        return { ok: false, message: refused };
    }
    const start: ChildStart = { asked, depth, id: `${SUBAGENT_PREFIX}${newConversationId()}`, ...opt("after", after), ...opt("outside", outside) };
    if (verdict.kind === "proceed") {
        return startOrAfter(services, parent, { ...start, spec: asked }, true);
    }
    const run = liveRunOf(services.conversations, parent.conversationId);
    if (run === undefined) {
        return { ok: false, message: nowhereToAsk(verdict.reason) };
    }
    holdChildStart(services, parent, start, verdict.reason);
    void askOwner(services, parent.conversationId, run, startAsk(asked), verdict.reason, start.id).then((admission) =>
        startAllowed(services, parent, start, admission),
    );
    return { ok: true, id: start.id, held: true, note: heldStart(verdict.reason) };
};

// What every follow-up of a child spawned with a result schema closes with: each turn's result is read afresh.
const RESULT_REMINDER =
    "(Your parent reads a structured result from every turn of yours: when this one is done, call the `result` tool again with the value as it now stands, matching the schema from your task.)";

// A follow-up turn on a settled child, resuming its last reported session; with no `message`, its brief alone. `outside`:
// what the parent's turn had taken in as it sent the message (child-gates.ts parentTaint).
const followUp = async (
    services: Services,
    parent: ChildParent,
    kid: ChildRecord,
    childId: string,
    message: string | undefined,
    outside?: string,
): Promise<ChildActionResult> => {
    composeRuntimeFloor(parent.conversationId, kid.spec.provider, capabilitiesOf(kid.spec.provider, childRouting(kid.spec).harness));
    const admitted = await admitChildTurn(services, parent.conversationId);
    if (!admitted.ok) {
        return admitted;
    }
    // Seat is claimed; same handoff-or-refund rule as startChild covers a throw before the turn starts.
    let handedOff = false;
    try {
        // A child no model has read the brief of yet opens with it, its parent's words after it (child-brief.ts), and
        // carries what its parent had taken in as it wrote either.
        const asked = message === undefined ? briefOf(kid.spec) : withBrief(kid, message);
        const carried = outside ?? (kid.briefRead === true ? undefined : kid.briefOutside);
        const turn: TurnInput & { conversationId: string } = {
            prompt: kid.spec.result === undefined || message === undefined ? asked : `${asked}\n\n${RESULT_REMINDER}`,
            conversationId: childId,
            // Ignored by a conversation already open. When the first turn never opened it (refused for memory, turned
            // away, or ended before it got that far), this one does, and opens it as the spawn would have.
            ...childOpening(kid.spec, admitted.limitPolicy),
            // Its parent asked, as for the spawn: the settled turn reports back to that parent (child-report.ts).
            ...spokenBy({ kind: "agent", conversationId: parent.conversationId }),
            ...opt("outsideWake", carried),
            ...kid.profile,
            // Session from the last turn's report; absent falls back to the ordinary reopened-conversation seed.
            ...opt("sessionId", kid.sessionId),
        };
        // A message supersedes a re-run the sandbox booked for it: the turn it opens is the one its parent waits on.
        endPause(kid);
        // Reopens the roster record under the same id with fresh state, so `wait` sees it running again. It keeps the
        // spawn's own description; what this turn was asked rides as the row's summary until its report replaces it.
        openSpawnedChild(rosterHandle(services, parent.conversationId), { ...childBirth(childId, kid.spec, kid.depth), again: true });
        noteSpawnedChild(services.conversations, childId, { summary: message === undefined ? "" : `Follow-up: ${taskLine({ prompt: message })}` });
        // A turn somebody else started (a person in its chat, a land conflict) is not the parent's to steer: the
        // follow-up waits for it to end instead, which is worth saying now.
        const occupied = liveRunOf(services.conversations, childId) !== undefined;
        kid.running = true;
        kid.startedAt = Date.now();
        kid.submitted = undefined;
        kid.turns += 1;
        // A follow-up runs where the conversation already runs: the registry's runner, else here.
        const runner = worktreeOf(services.agents.entry(childId))?.runner;
        void runChildTurn(services, childId, parent.conversationId, turn, runner === undefined ? "local" : { runner }, kid.briefRead !== true);
        handedOff = true;
        keepChild(services, childId);
        return {
            ok: true,
            note: occupied
                ? "Sent, to run next: it is busy with a turn it did not get from you (a person, a land conflict or a failing check sent back to it), and your message runs as its own follow-up once that ends. Supervise it with wait."
                : "Sent: the child runs a follow-up turn, once there is memory for it. Supervise it with wait.",
        };
    } finally {
        if (!handedOff) {
            admitted.release();
        }
    }
};

/** A restored child whose brief no model read and whose turn did not come back: started again on its brief alone. */
export const startUnread = (services: Services, childId: string, kid: ChildRecord): Promise<ChildActionResult> =>
    followUp(services, { conversationId: kid.parent, cwd: kid.cwd }, kid, childId, undefined);

/* RE-HOMING A CHILD: its next turn on another provider and model, in the same worktree. 2026-10-17: a parent whose
   children were refused on four providers rescued their work by hand, re-spawning twelve of them with replacement
   prompts and copying seven patches across worktrees, because `send` could only continue a child where it was. */

/* Moves a child and starts its turn there. One whose turn cannot start (the parent's budgets, a throw) is put back whole:
   left half-moved, its next plain send ran on the new provider with its session forgotten, and the re-run booked where
   it was had already been dropped. That is dropped only once the moved turn is under way. */
const moveAndFollow = async (
    services: Services,
    parent: ChildParent,
    moving: { readonly kid: ChildRecord; readonly childId: string; readonly to: ChildSpawnSpec; readonly message: string; readonly outside?: string },
): Promise<ChildActionResult> => {
    const { kid, childId, to, message, outside } = moving;
    // Asked of the fan-out budget like a start: a move it would hold is refused, the child left where it is.
    const refused = await moveGate(services, childId, to);
    if (refused !== undefined) {
        return { ok: false, message: `Not moved, and nothing spent on it: it stays on ${kid.spec.provider}/${kid.spec.model}. ${refused.charAt(0).toUpperCase()}${refused.slice(1)}.` };
    }
    const paused = kid.paused !== undefined;
    const undo = rehomeChild(kid, to);
    let sent: ChildActionResult;
    try {
        sent = await followUp(services, parent, kid, childId, message, outside);
    } catch (error) {
        undo();
        moveUndone(childId);
        throw error;
    }
    const held = paused && sent.ok ? services.conversations.state(childId)?.resume.held : undefined;
    if (!sent.ok) {
        undo();
        moveUndone(childId);
    } else if (held !== undefined && !held.fired) {
        services.conversations.send(childId, { kind: "resume-dropped" });
    }
    return sent;
};

// A message the gate let through: steered into the child's live turn, else a follow-up turn of its own, on `target` where
// the parent moved it. Either way it carries what the parent's turn had taken in as it sent it (`outside`).
// The steer's note for a child parked on a card: the words wait behind it, and what moves it is the answer, not the send.
const steeredWhileParkedNote = (kind: PendingChildCard["kind"]): string =>
    kind === "question"
        ? "Queued, not read yet: it is parked on its question, and the message lands only once that is answered. Answer the question with the answer tool to move it."
        : `Queued, not read yet: it is parked on a ${kind} card only the owner can answer, and the message lands once they do.`;

const deliverToChild = async (
    services: Services,
    parent: ChildParent,
    kid: ChildRecord,
    childId: string,
    sent: { readonly message: string; readonly outside: string | undefined },
    target?: ChildSpawnSpec,
): Promise<ChildActionResult> => {
    const { message, outside } = sent;
    // Its parent's words carry a cancelled child on (conversations/actor/conversation-halt.ts): the sandbox may wake it again.
    liftHalt(services.conversations, childId);
    // Waiting for its siblings, it starts now on its task, these words after it.
    const early = kid.held === "after" && target === undefined ? await startAfterNow(childId, message, outside) : undefined;
    if (early !== undefined) {
        return early.ok ? { ok: true, note: AFTER_SKIPPED } : { ok: false, message: `It could not start: ${early.message ?? "wait shows why."}` };
    }
    // Asked again: an owner answering later may find the child waiting on something new.
    const waiting = target === undefined ? notYet(kid) : unmovable(kid);
    if (waiting !== undefined) {
        return { ok: false, message: waiting };
    }
    const from = kid.spec;
    if (target !== undefined) {
        const moved = await moveAndFollow(services, parent, { kid, childId, to: target, message, ...opt("outside", outside) });
        return moved.ok ? { ok: true, note: `${movedWords(from, kid.spec)} ${moved.note ?? ""}`.trim() } : moved;
    }
    composeRuntimeFloor(parent.conversationId, kid.spec.provider, capabilitiesOf(kid.spec.provider, childRouting(kid.spec).harness));
    if (kid.running) {
        // Mid-turn, the only door is the runtime's own steering seam; a runtime without one cannot take words yet. Through
        // the port, so a child placed on a runner takes them there (agent/run/turn/runner-steer.ts).
        // A child parked on a card is inside that tool call: no "between tool calls" comes until the card settles, so a
        // parent told only "steered" waits on a child that cannot read it (island-eheb, 2026-12-07).
        const parkedOn = kid.pending?.kind;
        return (await services.turns.steer(childId, { text: message, voice: "agent", ...opt("outside", outside) })) === true
            ? { ok: true, note: parkedOn === undefined ? "Steered: the message lands between its tool calls." : steeredWhileParkedNote(parkedOn) }
            : { ok: false, message: "It is mid-turn on a runtime that takes no mid-turn input: wait for it to finish, then send again." };
    }
    return followUp(services, parent, kid, childId, message, outside);
};

// A held message once the owner answers: sent, or not, and the parent told when it did not go.
const sendAllowed = async (
    services: Services,
    parent: ChildParent,
    sent: { readonly kid: ChildRecord; readonly childId: string; readonly message: string; readonly outside: string | undefined; readonly target: ChildSpawnSpec | undefined },
    admission: Admission,
): Promise<void> => {
    const { kid, childId, message, outside, target } = sent;
    kid.held = undefined;
    let outcome: ChildActionResult;
    try {
        outcome = admission.ok ? await deliverToChild(services, parent, kid, childId, { message, outside }, target) : admission;
    } catch (error) {
        outcome = { ok: false, message: errorMessage(error) };
    }
    if (!outcome.ok) {
        void sayToParent(services, parent.conversationId, messageLostWords(childId, outcome.message));
    }
};

/**
 * Steers a working child, or sends a settled one a follow-up turn resuming its last reported session. Only the parent
 * that started it may reach it. A message the owner must allow comes back at once, and goes when they do.
 */
export const sendToChild = async (
    services: Services,
    parent: ChildParent,
    childId: string,
    message: string,
    rehome?: ChildRehome,
): Promise<ChildActionResult> => {
    const outside = parentTaint(parent.conversationId);
    const kid = services.conversations.holdings(CHILDREN).get(childId);
    if (kid === undefined || kid.parent !== parent.conversationId) {
        return noSuchChild(services, parent, childId);
    }
    // A move is judged on where it goes: the records first, so a spent target is refused before any card is raised.
    const target = rehome === undefined ? undefined : await withChildEffort(services, rehomedSpec(kid.spec, rehome));
    const verdict = await admit(target === undefined ? "send" : "rehome", { services, parent: parent.conversationId, spec: target ?? kid.spec, kid }, childId);
    if (verdict.kind === "refuse") {
        return { ok: false, message: verdict.message };
    }
    if (verdict.kind === "proceed") {
        return deliverToChild(services, parent, kid, childId, { message, outside }, target);
    }
    // No card for words that could not go even if the owner allowed them now.
    const waiting = notYet(kid);
    if (waiting !== undefined) {
        return { ok: false, message: waiting };
    }
    const run = liveRunOf(services.conversations, parent.conversationId);
    if (run === undefined) {
        return { ok: false, message: nowhereToAsk(verdict.reason) };
    }
    kid.held = "message";
    void askOwner(services, parent.conversationId, run, askAbout({ ...kid, spec: target ?? kid.spec }, "send", childId, message), verdict.reason).then(
        (admission) => sendAllowed(services, parent, { kid, childId, message, outside, target }, admission),
    );
    return { ok: true, note: heldMessage(verdict.reason) };
};

// The parent's picks onto the child's question, asked again: it may have settled while the owner was being asked. They
// are the parent's words in the child's turn, so what the parent's turn had taken in (`outside`) taints it first. A child
// placed on a runner parked on a card minted THERE, which this sandbox's registry never held, so it is forwarded as a
// person's reply is (runner-requests.ts); before that, every such answer read "already settled" and the child stayed parked.
const settleAnswer = async (
    services: Services,
    kid: ChildRecord,
    answered: { readonly childId: string; readonly answers: Record<string, string[]>; readonly outside: string | undefined },
): Promise<ChildActionResult> => {
    const { childId, answers, outside } = answered;
    const pending = kid.pending;
    const unanswerable = unanswerableWhy(pending);
    if (unanswerable !== undefined || pending === undefined) {
        return { ok: false, message: unanswerable ?? "It is not waiting on anything right now." };
    }
    if (outside !== undefined) {
        markConversationTaint(childId, outside);
    }
    // Any answer the parent gives is valid; only whether the question still existed comes back.
    const reply = { kind: "question", requestId: pending.requestId, answers } as const;
    if (services.cards.resolve(reply) !== "settled" && !(await replyOnRunner(services, reply))) {
        return { ok: false, message: "That question already settled." };
    }
    return { ok: true, note: "Answered: the child carries on with your picks." };
};

/** Settles a child's question with the parent's picks, and only a question; one the owner must allow goes when they do. */
export const answerChild = async (
    services: Services,
    parent: ChildParent,
    childId: string,
    answers: Record<string, string[]>,
): Promise<ChildActionResult> => {
    const outside = parentTaint(parent.conversationId);
    const kid = services.conversations.holdings(CHILDREN).get(childId);
    if (kid === undefined || kid.parent !== parent.conversationId) {
        return noSuchChild(services, parent, childId);
    }
    const verdict = await admit("answer", { services, parent: parent.conversationId, spec: kid.spec, kid, pending: kid.pending }, childId);
    if (verdict.kind === "refuse") {
        return { ok: false, message: verdict.message };
    }
    if (verdict.kind === "proceed") {
        return settleAnswer(services, kid, { childId, answers, outside });
    }
    const run = liveRunOf(services.conversations, parent.conversationId);
    if (run === undefined) {
        return { ok: false, message: nowhereToAsk(verdict.reason) };
    }
    // The picks as the card quotes them: each question with what the parent chose for it.
    const picks = Object.entries(answers)
        .map(([question, chosen]) => `${question} → ${chosen.join(", ")}`)
        .join("\n");
    void askOwner(services, parent.conversationId, run, askAbout(kid, "answer", childId, picks), verdict.reason).then(async (admission) => {
        const answered = admission.ok ? await settleAnswer(services, kid, { childId, answers, outside }) : admission;
        if (!answered.ok) {
            void sayToParent(services, parent.conversationId, answerLostWords(childId, answered.message));
        }
    });
    return { ok: true, note: heldAnswer(verdict.reason) };
};

/** Whether a child is moving itself onto a fallback: the run that just ended is not its parent's news yet. */
export const childMovingOn = (actors: Actors, childId: string): boolean => actors.holdings(CHILDREN).get(childId)?.movingOn !== undefined;

/** A child's last settled turn's whole closing message, for the wait that hands its ending over. */
export const childReportOf = (actors: Actors, childId: string): string | undefined => {
    const report = actors.holdings(CHILDREN).get(childId)?.report;
    return report === undefined || report === "" ? undefined : report;
};

// Everything a parent may do about its children, as one object shared by every door (tool mounts, CLI arm).
export interface ChildSupervisor {
    // `provider` and `model` left out are the parent's own (child-spec.ts onOwnLane).
    readonly spawn: (spec: ChildSpawnAsk) => Promise<ChildSpawnResult>;
    // Read at call time, never snapshotted: an allowance can empty while a turn runs.
    readonly providers: () => Promise<readonly SpawnableProvider[]>;
    // `rehome` moves a settled or paused child onto another provider and model for this turn, in its own worktree.
    readonly send: (childId: string, message: string, rehome?: ChildRehome) => Promise<ChildActionResult>;
    readonly answer: (childId: string, answers: Record<string, string[]>) => Promise<ChildActionResult>;
    readonly pendingQuestion: (childId: string) => PendingChildCard | undefined;
    // Its last turn's whole closing message, where the roster row cut it.
    readonly report: (childId: string) => string | undefined;
    // What its last settled turn handed back against the schema it was spawned with; undefined without one.
    readonly result: (childId: string) => ChildRecord["result"];
    // Where its work went: into the parent's own checkout, or held off it by a clash (child-lands.ts).
    readonly landing: (childId: string) => string | undefined;
    // The runner its turn runs on, undefined for this sandbox.
    readonly machine?: (childId: string) => string | undefined;
    // Brings a child's work held off the parent's checkout by a clash into it with conflict markers to resolve.
    readonly merge: (childId: string) => Promise<ChildActionResult>;
    // Records a held child's work as one the parent brought in some other way (child-held.ts), and which it still holds.
    readonly settle: (childId: string) => Promise<ChildActionResult>;
    readonly held: () => readonly HeldChild[];
    // Stops a child's running turn, its pending start, or the re-run the sandbox booked for it.
    readonly cancel: (childId: string) => Promise<ChildActionResult>;
    // Parks until one of the parent's children or background commands moves, or the named one does.
    readonly wait: (options: SubagentWaitOptions) => Promise<WorkWaitOutcome>;
    // Hands a task to another of the owner's sandboxes over a link card (links/linked-children.ts): a `linked` child,
    // reached by the calls above like any other, whose work runs and lands over there.
    readonly delegate: (ask: DelegateAsk) => Promise<ChildSpawnResult>;
    // The linked sandboxes this turn may hand work to, and whether each answers right now.
    readonly links: () => Promise<readonly LinkListing[]>;
}

export const childSupervisor = (services: Services, parent: ChildParent): ChildSupervisor => {
    const linked = services.linkedChildren;
    const ownChild = (childId: string): boolean => services.conversations.holdings(CHILDREN).get(childId)?.parent === parent.conversationId;
    return {
        spawn: (ask) => {
            const spec = onOwnLane(ask, parentLaneOf(services.agents, parent.conversationId, parent.lane));
            return "refused" in spec ? Promise.resolve({ ok: false, message: spec.refused }) : spawnChild(services, parent, canonicalSpawn(spec));
        },
        providers: () => spawnableProviders(services),
        send: (childId, message, rehome) => {
            if (!linked.owns(childId)) {
                return sendToChild(services, parent, childId, message, rehome === undefined ? undefined : canonicalRehome(rehome));
            }
            return rehome === undefined ? linked.send(parent, childId, message) : Promise.resolve(LINKED_REHOME);
        },
        answer: (childId, answers) =>
            linked.owns(childId) ? linked.answer(parent, childId, answers) : answerChild(services, parent, childId, answers),
        pendingQuestion: (childId) => {
            if (linked.owns(childId)) {
                return linked.pendingQuestion(childId);
            }
            return ownChild(childId) ? pendingQuestionOf(services.conversations, childId) : undefined;
        },
        report: (childId) => {
            if (linked.owns(childId)) {
                return linked.report(childId);
            }
            return ownChild(childId) ? childReportOf(services.conversations, childId) : undefined;
        },
        result: (childId) => (linked.owns(childId) || !ownChild(childId) ? undefined : childResultOf(services.conversations, childId)),
        landing: (childId) => {
            if (linked.owns(childId)) {
                return linked.landing(childId);
            }
            return ownChild(childId) ? childLandingWords(services.agents, childId) : undefined;
        },
        machine: (childId) => (ownChild(childId) ? worktreeOf(services.agents.entry(childId))?.runner : undefined),
        // Work brought in may be what a child waiting after this one was held for (child-after.ts).
        merge: (childId) => (linked.owns(childId) ? Promise.resolve(LINKED_MERGE) : mergeChild(services, parent, childId).then(afterMoved(childId))),
        settle: (childId) => (linked.owns(childId) ? Promise.resolve(LINKED_MERGE) : settleHeldChild(services, parent, childId).then(afterMoved(childId))),
        held: () => heldChildrenOf(services, parent.conversationId),
        cancel: async (childId) => {
            if (linked.owns(childId)) {
                return linked.cancel(parent, childId);
            }
            const cancelled = await cancelChild(services, parent, childId);
            if (childId !== ALL_CHILDREN) {
                keepChild(services, childId);
            }
            return cancelled;
        },
        wait: (options) => waitForWork(services.conversations, parent.conversationId, options),
        delegate: (ask) =>
            spawnDepthOf(services.conversations, parent.conversationId) > 0 ? Promise.resolve({ ok: false, message: SPAWNED_HAND_OFF }) : linked.delegate(parent, ask),
        links: () => linked.links(parent.conversationId),
    };
};
