import type { Seal } from "@intentic/sandbox-contract/schemas/seal";
import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import type { AgentJob, AgentScriptRun, AgentSummary, AgentWatch, ReviewTally, SessionOwner, TurnProof, TurnReach } from "@intentic/sandbox-contract/schemas/agents";
import type { AgentNeed } from "@intentic/sandbox-contract/schemas/needs";
import type { AgentOrigin, ForkedFrom, FreshSession, TurnProfile } from "@intentic/sandbox-contract/schemas/agent";
import type { HandoffMode } from "@intentic/sandbox-contract/schemas/providers/handoff";
import type { KeepWarmEnd } from "@intentic/sandbox-contract/schemas/keep-warm";
import type { LimitPolicy } from "@intentic/sandbox-contract/schemas/turn-break";
import { PARK_KINDS, type ParkKind, type ResumeRouting } from "@intentic/sandbox-contract/schemas/providers/plan-limits";
import { isAnsweredAlone, type TodoItem } from "@intentic/sandbox-contract/events/requests";
import { failureCourseOf } from "@intentic/sandbox-contract/policy/failure-codes";
import type { TurnCheckpoint } from "../../store/journals/turn-checkpoints.js";
import type { JournalledTurn } from "../../store/journals/turn-journal.js";
import type { HeldTurn } from "../../agent/run/turn/holds/held-turn.js";
import { opt } from "../../opt.js";
import type { FailedEnding, PersistedAgent, PriorEnding } from "../registry/agents-store.js";
import { keptHold, type StoredLimitHold, storedLimitHold } from "./limit-hold.js";
import type { HeldReading } from "./limit-booking.js";
import { answers, comingBackNow, endingSetAside, failureOf, onReturned, sanitizeFailure, withdrawRefusal } from "./turn-failure.js";
import { BROADCAST, queueStored, queueWrites, unchanged, withQueue, withResume, writtenQueue } from "./decide/decision-parts.js";
import { onClaim, onRewindLeased, onRewindReleased, onRunEnded, refusesArchived, settledPhase } from "./decide/holder-decide.js";
import { onGrantTaken } from "./decide/grant-decide.js";
import { onStoppedSettingOut, onWordsOver, withoutRun } from "./decide/outgoing-decide.js";
import { onSteerCaptured, onSteerReserved } from "./decide/steer-decide.js";
import { onDropped, onHandoffChosen, onHeldFired, onHeldOffline, onHeldRead, onHeldRepointed, onKeepWarmArmed, onKeepWarmEnded, onKeepWarmRefreshed, onSuperseded } from "./decide/held-decide.js";
import {
    type Booking,
    edited,
    hold,
    joined,
    type QueueChange,
    type QueuedItem,
    type QueueHold,
    released,
    removed,
    rerouted,
    rescheduled,
    scheduled,
    taken,
    type TurnQueue,
} from "./conversation-queue.js";
import {
    claimedRun,
    type ConversationState,
    counted,
    type EntryBefore,
    freshRuntime,
    type HeldRecord,
    isDeleting,
    NO_USAGE,
    pricedBy,
    type RunningPhase,
    runningPhase,
    type StopEnding,
    type TurnRuntime,
    type TurnUsage,
} from "./conversation-state.js";
import { oneLine } from "@intentic/base/one-line";

// The conversation's one writer: an event and the state it meets become the next state, the effects to perform, and
// the answer owed to whoever sent it. Pure: the persisted entry arrives as a value, time as `now`, and every write
// beyond the state (the entry, the roster broadcast, the transcript index) leaves as data for the runner.

// What `begin` records for a turn: its profile whole, and what only a conversation's opening turn decides (title,
// origin, start folder, starter, owner, fence, its own answers to the sandbox-wide defaults), each latched on the first
// turn and ignored on every later one.
export interface BeginTurn {
    readonly conversationId: string;
    readonly prompt: string;
    readonly profile: TurnProfile;
    // Placement as the conversation decided it; the profile's own `isolated` is only what the request asked for.
    readonly isolated: boolean;
    // Latched like `isolated`; only a conversation never seen before takes the request's runner.
    readonly runner?: string;
    // On a runner: the turn came from the sandbox it works for (WorktreePlacement.dispatched).
    readonly dispatched?: true;
    readonly title?: string;
    // `model` when the title is a name an agent chose rather than a head cut from a prompt (seams/turn-starter.ts).
    readonly titleSource?: "model";
    // A child's answer to a spent allowance, whether finished work lands by itself and the AI accounts it keeps off,
    // latched at opening.
    readonly postures?: { readonly limit?: LimitPolicy; readonly autoLand?: boolean; readonly avoidAccounts?: string[] };
    readonly origin?: AgentOrigin;
    readonly extension?: PersistedAgent["identity"]["extension"]; // The extension whose backend opened it, as the door verified its token.
    readonly startIn?: string;
    readonly startedBy?: string; // Who asked for this turn, as the daemon verified it.
    readonly typed?: "sent"; // A person wrote its words and sent them here themselves (turn-placement.ts personSent).
    readonly owner?: Pick<SessionOwner, "email" | "name">; // The member the conversation belongs to when this turn opens it.
    readonly areas?: readonly string[]; // The folders that member is kept to.
    readonly checkoutPaths?: readonly string[];
    readonly runAs?: string; // The service this turn acts as, latched into the conversation's `services`.
    readonly forkedFrom?: ForkedFrom;
    // A fresh session's origin and kind (`startedBy` then names that origin as its parent), and whether this opens its
    // owner's home conversation, which only the route that verified whose it is says (agent.routes.ts homeTurn).
    readonly fresh?: FreshSession;
    readonly home?: true;
    readonly seal?: Seal; // The seal a person's opening is born with (seal/seal-birth.ts); an inherited one wins over it.
    readonly pickSeen?: number; // The pick it was routed past, by when that was made: the one its begin spends (standing-pick.ts).
}

// Why a turn does not claim the conversation: a turn or a rewind holds it, or it is archived and no person sent this one.
export type BeginRefusal = "busy" | "archived";

export type BeginOutcome = "begun" | BeginRefusal;

export type ClaimOutcome = "claimed" | BeginRefusal;

// How the settling turn ended, read before the settle resets what says so. A turn that ran to its own end speaks for
// the whole checklist; one cut short learned nothing about what it did not see; `none` is a settle with no turn.
export type TurnCompletion = "clean" | "cut" | "none";

// What the settle folds into the entry, as the turn left it.
export interface SettleFlush {
    // Whether a turn was live, so a manual land's settle does not count one.
    readonly ranTurn: boolean;
    // A settle with no turn that leaves the entry's ending as its last turn left it (ConversationEvent settle).
    readonly keepsEnding?: true;
    // When the provider last answered the settling turn (TurnRuntime.answeredAt); absent for a settle with no turn, or
    // a turn the provider never answered, which leaves the entry's own standing.
    readonly answeredAt: number | undefined;
    readonly stopped: StopEnding | undefined;
    // How the entry stood before a turn called back unsent, which it goes back to; absent for any other settle.
    readonly before?: EntryBefore | undefined;
    // A person's words joined the settling turn while it ran.
    readonly steered?: true;
    readonly ending: TurnCompletion;
    readonly failure: FailedEnding | undefined;
    readonly usage: TurnUsage;
    readonly sessionId: string | undefined;
    readonly checklist: readonly TodoItem[] | undefined;
    // What the turn showed of its own work; absent for one that touched no code, which leaves the card's last record.
    readonly proof: TurnProof | undefined;
    // Where the turn's work went besides its branch; absent when it all stayed there, which clears the card's last one.
    readonly reach: TurnReach | undefined;
    // The last code review the turn reported; absent when it reported none, which leaves the card's last one standing.
    readonly review: Omit<ReviewTally, "at"> | undefined;
    readonly context: Pick<TurnRuntime, "contextTokens" | "contextWindow">; // The window's fill as the turn last reported it.
}

export type ConversationEvent =
    // Claims the conversation for a run, ahead of the `begin` its turn makes several awaits later, unless it is archived,
    // or a turn or a rewind holds it. `words`: the messages that run is to deliver, taken out of the queue where they wait
    // there and kept on disk until their turn is; `opening` is the conversation's own, for words that open it
    // (decide/outgoing-decide.ts). Told to nobody: `queue-taken` follows, for words that waited.
    | { readonly kind: "claim"; readonly run: string; readonly words?: readonly Omit<QueuedItem, "revision">[]; readonly opening?: BeginTurn }
    // That run is over, its turn never stored, and its words on the record or nobody's: they go from the disk too.
    | { readonly kind: "words-over"; readonly run: string }
    // The claimed run is over, its turn settled or never begun: the conversation is free for the next.
    | { readonly kind: "run-ended"; readonly run: string }
    // The turn begins: the claimed run's, or one no run carries, which claims the conversation here on the same terms.
    | { readonly kind: "begin"; readonly turn: BeginTurn }
    // The in-flight record of the run that holds, or is about to hold, this conversation's turn, whole as of now: held
    // for the `begin` that writes it with its entry, then written through as it changes. `run` names the run filing it.
    | { readonly kind: "journalled"; readonly run: string; readonly entry: JournalledTurn }
    // That run is over and its transcript is down; its record goes, unless a later run's record has taken its place.
    | { readonly kind: "unjournalled"; readonly run: string }
    // One frame of the live turn, folded into what the card shows.
    | { readonly kind: "frame"; readonly frame: AgentEvent }
    // A stop or a dismissal, recorded the instant it lands, ahead of the seconds-long unwind.
    | { readonly kind: "stop"; readonly ending: StopEnding }
    // A boot found the turn stopped, its unwind cut by the restart (cut-turns.ts): its card reads as stopped, as it would
    // have, rather than as cut short.
    | { readonly kind: "cut-stopped" }
    // What the settling turn showed of its own work, read off its tool calls; the settle files it on the card.
    | { readonly kind: "proof-noted"; readonly proof: TurnProof }
    // Where the settling turn's work went besides its branch, read as it closes; the settle files it, undefined included.
    | { readonly kind: "reach-noted"; readonly reach: TurnReach | undefined }
    // The turn is over, however it ended; a manual land settles a resting card the same way. `keepsEnding`: a land that
    // says where the work went and nothing of how the last turn ended (a parent's `merge` of a child that stopped), so a
    // failure or a stop stays on the card instead of reading as a finish.
    | { readonly kind: "settle"; readonly keepsEnding?: true }
    // A restored card's answer will re-run the turn; holds the card through the settle that precedes it.
    | { readonly kind: "resume-promised" }
    // The recovery is not coming; settles the card into the failure it was holding open.
    | { readonly kind: "resume-abandoned"; readonly reason: string }
    | { readonly kind: "land-leased" }
    | { readonly kind: "land-released" }
    // `deleting`: for a conversation being deleted for good (conversation-state.ts RewindingPhase).
    | { readonly kind: "rewind-leased"; readonly deleting?: true }
    | { readonly kind: "rewind-released" }
    // A rewind restored files the session no longer describes; the next turn opens a fresh thread.
    | { readonly kind: "session-cleared" }
    // A wall stranded the settling turn, or the door turned it away: held whole for a press or the resume pass.
    | { readonly kind: "turn-held"; readonly held: HeldTurn }
    // A turn settled with nothing held: the run got somewhere, so the stop ladder starts from its first rung again.
    | { readonly kind: "turn-got-somewhere" }
    // A new turn supersedes the pending resume; the held turn it replaces, or the one set aside with the words it goes out
    // with, is the answer, for its words and its ledgers.
    | { readonly kind: "resume-superseded" }
    // A re-mint attempt starting or ending.
    | { readonly kind: "auth-firing"; readonly firing: boolean }
    // The held turn the resume pass is finished with, or a cancel took away (`cancelled`); see onDropped.
    | { readonly kind: "resume-dropped"; readonly cancelled?: true }
    // The held turn's one dispatch, a limit's appointment or a stop-ladder rung; answers whether it may go. `judged` is
    // the record the dispatcher decided on, as it read it: only that very record fires (onHeldFired).
    | { readonly kind: "held-fired"; readonly ladder: boolean; readonly judged: HeldRecord }
    // A hold the entry kept across a restart (limit-hold.ts), put back at boot, or one a turn superseded before it was
    // called back; nothing for a conversation already holding or running a turn. `aside`: it was set aside with words the
    // door refused, and is again (conversation-state.ts ResumeRecords).
    | { readonly kind: "hold-restored"; readonly held: HeldRecord; readonly aside?: true }
    // A spent stop ladder stands down: the hold stays for a press, never fired by the pass again; the count restarts.
    | { readonly kind: "ladder-spent" }
    // A person picked another account while a spent allowance held the turn: the booking follows the pick, at that
    // account's reopen as `reading` (held-verdict.ts pickedReading) says it, or as the next pass reads it where absent.
    // Answers whether a hold took it.
    | { readonly kind: "held-repointed"; readonly account: string; readonly carry: boolean; readonly reading?: HeldReading }
    // What the resume pass read about where the spent allowance's hold `judged` can go (held-verdict.ts readHeld): the
    // only write of a hold's reading. Taken only by that very record (held-decide.ts onHeldRead).
    | { readonly kind: "held-read"; readonly judged: HeldRecord; readonly reading: HeldReading }
    // The resume pass found an outage's hold `judged` waiting for the other thing than it said: the internet connection
    // (`offline`), or the provider again once that is back. Taken only by that very record (held-decide.ts onHeldOffline).
    | { readonly kind: "held-offline"; readonly judged: HeldRecord; readonly offline: boolean }
    // A person picked how a spent allowance's held turn continues once it is sent again; answers whether the hold took it.
    | { readonly kind: "handoff-chosen"; readonly handoff: HandoffMode }
    // A person's words reached the live turn.
    | { readonly kind: "person-steered" }
    // A steered message's checkpoint box, reserved before its capture starts; answers the box's id.
    | { readonly kind: "steer-reserved" }
    | { readonly kind: "steer-captured"; readonly slot: number; readonly checkpoint: TurnCheckpoint }
    // The settle files every box under its row; answers them in the order reserved, and leaves none behind.
    | { readonly kind: "steers-taken" }
    // A restored card's permission, for the resumed turn's gate to take instead of asking again.
    | { readonly kind: "grant-restored"; readonly tool: string; readonly always: boolean }
    // The gate asks for a grant on this tool; answered once, and only while fresh.
    | { readonly kind: "grant-taken"; readonly tool: string }
    // The card's lists of the conversation's background jobs and of its workflow runs still going, each whole, as read now.
    | { readonly kind: "jobs-shown"; readonly jobs: readonly AgentJob[] }
    | { readonly kind: "script-runs-shown"; readonly runs: readonly AgentScriptRun[] }
    // The card's list of its armed watches, whole; empty once the last one fires or is stopped. `runner-shown`: its runner's.
    // `forJobs`: the ids among them that wait for a job of its own.
    | { readonly kind: "watches-shown"; readonly watches: readonly AgentWatch[]; readonly forJobs?: readonly string[] }
    | { readonly kind: "runner-shown"; readonly jobs: readonly AgentJob[]; readonly watches: readonly AgentWatch[] }
    // A turn the sandbox had on its way to it (conversation-holdings.ts) went nowhere: a card at rest reads its own ending again.
    | { readonly kind: "turn-not-coming" }
    // The card's list of what it still waits on people for, whole; empty once the last need is met or answered.
    | { readonly kind: "needs-shown"; readonly needs: readonly AgentNeed[] }
    // Where its loop stands, at each iteration boundary and once more at the end.
    | { readonly kind: "loop-shown"; readonly loop: NonNullable<AgentSummary["loop"]> }
    // The workflow step it runs, as that step starts.
    | { readonly kind: "workflow-shown"; readonly workflow: NonNullable<AgentSummary["workflow"]> }
    // A message joins the queue: it arrived while a turn that could not take it ran, or behind others waiting. A person's
    // lets go what the queue held. Written, and told to nobody: as `queue-released`, below.
    | { readonly kind: "queue-joined"; readonly item: Omit<QueuedItem, "revision"> }
    // A person's scheduled send joins the queue booked by `booking`, its own and no other message's: until an instant (a
    // time they chose, a spent allowance's reopen), or until another conversation's work lands. `opening` is the conversation's
    // own opening, for a message that opens it: its entry is written with the booking, so the card and the queue are on
    // record from the press, as a turn's `begin` would have put them.
    | { readonly kind: "queue-scheduled"; readonly item: Omit<QueuedItem, "revision">; readonly booking: Booking; readonly opening?: BeginTurn }
    // The waiting messages `ids` names (every one, when it names none) are booked anew, whatever held them before;
    // answers whether every one named waits (anything at all, when none are named).
    | { readonly kind: "queue-rescheduled"; readonly booking: Booking; readonly ids?: readonly string[] }
    // A turn delivered these waiting messages: they were said into it, or it started with them, out of the queue since its
    // claim, which told nobody.
    | { readonly kind: "queue-taken"; readonly ids: readonly string[] }
    // A refusal at the door handed these back: at the head again, held.
    // `hold` says why they wait: the door refused them (absent), or a stop called their turn back.
    | { readonly kind: "queue-returned"; readonly items: readonly Omit<QueuedItem, "revision">[]; readonly hold?: QueueHold }
    // Somebody took one back, or reworded it, as it read at `revision`; answers what the change found.
    | { readonly kind: "queue-removed"; readonly id: string; readonly revision: number }
    | { readonly kind: "queue-edited"; readonly id: string; readonly revision: number; readonly text: string }
    // A held queue is let go, with the bookings of the messages `ids` names (every one's, when it names none), what a
    // person waits with pointed at who the press names to serve it. Written, and told to nobody: what it lets go mostly
    // goes at once, and windows told of it first drew words on their way out as waiting for the agent to be free, for as
    // long as the next roster took (2026-12-29). They hear with the change that takes the words, or by `queue-told`.
    | { readonly kind: "queue-released"; readonly routing?: ResumeRouting; readonly ids?: readonly string[] }
    // Nothing of what was let go could go: every window hears of the queue as that left it (turn-admission.ts).
    | { readonly kind: "queue-told" }
    // A person picked who serves the conversation: what a person waits with (held, queued or booked; every message, when
    // `ids` names none) goes on that pick, and nothing is let go. The account a waiting message goes on is the
    // conversation's current pick, as a spent allowance's held turn already follows it (held-repointed): left on the
    // account it was sent with, a memory release or a booking's time sent it on an account the person had moved off,
    // an expired one included (2026-10-17).
    | { readonly kind: "queue-rerouted"; readonly routing: ResumeRouting; readonly ids?: readonly string[] }
    // Whether the daemon can keep the settled turn's cache warm, and on how many refreshes.
    | { readonly kind: "keepable-noted"; readonly keepable: { readonly budget: number } | undefined }
    // The prompt cache is to be kept warm until `until`; a second arming moves the deadline and keeps the count.
    | { readonly kind: "keep-warm-armed"; readonly until: number }
    // A refresh landed: the cache's clock restarts at `at`, and `readTokens` is what it found still cached.
    | { readonly kind: "keep-warm-refreshed"; readonly at: number; readonly ttlMs: number; readonly readTokens: number }
    // The hold stopped, and why; with no reason a person stopped it, and the card keeps no ending.
    | { readonly kind: "keep-warm-ended"; readonly reason?: KeepWarmEnd; readonly detail?: string };

export type ConversationEffect =
    // Publishes the whole roster; readers take the state as it is by then.
    | { readonly kind: "broadcast" }
    // The same, for a running turn's own progress, which may ride the next send a moment later instead.
    | { readonly kind: "progress" }
    // Writes the entries to disk; what an awaited send waits on.
    | { readonly kind: "persist" }
    // Re-derives every land standing; a settled card must go out with the standing its turn left.
    | { readonly kind: "reprobe" }
    // The turn's entry, and its journal row when the run filed one: written together by the `persist` after it.
    | { readonly kind: "entry-opened"; readonly turn: BeginTurn; readonly inFlight?: JournalledTurn }
    // The entry a scheduled send opens, before any turn: what `entry-opened` writes, resting as idle, never as a turn cut
    // short. Nothing when the conversation already has one.
    | { readonly kind: "entry-booked"; readonly turn: BeginTurn }
    // The same entry on disk alone, for a conversation whose first words are on their way: in no list and on no board, it
    // is what a restart ahead of their turn finds them by. Taken off again when they open nothing.
    | { readonly kind: "opening-kept"; readonly turn: BeginTurn }
    | { readonly kind: "opening-dropped" }
    // The begun run's journal row rewritten, or deleted, on its own.
    | { readonly kind: "journal-written"; readonly entry: JournalledTurn }
    // The same row owed to the `persist` after it, which takes the turn's words off the queue in that one write.
    | { readonly kind: "journal-staged"; readonly entry: JournalledTurn }
    | { readonly kind: "journal-cleared" }
    | { readonly kind: "entry-settled"; readonly flush: SettleFlush }
    | { readonly kind: "entry-abandoned"; readonly failure: string | undefined }
    // A cancel ended a turn the card still read as coming back, or a boot found the turn stopped: it is filed as stopped, as
    // a cancelled live turn is.
    | { readonly kind: "entry-stopped" }
    // The settled turn was turned away at the door, its words handed back: its refusal keeps `over`, the ending its
    // `begin` replaced, and it is not counted as a turn (turn-failure.ts turnedAwayEntry).
    | { readonly kind: "entry-turned-away"; readonly over: PriorEnding }
    // None of the words a refusal at the door held wait any more: the entry goes back to the ending it set aside. `holds`:
    // the held turn set aside with it is held again.
    | { readonly kind: "refusal-withdrawn"; readonly holds: boolean }
    // The session and the account that minted it, written through at once, fire-and-forget.
    | { readonly kind: "session-bound"; readonly sessionId: string; readonly account: string | undefined }
    | { readonly kind: "session-dropped" }
    // A plan's heading offered as the title; the registry's ranking decides whether it lands.
    | { readonly kind: "title-planned"; readonly text: string }
    // A compaction filed under the turn it happened in, once per turn.
    | { readonly kind: "compacted" }
    // The prompt filed for search under a provider session, and under the conversation itself.
    | { readonly kind: "session-prompt"; readonly sessionId: string; readonly prompt: string }
    | { readonly kind: "conversation-prompt"; readonly prompt: string }
    // The queue onto the entry, for the persist after it to carry.
    | { readonly kind: "queue-written"; readonly queue: TurnQueue }
    // A kept hold (a spent allowance's or a door's, unfired: limit-hold.ts) onto the entry (undefined takes it off), for
    // the persist after it to carry.
    | { readonly kind: "hold-written"; readonly hold: StoredLimitHold | undefined };

// What each event answers; every other event answers nothing.
interface Replies {
    readonly claim: ClaimOutcome;
    readonly begin: BeginOutcome;
    readonly "resume-superseded": HeldRecord | undefined;
    readonly "held-fired": boolean;
    readonly "held-repointed": boolean;
    readonly "held-read": boolean;
    readonly "held-offline": boolean;
    readonly "handoff-chosen": boolean;
    readonly "steer-reserved": number | undefined;
    readonly "steers-taken": readonly (TurnCheckpoint | undefined)[];
    readonly "grant-taken": { readonly always: boolean } | undefined;
    readonly "resume-abandoned": boolean;
    readonly "rewind-leased": boolean;
    readonly "queue-removed": QueueChange;
    readonly "queue-edited": QueueChange;
    readonly "queue-rescheduled": boolean;
}

export type ReplyOf<E extends ConversationEvent> = E["kind"] extends keyof Replies ? Replies[E["kind"]] : undefined;

export interface Decision<R> {
    readonly state: ConversationState;
    readonly effects: readonly ConversationEffect[];
    readonly reply: R;
}

// Half a pair names no deadline, so the frame is read only whole; a frame carrying neither leaves the last one standing.
const promptCacheOf = (event: Extract<AgentEvent, { kind: "context_usage" }>, last: TurnRuntime["promptCache"]): TurnRuntime["promptCache"] =>
    event.cachedAt !== undefined && event.cacheTtlMs !== undefined ? { at: event.cachedAt, ttlMs: event.cacheTtlMs } : last;

const PROGRESS: readonly ConversationEffect[] = [{ kind: "progress" }];

// A frame that changes only the turn's runtime, and is card-visible.
const shown = (state: ConversationState, turn: TurnRuntime): Decision<undefined> => ({
    state: { ...state, turn },
    effects: PROGRESS,
    reply: undefined,
});

const withParked = (running: RunningPhase, parked: RunningPhase["parked"]): RunningPhase => ({ ...running, parked });

type ParkFrame = Extract<AgentEvent, { kind: ParkKind }>;

// The longest a permission's line runs on the card list; the transcript keeps the whole of it.
const ASK_MAX_CHARS = 200;

// What a permission asks, on one line, as the chat card heads it: the runtime's sentence, else its short phrase, else
// the bare tool name. Nothing for any other card, whose words only the transcript carries.
const askOf = (event: ParkFrame): string | undefined => {
    if (event.kind !== "permission") {
        return undefined;
    }
    return oneLine(event.title ?? event.displayName ?? event.toolName, ASK_MAX_CHARS);
};

// A card raised on a live turn parks it; one raised on a turn being torn down, or on no turn, has nowhere to go. Nor does
// one the sandbox answered as it raised it: parked for the instant its answer takes to arrive, it flew the conversation's
// card into Attention and back at every permission of an agent allowed everything. A plan's heading is offered as the title first, so a plan raised behind a stop still names the job.
const onPark = (state: ConversationState, turn: TurnRuntime, event: ParkFrame): Decision<undefined> => {
    const lead: readonly ConversationEffect[] = event.kind === "plan" ? [{ kind: "title-planned", text: event.text }] : [];
    const running = runningPhase(state);
    if (running === undefined || running.stopping !== undefined || isAnsweredAlone(event)) {
        return { state: { ...state, turn }, effects: lead, reply: undefined };
    }
    const card = {
        requestId: event.requestId,
        kind: event.kind,
        ...opt("ask", askOf(event)),
        ...opt("program", event.kind === "permission" ? event.program : undefined),
    };
    const at = running.parked.findIndex((held) => held.requestId === card.requestId);
    const parked = at === -1 ? [...running.parked, card] : running.parked.map((held, index) => (index === at ? card : held));
    return { state: { ...state, phase: withParked(running, parked), turn }, effects: [...lead, { kind: "broadcast" }], reply: undefined };
};

// Nothing to release means nothing to publish: a daemon restarted mid-park never saw the card go up.
const onResolved = (state: ConversationState, turn: TurnRuntime, requestId: string): Decision<undefined> => {
    const running = runningPhase(state);
    if (running === undefined || !running.parked.some((card) => card.requestId === requestId)) {
        return { state: { ...state, turn }, effects: [], reply: undefined };
    }
    const parked = running.parked.filter((card) => card.requestId !== requestId);
    return { state: { ...state, phase: withParked(running, parked), turn }, effects: BROADCAST, reply: undefined };
};

const onSession = (state: ConversationState, turn: TurnRuntime, event: Extract<AgentEvent, { kind: "session" }>): Decision<undefined> => {
    const filed: readonly ConversationEffect[] =
        turn.promptToFile === undefined ? [] : [{ kind: "session-prompt", sessionId: event.sessionId, prompt: turn.promptToFile }];
    return {
        state: { ...state, turn: { ...turn, sessionId: event.sessionId, promptToFile: undefined } },
        effects: [{ kind: "session-bound", sessionId: event.sessionId, account: event.account }, ...filed],
        reply: undefined,
    };
};

const onToolCall = (state: ConversationState, turn: TurnRuntime, frame: Extract<AgentEvent, { kind: "tool_call" }>): Decision<undefined> =>
    shown(state, {
        ...counted(turn, { toolUses: 1 }),
        activity: {
            tool: frame.name,
            ...(frame.target !== undefined ? { target: frame.target } : {}),
            ...(turn.activity?.todo !== undefined ? { todo: turn.activity.todo } : {}),
        },
    });

// Every `todos` frame carries the complete list, never a patch, so the last one is the final word.
const onTodos = (state: ConversationState, turn: TurnRuntime, frame: Extract<AgentEvent, { kind: "todos" }>): Decision<undefined> => {
    const current = frame.items.find((item) => item.status === "in_progress")?.content;
    return shown(state, { ...turn, activity: { ...turn.activity, ...(current !== undefined ? { todo: current } : {}) }, checklist: frame.items });
};

// A scheduled resume is not how the turn ended; it still reads as work in progress, and says so without a broadcast.
// A later failure that schedules nothing withdraws that promise: the turn's last failure replaces its hold, so nothing
// is left to resume it, and the card reads the failure rather than "resuming" until the next turn.
// An advisory (the contract's `note` course: Codex's warning channel) rides the error frame without being a failure:
// the turn went on, and the transcript keeps it as a muted line. Recorded as the ending, it filed a turn that answered as
// failed, reddening the card and reporting "failed" to the parent that spawned it (2026-12-04: a judge that graded 8/8,
// then got "Codex couldn't save diagnostic logs" from its runtime).
const onError = (state: ConversationState, turn: TurnRuntime, frame: Extract<AgentEvent, { kind: "error" }>): Decision<undefined> => {
    if (failureCourseOf(frame.code) === "note") {
        return unchanged({ ...state, turn }, undefined);
    }
    return comingBackNow(frame)
        ? unchanged({ ...state, turn: { ...turn, resuming: true } }, undefined)
        : shown(state, { ...turn, resuming: false, failure: failureOf(frame) });
};

type FrameHandler<K extends AgentEvent["kind"]> = (
    state: ConversationState,
    turn: TurnRuntime,
    frame: Extract<AgentEvent, { kind: K }>,
) => Decision<undefined>;

// Every frame not named here (deltas, thinking, text) moves only the card's recency, with no broadcast.
// Every card kind parks its turn the same way.
const PARKS = Object.fromEntries(PARK_KINDS.map((kind) => [kind, onPark])) as { readonly [K in ParkKind]: FrameHandler<K> };

const FRAMES: { readonly [K in AgentEvent["kind"]]?: FrameHandler<K> } = {
    ...PARKS,
    session: onSession,
    resolved: (state, turn, frame) => onResolved(state, turn, frame.requestId),
    usage: (state, turn, frame) => shown(state, pricedBy(counted(turn, frame), frame)),
    context_usage: (state, turn, frame) =>
        shown(state, {
            ...turn,
            contextTokens: frame.tokens,
            contextWindow: frame.contextWindow,
            promptCache: promptCacheOf(frame, turn.promptCache),
        }),
    tool_call: onToolCall,
    todos: onTodos,
    // The lifetime count is taken only at birth; the live registry sweeps a settled child and forgets it.
    subagent: (state, turn) => shown(state, counted(turn, { subagents: 1 })),
    subagent_update: (state, turn, frame) => (frame.status === undefined ? unchanged({ ...state, turn }, undefined) : shown(state, turn)),
    compact: (state, turn) => ({ state: { ...state, turn }, effects: [{ kind: "compacted" }], reply: undefined }),
    // Counted, not kept: the findings stay in the transcript. A re-report of the same review replaces the count, its
    // fixed and set-aside findings no longer open.
    review: (state, turn, { review }) =>
        unchanged(
            {
                ...state,
                turn: {
                    ...turn,
                    review: { source: review.source, findings: review.findings.length, open: review.findings.filter((finding) => finding.outcome === undefined).length },
                },
            },
            undefined,
        ),
    error: onError,
};

const onFrame = (state: ConversationState, frame: AgentEvent, now: number): Decision<undefined> => {
    const turn: TurnRuntime = { ...state.turn, lastAt: now, answeredAt: answers(state, frame) ? now : state.turn.answeredAt };
    const handler = FRAMES[frame.kind] as FrameHandler<AgentEvent["kind"]> | undefined;
    return handler === undefined ? unchanged({ ...state, turn }, undefined) : handler(state, turn, frame);
};

// The prompt is filed under the session the conversation resumes at once, else held for the frame that mints one.
const onBegin = (state: ConversationState, turn: BeginTurn, now: number, entry: PersistedAgent | undefined): Decision<BeginOutcome> => {
    if (refusesArchived(entry) || isDeleting(state)) {
        return unchanged(state, "archived");
    }
    if (state.phase.kind !== "idle" && state.phase.kind !== "starting") {
        return unchanged(state, "busy");
    }
    const session = entry?.sessionId;
    const staged = state.journal?.written === false ? state.journal : undefined;
    const kept = state.keepWarm;
    // The turn has its words from here, so the queue on disk lets go of them in the write that stores it.
    const outgoing = withoutRun(state.outgoing, claimedRun(state));
    return {
        state: {
            ...state,
            phase: { kind: "running", ...opt("run", claimedRun(state)), startedAt: now, parked: [], stopping: undefined },
            steered: false,
            turn: {
                ...freshRuntime(claimedRun(state)),
                lastAt: now,
                promptToFile: session === undefined ? turn.prompt : undefined,
                endingBefore: endingSetAside(entry?.ending),
                entryBefore: entry === undefined ? undefined : { ending: entry.ending, sessionId: entry.sessionId, profile: entry.profile, pick: entry.pick, typed: entry.typed, awaited: entry.awaited },
                keptWarm: kept === undefined || kept.ended !== undefined ? undefined : { forMs: now - kept.since, refreshes: kept.refreshes },
            },
            journal: staged === undefined ? state.journal : { ...staged, written: true },
            keepWarm: undefined,
            outgoing,
        },
        effects: [
            { kind: "entry-opened", turn, ...opt("inFlight", staged?.entry) },
            // An entry opened just now missed what already waits: a message sent while the first turn was starting.
            ...(outgoing !== state.outgoing || (entry === undefined && state.queue.items.length > 0) ? [queueStored({ queue: state.queue, outgoing })] : []),
            ...(session === undefined ? [] : [{ kind: "session-prompt", sessionId: session, prompt: turn.prompt } as const]),
            { kind: "conversation-prompt", prompt: turn.prompt },
            // Published before the write: this is the frame that moves every board's card into Active.
            { kind: "broadcast" },
            { kind: "persist" },
        ],
        reply: "begun",
    };
};

// The run's journal row with the stop on it. Only its own: an earlier run's may still stand while that run's record is
// written, under a turn no journal holds. A turn called back unsent keeps its row as it was: its words go back to the
// queue, and a boot in between sends them again.
const stoppedRow = ({ journal, phase }: ConversationState, ending: StopEnding): ConversationState["journal"] => {
    const run = journal?.entry.run;
    return ending === "unsent" || journal === undefined || run === undefined || phase.kind !== "running" || phase.run !== journal.run
        ? journal
        : { ...journal, entry: { ...journal.entry, run: { ...run, stopped: true } } };
};

// Nothing running means nothing to say; marking a settled conversation would leak `stopping` onto its next turn. Every
// parked card goes here, since a `resolved` frame may never make it out of a dying stream. What waits is held for
// everyone, so a stopped agent does not start again on its own. The stop is on the run's journal row from here, ahead of
// an unwind that takes up to half a minute: held in memory alone, a restart within it ran the stopped turn again
// (2026-12-29).
const onStop = (state: ConversationState, ending: StopEnding): Decision<undefined> => {
    const running = runningPhase(state);
    if (running === undefined) {
        return onStoppedSettingOut(state);
    }
    if (running.stopping !== undefined) {
        return unchanged(state, undefined);
    }
    const queue = hold(state.queue, "stopped");
    const journal = stoppedRow(state, ending);
    return {
        state: { ...state, phase: { ...running, stopping: ending, parked: [] }, queue, journal },
        effects: [
            ...(journal === undefined || journal === state.journal || !journal.written ? [] : [{ kind: "journal-written", entry: journal.entry } as const]),
            ...queueWrites(state, queue),
            ...BROADCAST,
        ],
        reply: undefined,
    };
};

// A settle with no turn under it (a land by hand) writes the entry's ending as idle, which takes away the refusal or
// stop a held turn stood behind, so the unfired hold goes in the same step. Kept, it went on by itself at its reopen
// while the card read Landed with no press, no strip and no question to answer (2026-11-04, keen-sable-4bzm: a child's
// report held behind a spent weekly allowance, its work landed by hand, then booked to re-run two days later with
// nothing on screen to call it off). A restart already dropped it (limit-hold.ts restoredLimitHold reads the ending).
// One set aside behind a refusal goes with that refusal's ending, which a settle that keeps the ending leaves standing.
const settledResume = (state: ConversationState, flush: SettleFlush): ConversationState => {
    if (flush.ranTurn) {
        return state;
    }
    const { held, setAside } = state.resume;
    const kept = { held: held?.fired === true ? held : undefined, setAside: flush.keepsEnding === true ? setAside : undefined };
    return kept.held === held && kept.setAside === setAside ? state : withResume(state, kept);
};

// The turn's books go into the entry and are zeroed; the readings a card keeps showing stay. One whose entry is gone
// writes nothing and keeps the books.
const onSettle = (state: ConversationState, entry: PersistedAgent | undefined, keepsEnding: boolean): Decision<undefined> => {
    const running = runningPhase(state);
    const phase = settledPhase(state.phase);
    if (entry === undefined) {
        return { state: { ...state, phase }, effects: [{ kind: "reprobe" }, { kind: "broadcast" }], reply: undefined };
    }
    const { turn } = state;
    const flush: SettleFlush = {
        ranTurn: running !== undefined,
        // Only a settle with no turn under it: a turn that ran says how it ended, whoever asked.
        ...opt("keepsEnding", keepsEnding && running === undefined ? (true as const) : undefined),
        answeredAt: running === undefined ? undefined : turn.answeredAt,
        stopped: running?.stopping,
        ...opt("before", running?.stopping === "unsent" ? turn.entryBefore : undefined),
        ...(running !== undefined && state.steered ? { steered: true as const } : {}),
        ending: running === undefined ? "none" : turn.failure !== undefined || running.stopping !== undefined ? "cut" : "clean",
        failure: turn.failure,
        usage: turn.usage,
        sessionId: turn.sessionId,
        checklist: turn.checklist,
        proof: turn.proof,
        reach: turn.reach,
        review: turn.review,
        context: { contextTokens: turn.contextTokens, contextWindow: turn.contextWindow },
    };
    return {
        state: {
            ...settledResume(state, flush),
            phase,
            turn: {
                ...turn,
                usage: NO_USAGE,
                sessionId: undefined,
                failure: undefined,
                proof: undefined,
                reach: undefined,
                review: undefined,
                entryBefore: undefined,
                // Called back, it is on the ending it found already, and what it took the place of is put back by the call
                // back itself (handoff-way.ts replaceHeld): its words coming back to the queue change nothing.
                ...(running?.stopping === "unsent" ? { endingBefore: undefined, heldBefore: undefined } : {}),
            },
        },
        effects: [{ kind: "entry-settled", flush }, { kind: "persist" }, { kind: "reprobe" }, { kind: "broadcast" }],
        reply: undefined,
    };
};

// Answers whether the wait is over, not whether anything was written: a turn still unwinding is about to overwrite
// anything written here, and a wait a fresh `begin` already cleared has nothing left to end.
const onAbandon = (state: ConversationState, reason: string, entry: PersistedAgent | undefined): Decision<boolean> => {
    if (state.phase.kind === "running") {
        return unchanged(state, false);
    }
    if (entry === undefined || !state.turn.resuming) {
        return unchanged(state, true);
    }
    return {
        state: { ...state, turn: { ...state.turn, resuming: false } },
        effects: [{ kind: "entry-abandoned", failure: sanitizeFailure(reason) }, { kind: "persist" }, { kind: "broadcast" }],
        reply: true,
    };
};

// Held until the `begin` that writes it with the turn's entry; once that has happened, every newer version is written,
// a next run's included: the row is the conversation's, and the newest run is the one a restart resumes. A stop on the
// run stays through its later versions, which its turn files knowing nothing of the stop.
const onJournalled = (state: ConversationState, run: string, filed: JournalledTurn): Decision<undefined> => {
    const stopped = state.journal?.run === run && state.journal.entry.run?.stopped === true;
    const entry = stopped && filed.run !== undefined ? { ...filed, run: { ...filed.run, stopped: true as const } } : filed;
    if (state.journal?.written !== true) {
        return unchanged({ ...state, journal: { run, entry, written: false } }, undefined);
    }
    // A row on disk is what a restart runs that turn from, so its words leave the queue there in the same write: a run
    // claimed while the one before it was still being recorded files its row over that one's, ahead of its own `begin`.
    const next: ConversationState = { ...state, journal: { run, entry, written: true }, outgoing: withoutRun(state.outgoing, run) };
    return next.outgoing === state.outgoing
        ? { state: next, effects: [{ kind: "journal-written", entry }], reply: undefined }
        : { state: next, effects: [{ kind: "journal-staged", entry }, queueStored(next), { kind: "persist" }], reply: undefined };
};

// A record never written has nothing to delete. One another run filed since is that run's: a run ends (and a next one
// may start) before its transcript is down and its clear arrives, and the row is keyed by the conversation, so taking
// it off then would leave the next turn running with no record a restart could resume.
const onUnjournalled = (state: ConversationState, run: string): Decision<undefined> => {
    if (state.journal?.run !== run) {
        return unchanged(state, undefined);
    }
    return state.journal.written
        ? { state: { ...state, journal: undefined }, effects: [{ kind: "journal-cleared" }], reply: undefined }
        : unchanged({ ...state, journal: undefined }, undefined);
};

// The card reads `landing` from the first holder's claim, and its clock from when that claim was made; each release
// counts one off, and the last one hides it.
const onLandLeased = (state: ConversationState, now: number): Decision<undefined> => ({
    state: {
        ...state,
        turn: { ...state.turn, landing: true, landingSince: state.turn.landing ? state.turn.landingSince : now },
        land: { held: state.land.held + 1 },
    },
    effects: state.turn.landing ? [] : BROADCAST,
    reply: undefined,
});

const onLandReleased = (state: ConversationState): Decision<undefined> => {
    const held = Math.max(0, state.land.held - 1);
    if (held > 0) {
        return unchanged({ ...state, land: { held } }, undefined);
    }
    return {
        state: { ...state, turn: { ...state.turn, landing: false, landingSince: undefined }, land: { held } },
        effects: BROADCAST,
        reply: undefined,
    };
};

// A stopped hold inherits the ladder's count; an outage or a refused credential says nothing of a stall, so restarts it.
const onHeld = (state: ConversationState, held: HeldTurn, now: number): Decision<undefined> => {
    const tries = held.reason === "stopped" ? state.resume.stopTries : 0;
    const provider = held.reason === "outage" || held.reason === "auth";
    return unchanged(
        withResume(state, { held: { ...held, recordedAt: now, fired: false, tries }, ...(provider ? { stopTries: 0 } : {}) }),
        undefined,
    );
};

// Both halves go, the live turn's pending id and the entry's, or the next turn would resume through whichever survived.
const onSessionCleared = (state: ConversationState, entry: PersistedAgent | undefined): Decision<undefined> =>
    entry === undefined
        ? unchanged(state, undefined)
        : {
              state: { ...state, turn: { ...state.turn, sessionId: undefined } },
              effects: [{ kind: "session-dropped" }, { kind: "persist" }, { kind: "broadcast" }],
              reply: undefined,
          };

type Handler<K extends ConversationEvent["kind"]> = (
    state: ConversationState,
    event: Extract<ConversationEvent, { kind: K }>,
    now: number,
    entry: PersistedAgent | undefined,
) => Decision<ReplyOf<Extract<ConversationEvent, { kind: K }>>>;

const HANDLERS: { readonly [K in ConversationEvent["kind"]]: Handler<K> } = {
    claim: (state, event, _now, entry) => onClaim(state, event, entry),
    "words-over": (state, event, _now, entry) => onWordsOver(state, event.run, entry),
    "run-ended": (state, event) => onRunEnded(state, event.run),
    begin: (state, event, now, entry) => onBegin(state, event.turn, now, entry),
    journalled: (state, event) => onJournalled(state, event.run, event.entry),
    unjournalled: (state, event) => onUnjournalled(state, event.run),
    frame: (state, event, now) => onFrame(state, event.frame, now),
    stop: (state, event) => onStop(state, event.ending),
    "cut-stopped": (state) =>
        state.phase.kind === "running" ? unchanged(state, undefined) : { state, effects: [{ kind: "entry-stopped" }, { kind: "persist" }, ...BROADCAST], reply: undefined },
    "proof-noted": (state, event) => unchanged({ ...state, turn: { ...state.turn, proof: event.proof } }, undefined),
    "reach-noted": (state, event) => unchanged({ ...state, turn: { ...state.turn, reach: event.reach } }, undefined),
    settle: (state, event, _now, entry) => onSettle(state, entry, event.keepsEnding === true),
    "resume-promised": (state) => unchanged({ ...state, turn: { ...state.turn, resuming: true } }, undefined),
    "resume-abandoned": (state, event, _now, entry) => onAbandon(state, event.reason, entry),
    "land-leased": (state, _event, now) => onLandLeased(state, now),
    "land-released": onLandReleased,
    "rewind-leased": (state, event) => onRewindLeased(state, event.deleting),
    "rewind-released": onRewindReleased,
    "session-cleared": (state, _event, _now, entry) => onSessionCleared(state, entry),
    "turn-held": (state, event, now) => onHeld(state, event.held, now),
    "turn-got-somewhere": (state) => unchanged(withResume(state, { stopTries: 0 }), undefined),
    "resume-superseded": onSuperseded,
    "auth-firing": (state, event) => unchanged(withResume(state, { authFiring: event.firing }), undefined),
    "resume-dropped": (state, event, _now, entry) => onDropped(state, event.cancelled === true, entry),
    "held-fired": (state, event) => onHeldFired(state, event.ladder, event.judged),
    "hold-restored": (state, event) =>
        state.resume.held === undefined && (state.phase.kind === "idle" || state.phase.kind === "closing")
            ? { state: withResume(state, event.aside === true ? { setAside: event.held } : { held: event.held }), effects: BROADCAST, reply: undefined }
            : unchanged(state, undefined),
    "held-repointed": (state, event) => onHeldRepointed(state, event),
    "held-read": (state, event) => onHeldRead(state, event),
    "held-offline": (state, event, now) => onHeldOffline(state, event, now),
    "handoff-chosen": (state, event) => onHandoffChosen(state, event),
    "ladder-spent": (state) =>
        unchanged(withResume(state, { held: state.resume.held && { ...state.resume.held, fired: true }, stopTries: 0 }), undefined),
    "person-steered": (state) => unchanged({ ...state, steered: true }, undefined),
    "steer-reserved": onSteerReserved,
    "steer-captured": (state, event) => onSteerCaptured(state, event.slot, event.checkpoint),
    "grant-restored": (state, event, now) => unchanged({ ...state, grant: { tool: event.tool, always: event.always, grantedAt: now } }, undefined),
    "grant-taken": (state, event, now) => onGrantTaken(state, event.tool, now),
    "jobs-shown": (state, event) => ({ state: { ...state, jobs: event.jobs }, effects: BROADCAST, reply: undefined }),
    "script-runs-shown": (state, event) => ({ state: { ...state, scriptRuns: event.runs }, effects: BROADCAST, reply: undefined }),
    "watches-shown": (state, event) => ({ state: { ...state, watches: event.watches, jobWatches: event.forJobs ?? [] }, effects: BROADCAST, reply: undefined }),
    "runner-shown": (state, { jobs, watches }) => ({ state: { ...state, runnerJobs: jobs, runnerWatches: watches }, effects: BROADCAST, reply: undefined }),
    "turn-not-coming": (state) => (state.phase.kind === "running" ? unchanged(state, undefined) : { state, effects: BROADCAST, reply: undefined }),
    "needs-shown": (state, event) => ({ state: { ...state, needs: event.needs }, effects: BROADCAST, reply: undefined }),
    "loop-shown": (state, event) => ({ state: { ...state, loop: event.loop }, effects: BROADCAST, reply: undefined }),
    "workflow-shown": (state, event) => ({ state: { ...state, workflow: event.workflow }, effects: BROADCAST, reply: undefined }),
    "steers-taken": (state) => unchanged({ ...state, steers: { ...state.steers, slots: [] } }, state.steers.slots.map((box) => box.checkpoint)),
    "queue-joined": (state, event) => writtenQueue(state, joined(state.queue, event.item)),
    "queue-scheduled": (state, event) => {
        const booked = withQueue(state, scheduled(state.queue, event.item, event.booking), undefined);
        // The entry first: the queue is written onto it, and the persist after both carries them together.
        return event.opening === undefined ? booked : { ...booked, effects: [{ kind: "entry-booked", turn: event.opening }, ...booked.effects] };
    },
    "queue-rescheduled": (state, event) => {
        const { ids } = event;
        // A message named that no longer waits has gone or was taken back: nothing is re-timed in its place.
        if (ids !== undefined && !ids.every((id) => state.queue.items.some((item) => item.id === id))) {
            return unchanged(state, false);
        }
        const queue = rescheduled(state.queue, event.booking, ids);
        return withQueue(state, queue, queue.items.length > 0);
    },
    "queue-taken": (state, event) =>
        state.queue.items.some((item) => event.ids.includes(item.id))
            ? withQueue(state, taken(state.queue, event.ids), undefined)
            : { state, effects: BROADCAST, reply: undefined },
    "queue-returned": (state, event, _now, entry) => onReturned(state, event.items, event.hold, entry),
    "queue-removed": (state, event) => {
        const { queue, change } = removed(state.queue, event.id, event.revision);
        return withQueue(state, queue, change);
    },
    "queue-edited": (state, event) => {
        const { queue, change } = edited(state.queue, event.id, event.revision, event.text);
        return withQueue(state, queue, change);
    },
    "queue-released": (state, event) =>
        writtenQueue(state, released(event.routing === undefined ? state.queue : rerouted(state.queue, event.routing, event.ids), event.ids)),
    "queue-told": (state) => ({ state, effects: BROADCAST, reply: undefined }),
    "queue-rerouted": (state, event) => withQueue(state, rerouted(state.queue, event.routing, event.ids), undefined),
    "keepable-noted": (state, event) =>
        state.turn.keepable?.budget === event.keepable?.budget
            ? unchanged(state, undefined)
            : { state: { ...state, turn: { ...state.turn, keepable: event.keepable } }, effects: BROADCAST, reply: undefined },
    "keep-warm-armed": (state, event, now) => onKeepWarmArmed(state, event.until, now),
    "keep-warm-refreshed": (state, event) => onKeepWarmRefreshed(state, event),
    "keep-warm-ended": (state, event, now) => onKeepWarmEnded(state, event, now),
};

// A kept hold (a spent allowance's, or a door's) goes onto the entry whenever it changes, whichever event changed it (a
// refusal holds it, a pick re-points it, a fire, a new turn or a drop ends it), so a restart finds the booking the owner
// answered for (limit-hold.ts). Read off the two states rather than told by each handler, so no way of moving a hold can forget it.
// One set aside with words the door refused is kept the same way, and says so.
const keepLimitHold = <R>(before: ConversationState, decision: Decision<R>): Decision<R> => {
    const was = standingHold(before);
    const is = standingHold(decision.state);
    const moved = was.aside !== is.aside || (was.hold !== is.hold && !onlyReadAgain(was.hold, is.hold));
    if (!moved || (!keptHold(was.hold) && !keptHold(is.hold))) {
        return decision;
    }
    return { ...decision, effects: [...decision.effects, { kind: "hold-written", hold: storedLimitHold(is.hold, is.aside) }, { kind: "persist" }] };
};

// The one held turn the entry has room for: the active one, else the one set aside.
const standingHold = ({ resume: { held, setAside } }: ConversationState): { readonly hold: HeldRecord | undefined; readonly aside: boolean } => ({
    hold: held ?? setAside,
    aside: held === undefined && setAside !== undefined,
});

// A hold whose only change is what the pass read about it (`held-read`): the stored record leaves the reading out, so
// there is nothing new to write. Every other key is the very value it was, since onHeldRead spreads the record.
const onlyReadAgain = (was: HeldRecord | undefined, is: HeldRecord | undefined): boolean => {
    if (was === undefined || is === undefined) {
        return false;
    }
    const { reading: _was, ...before } = was;
    const { reading: _is, ...after } = is;
    const kept = new Map<string, unknown>(Object.entries(before));
    const entries = Object.entries(after);
    return entries.length === kept.size && entries.every(([key, value]) => kept.has(key) && kept.get(key) === value);
};

/* ONE EVENT, APPLIED WHOLE: the next state, the effects in the order they must run, and the sender's answer. */
export const decide = <E extends ConversationEvent>(
    state: ConversationState,
    event: E,
    now: number,
    entry: PersistedAgent | undefined,
): Decision<ReplyOf<E>> =>
    // The kept hold last: a refusal withdrawn moves it too.
    keepLimitHold(
        state,
        withdrawRefusal(
            state,
            (HANDLERS[event.kind] as unknown as (state: ConversationState, event: E, now: number, entry: PersistedAgent | undefined) => Decision<ReplyOf<E>>)(
                state,
                event,
                now,
                entry,
            ),
            entry,
        ),
    );
