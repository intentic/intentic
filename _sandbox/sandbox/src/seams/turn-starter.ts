import type { Seal } from "@intentic/sandbox-contract/schemas/seal";
import type { OpeningExtension } from "@intentic/sandbox-contract/schemas/opening-extension";
import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import type {
    AgentHarness,
    AgentProvider,
    AgentTurn,
    RepoBase,
    EditorContext,
    MessageReceipt,
    MessageVoice,
    QueueResumed,
} from "@intentic/sandbox-contract/schemas/agent";
import type {
    AgentReply,
    QueueContinue,
    QueuedMessageRef,
    QueueEdit,
    QueueResume,
    QueueSchedule,
    ResumeRouting,
    StopResult,
    RerouteTurn,
    StopTurn,
} from "@intentic/sandbox-contract/schemas/providers/plan-limits";
import type { LimitPolicy, RetryPolicy } from "@intentic/sandbox-contract/schemas/turn-break";
import type { ResumeReason } from "@intentic/sandbox-contract/events/resume";
import type { AskNextMessage, HandoffOffer } from "@intentic/sandbox-contract/schemas/providers/handoff";
import type { SessionOwner } from "@intentic/sandbox-contract/schemas/agents";
import type { Caller } from "../auth/auth.js";
import type { TurnErrand, TurnSpeaker } from "@intentic/sandbox-contract/schemas/speaker";
import type { BeginRefusal, BeginTurn } from "../conversations/actor/conversation-decide.js";
import type { QueueChange, QueuedItem, TurnQueue } from "../conversations/actor/conversation-queue.js";

// How a subsystem starts or drives a conversation's turn without importing the turn engine: it names this port in its
// deps, and composition hands it the engine's own implementation (agent/run/turn/turn-doors.ts).

/* WHO ASKED FOR THIS TURN, as the daemon verified it, never as the client said it. */
export type TurnInput = AgentTurn & {
    // Who is speaking (seams/turn-speaker.ts); `actor` and `owner` are derived from it at the door that built it. One
    // door sets an owner a program speaker does not give: a task another sandbox handed over as a person
    // (links/link-tasks.ts, 2026-11-24) is drawn as that sandbox's words and belongs to the person it acts for.
    readonly speaker?: TurnSpeaker;
    readonly actor?: string;
    // The member the conversation belongs to if this turn is its first; `since` is the registry's to stamp.
    readonly owner?: Pick<SessionOwner, "email" | "name">;
    // The folders its starter holds, if this turn is its first; latched there and never re-read, or an
    // unfenced person replying in a fenced conversation would widen it mid-thread.
    readonly areas?: readonly string[];
    // A spawned child's checkout scope, latched with its identity at birth and re-applied on every ensure.
    readonly checkoutPaths?: readonly string[];
    // The service this turn acts as (schemas/services.ts), as the daemon resolved it from an automation, a sender rule,
    // a link or a control token, never from a client's word: latched into the conversation's `services`, which only grow
    // (access/principal-chain.ts).
    readonly runAs?: string;
    // The extension whose backend opens the conversation with this turn, as the agent door resolved it from the token the
    // request carried (agent.routes.ts), never from a client's word; latched into the conversation's identity.
    readonly extension?: OpeningExtension;
    // Runs the door turned away before this turn sent the same words again: recorded, never seen by the model, so no
    // history for a session seeded from the record.
    readonly unseenRuns?: readonly string[];
    // Which re-run this turn is, set where the re-run is made; its prompt opens with the matching note for the model.
    readonly resume?: ResumeReason | undefined;
    // A memory kill's re-run: how many times the sandbox has sent this request again after memory killed it, this one
    // included where the memory release sent it (agent/run/turn/holds/memory-kill.ts memoryRerunsOf). Journalled with
    // the turn, so a restart that cuts it still knows how close it came to MEMORY_KILL_RERUNS. Set by the daemon alone.
    readonly memoryReruns?: number | undefined;
    // With `sessionId`: resume that session only up to this entry, dropping what came after it (a response the provider's
    // safety classifier stopped, turn-resume.ts). Set by the daemon's re-run alone.
    readonly resumeAt?: string | undefined;
    // Whose words `title` is when they are not a head cut from the prompt: `model`, a name an agent chose (a parent's
    // description of the child it spawns), which the naming pass keeps. Read only by the turn that opens the conversation.
    readonly titleSource?: "model";
    // The conversation's own answers to the sandbox-wide defaults it opens with: a spawned child's to a spent allowance,
    // a maintainer's to whether finished work lands by itself (`conversationAutoLand`), and the AI accounts a parent kept
    // its child off (access/avoided-accounts.ts). Read only by the turn that opens the conversation, so no later turn
    // overwrites an answer its owner gave since.
    readonly postures?: {
        readonly limit?: LimitPolicy;
        readonly stopped?: RetryPolicy;
        readonly autoLand?: boolean;
        readonly avoidAccounts?: string[];
    };
    // A turn due at a moment, set by an automation's fire alone (run-fire.ts): when it fell due, and until when it waits for
    // memory at the door before it is turned away, in place of the door's ten minutes (resource-budget.ts dueAt).
    readonly due?: { readonly at: number; readonly latestAt: number };
    // A person pressed to send this held turn, or these held words, now, having been told memory is short, or on a turn
    // nobody watches: it goes past the memory door (turn-facts.ts admitTurn), however memory moved between the two. That
    // one press's word, so a later re-run drops it.
    readonly pressed?: true | undefined;
    // Set by POST /agent alone, once it verified the id is the speaker's own home conversation (agent.routes.ts homeTurn);
    // read only by the turn that opens the conversation.
    readonly home?: true;
    // Set by POST /agent alone, from the house rule and the composer's pill (seal/seal-birth.ts); read only by the turn
    // that opens the conversation.
    readonly seal?: Seal;
    // Set by a runner's own door for every turn the sandbox it works for sends it (runner-service.ts turnOf), never from
    // the wire; marks the conversation as that sandbox's to land.
    readonly dispatched?: true;
    // The person's standing pick this turn was routed past, by when it was made, and whether its account is that pick's
    // (conversations/registry/pick/standing-pick.ts onStandingPick, its only writer). `begin` spends the pick it names.
    readonly pick?: { readonly at: number; readonly account?: true };
};

/* A RE-MINT'S OWN RE-RUN IS RE-MINTED AGAIN ONCE IT HAS RUN. The guard against replaying a dead credential used to
   refuse every auth re-run outright, so a re-run that worked for hours and then met the sandbox's next rotation of the
   same account (a token refused only because it was superseded) ended for good with nothing booked (2026-11-24,
   ferret-c2eb: cut by the 23:16 rotation and re-run, cut again by the 07:16 one, idle until a press at 11:32). Refused
   before the provider answered it, the re-minted token is itself what failed: dead, as before. Each further re-mint
   costs an answer, so a credential that never serves cannot spin. */
export const remintEarned = (turn: Pick<TurnInput, "resume">, answered: boolean): boolean => turn.resume !== "auth" || answered;

// A turn as the doors take it: every one belongs to a conversation. Only the wire's shape leaves the id out, and a sealed
// request (agent/run/sealed), which reaches a runtime's adapter without the engine.
export type ConversationTurn = TurnInput & { readonly conversationId: string };

// A turn as the engine takes it: provider and loop named, by the port it came in through (routeTurn), so
// nothing past the door defaults them again.
export type RoutedTurn<T extends TurnInput = ConversationTurn> = T & { readonly agent: AgentProvider; readonly harness: AgentHarness };

// Who is speaking into a live turn; only a person proves somebody is at the composer.
export type SteerVoice = "person" | "sandbox" | "agent";

export interface Steer {
    readonly text: string;
    readonly voice: SteerVoice;
    // A line for the model alone, ahead of the words: whose they are, where more than one person writes (the row says it).
    readonly by?: string | undefined;
    // The source of outside content in these words; the live turn is tainted by it as they land.
    readonly outside?: string;
    // What composed words are for (schemas/speaker.ts), which the row they become carries.
    readonly errand?: TurnErrand | undefined;
    // A person's references, composed into the words against this workspace before they land.
    readonly attachments?: readonly string[] | undefined;
    readonly mentions?: readonly string[] | undefined;
    readonly editorContext?: EditorContext | undefined;
    // The id its sender gave the message, which its row carries; the sandbox names one when the sender gave none.
    readonly messageId?: string | undefined;
}

// Why a person's words reached no turn: none that takes words is live (`why` says which way), or a reference escapes the
// workspace (`invalid` names it).
export type Unsteered = { readonly why: string } | { readonly invalid: string };

// Why words went nowhere, not even the queue: a reference escapes the workspace (`invalid` names it), or the conversation
// is archived and they are not a person's (`why` says so).
export type Unsaid = { readonly invalid: string } | { readonly why: string };

// What taking a waiting message back did: the queue's change, or, for the message that opened its conversation by being
// scheduled with nothing in that conversation since, the conversation gone with it (`unopened`, the queue the removal
// left, which nothing can read back once the conversation is gone).
export type Unqueued = QueueChange | { readonly unopened: TurnQueue };

// What a reschedule did: booked what waits (`booked`), let it go because what it would wait for has already come
// (`released`), found nothing waiting or a message it named gone (`missing`), or was asked to wait for a conversation that cannot land (`invalid`).
export type Rescheduled = "booked" | "released" | "missing" | { readonly invalid: string };

// A Continue booked for later (agent.queueContinue), with who asked, as the middleware verified them.
export type ContinueAsk = QueueContinue & { readonly speaker?: TurnSpeaker | undefined; readonly actor?: string | undefined };

// What booking a Continue did: booked it, carried on now because its time had already come (`started`), found the
// conversation unable to take it now (`busy`: a turn already holds it), found no such conversation (`unknown`), or was
// asked to wait for one that cannot land (`invalid`).
export type ContinueBooked = "booked" | "started" | "busy" | "unknown" | { readonly invalid: string };

// Words for a conversation from whoever speaks, and the turn they start should they start one.
export interface Said {
    // The words and who serves their turn, as the sender named them; `messageId` is theirs, or the sandbox names one.
    readonly turn: ConversationTurn;
    readonly voice: MessageVoice;
    // The source of outside content in the words; whatever turn they reach is tainted by it.
    readonly outside?: string | undefined;
}

// A detached run as its starter holds it: which run it is, and its frames from the moment this is read.
export interface StartedRun {
    readonly id: string;
    readonly frames: () => AsyncGenerator<AgentEvent>;
    // Settles once the words it was started with (StartOptions.words) are on disk, and rejects where they could not be.
    readonly stored?: Promise<unknown> | undefined;
}

// The messages a turn is started with, as the queue keeps them, and the opening of the conversation they open, for one with
// no entry yet.
export interface OpeningWords {
    readonly items: readonly Omit<QueuedItem, "revision">[];
    readonly opening?: BeginTurn;
}

export interface StartOptions {
    // How many boots already re-ran this turn; set only by the boot pass.
    readonly attempts?: number;
    // A person's words, which the conversation's queue takes back for another press when the door refuses them. Every
    // other start is the sandbox's own (a fix press, a peer's message, a re-run), so the sandbox is the only keeper a
    // refusal leaves.
    readonly senderKeeps?: boolean;
    // The words a person, an agent or the sandbox was told went with this turn, taken off the queue where they waited in it
    // and kept on disk until the turn itself is stored. Absent on a turn no message started, whose starter keeps its own.
    readonly words?: OpeningWords;
}

export interface DetachedRunOptions {
    // Held in the turn journal, so a container recreate resumes it at the next boot like any turn `start` begins.
    readonly journalled?: boolean;
    // The turn carries on in its conversation's own session where that session was minted on the runtime and account the turn
    // routes to (routing.ts `sessionFor`), decided once the turn's model is routed, and opens a fresh one where it was not.
    // What the turn names is then only for a conversation not on record yet. Absent, the turn names its session itself.
    readonly continuing?: boolean;
    // Its rows are written down as they are drawn (sessions/run-log.ts) though the turn journal does not hold it: for a
    // starter that journals the turn itself and records at boot what a restart cut of it (an automation's fire).
    readonly logged?: boolean;
}

export interface TurnStarter {
    // The detached start every daemon-started turn takes: journalled, recorded, announced; the refusal instead while a
    // turn already runs on the conversation, or while it is archived. Whoever starts a turn on a person's say-so reopens
    // an archived conversation first (`agents.clearArchived`), at the door that carries their words.
    readonly start: (turn: ConversationTurn, options?: StartOptions) => Promise<StartedRun | BeginRefusal>;
    // Re-runs the turn a wall holds for the conversation, re-routed where `routing` names it; undefined when none is held
    // or its start was refused. `pressed`: a person asked for it now (TurnInput.pressed).
    readonly resume: (conversationId: string, routing?: ResumeRouting, pressed?: true) => Promise<StartedRun | undefined>;
    // A detached run its starter reads, recorded to the conversation but neither pinned nor announced, and started at once
    // so its starter follows it from its first frame (the run routes its model itself, before the provider is asked).
    // Unjournalled unless `journalled`: a loop and an automation's fire keep those books themselves (the run is marked
    // so, and the journal invariant does not count it); a spawned child's turn is journalled, since its parent keeps
    // waiting on it across a container recreate.
    readonly run: (turn: ConversationTurn, options?: DetachedRunOptions) => StartedRun | BeginRefusal;
    // The turn itself, for a caller folding its own frames (a runner's dispatched turn). Nothing holds it as the
    // conversation's run, so no window can attach to it while it runs: a conversation's own turn takes `run`. Routed like
    // the other two doors (a role or run role names a model the turn left unnamed), and left alone where it already
    // names one, which a caller that walked its own model ladder does.
    readonly stream: (turn: ConversationTurn, signal: AbortSignal | undefined) => AsyncGenerator<AgentEvent>;
    // Measures a trim on the session file where it lives; a runner reaches the same operation through its own turn door.
    readonly estimateTrim: (params: {
        readonly turn: { readonly conversationId: string };
        readonly sessionId?: string | undefined;
        readonly contextTokens?: number | undefined;
    }) => Promise<{ readonly tokens: number; readonly cleared: number; readonly overhead: number } | undefined>;
    // What the next message starts from, said to the sandbox this runner works for of the session it would resume here.
    readonly nextMessage: (ask: AskNextMessage) => Promise<HandoffOffer | undefined>;
    // Pins the checkout before steering a live turn, on the machine where that checkout stands.
    readonly checkpoint: (
        conversationId: string,
        repos: readonly { readonly repo: string; readonly base: string }[],
        title?: string,
    ) => Promise<RepoBase[]>;
    // Words into the live turn: `invalid` names a reference escaping the workspace, false means no steerable turn.
    readonly steer: (conversationId: string, steer: Steer) => Promise<boolean | { readonly invalid: string }>;
    // Words said into the live turn, a turn of their own, or queued for the next; one message id twice gets the first
    // answer back, and nobody's words reach an archived conversation (a person's door reopens it first). On a runner they
    // are handed to its parent first; `here` is for a wake the parent already said is not its own (runners/ownership/).
    readonly say: (said: Said, where?: "here") => Promise<MessageReceipt | Unsaid>;
    // A person's message into the live turn and nowhere else, drawn as their row and answered the same way.
    readonly steerIn: (conversationId: string, steer: Omit<Steer, "voice" | "outside"> & { readonly speaker?: TurnSpeaker | undefined }) => Promise<MessageReceipt | Unsteered>;
    // Lets out what waits in the conversation's queue, as far as anything can take it now. `letGo`: the sandbox first lets
    // go of these messages by itself (a booking whose time came, room for a held one), as `release` does at a person's press.
    readonly drain: (conversationId: string, letGo?: Omit<QueueResume, "conversationId">) => Promise<void>;
    // Changes to what waits, each refused as stale when the message changed since it was read. Taking back the message
    // that opened its conversation, with nothing else in it, takes the conversation too (Unqueued).
    readonly unqueue: (ref: QueuedMessageRef) => Promise<Unqueued>;
    readonly reword: (edit: QueueEdit) => Promise<QueueChange>;
    // Lets a held queue go, with the bookings of the messages it names (every one's when it names none), re-routed where
    // the press names who serves it.
    readonly release: (resume: QueueResume) => Promise<QueueResumed>;
    // Books what waits (only the messages it names, when it names any) for another instant or for after another
    // conversation's work lands; what that leaves waiting,
    // or why it could not (nothing waits, or the conversation to wait for cannot land anything).
    readonly reschedule: (schedule: QueueSchedule) => Promise<Rescheduled>;
    // Books the conversation to carry on from where its last turn stopped, at an instant or after another conversation's
    // land: a continuation in the queue, never words (continuation.ts).
    readonly continueAt: (ask: ContinueAsk) => Promise<ContinueBooked>;
    // An answer to a card some turn is parked on: `missing` for no such card, `refused` for one addressed elsewhere.
    // `caller` is supplied only by a door that verified it (the parent's runner relay included), never read from the reply.
    readonly reply: (reply: AgentReply, caller?: Caller) => Promise<"settled" | "missing" | { readonly refused: string }>;
    // Hard-cancels the named run, or whatever is live for a caller that cannot name one, and returns once it has
    // unwound; a named run that is no longer the live one is left alone, and the answer names the one running instead. A
    // person's turn nothing of which has left for its provider is called back whole (`unsent`): not recorded, not
    // counted, its messages held in the queue.
    readonly stop: (target: StopTurn) => Promise<StopResult>;
    // Moves such a turn to who `routing` names instead, and answers the run its messages started there; undefined once
    // its request has left, or when it is not the live one.
    readonly reroute: (move: RerouteTurn) => Promise<string | undefined>;
}
