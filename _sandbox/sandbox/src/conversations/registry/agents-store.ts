import { SealSchema } from "@intentic/sandbox-contract/schemas/seal";
import {
    AgentHarnessSchema,
    AgentOriginSchema,
    AgentProviderSchema,
    ForkedFromSchema,
    FreshSessionSchema,
    profileOf,
    type TurnProfile,
} from "@intentic/sandbox-contract/schemas/agent";
import { OpeningExtensionSchema } from "@intentic/sandbox-contract/schemas/opening-extension";
import {
    type AgentStatus,
    HomeCommitSchema,
    LandConflictSchema,
    LandedMessageSchema,
    NotifyChoiceSchema,
    ParticipantSchema,
    ReviewTallySchema,
    SessionOwnerSchema,
    TurnProofSchema,
    TurnReachSchema,
    UnfinishedWorkSchema,
    LeftOpenAnswerSchema,
    LeftOpenSchema,
} from "@intentic/sandbox-contract/schemas/agents";
import { TYPED_BY } from "@intentic/sandbox-contract/models/board/endings";
import { LandingDeliverySchema } from "@intentic/sandbox-contract/schemas/project-delivery";
import { LimitPolicySchema, MemoryKillPolicySchema, RetryPolicySchema, RoomPolicySchema } from "@intentic/sandbox-contract/schemas/turn-break";
import type { Logger } from "pino";
import { z } from "zod";
import type { ConversationsDb } from "../../store/conversations-db.js";
import { readDocument } from "@intentic/sandbox-contract/documents";
import { at, CHECK_SETTLES, drop, type JsonObject, mapValue, rename, transform } from "../../store/evolution/conversions.js";
import { defineDocument } from "../../store/evolution/documents.js";
import { type ManifestProblem, recordManifestProblems } from "../../store/manifest/manifest-problems.js";
import { TurnQueueSchema } from "../actor/conversation-queue.js";
import { StoredLimitHoldSchema } from "../actor/limit-hold.js";
import { NewsMarksSchema } from "../news/news-marks.js";
import { LandMarksSchema } from "./land-marks.js";
import { nextProfile, StandingPickSchema } from "./pick/standing-pick.js";
import { opt } from "../../opt.js";

// The persisted half of the fleet registry: one record per conversation, what must survive a restart, as nested records
// whose invariants are their types. Runtime-only state (status, attention, activity) lives in the conversation's actor,
// rebuilt from turn frames. Stored as the `conversation` row, its checkout's repos as `conversation_repo` rows.

// Authority ladder over the title: `derived` (prompt cut to a line), `model` (a model chose it: the naming helper, or
// the parent agent that described the child it spawned), `plan` (the agent's own heading), `user` (a rename, outranks
// all).
const AgentTitleSourceSchema = z.enum(["derived", "model", "plan", "user"]);
export type AgentTitleSource = z.infer<typeof AgentTitleSourceSchema>;

// What the naming pass reads in a title beside its words: one work word, and the title as a list draws it, its subject
// and what about it. `short` is on every title that pass has read, the whole title as its subject where the model gave no
// usable one, so an agent's name without it is one still to read. A title the app itself writes (a home's, a review's, a
// label's: naming/title-policy.ts) carries its own from the start.
const TitleReadingSchema = z.object({ action: z.string().optional(), short: z.object({ subject: z.string(), detail: z.string().optional() }).optional() });
export type TitleReading = z.infer<typeof TitleReadingSchema>;

// One repo of a worktree conversation's checkout: `base` is the main-line sha the branch stands on, moved by the pre-turn
// rebase; `landedTip`/`landedHead`/`landedAt` are the last land's provenance; `absorbed` marks it fully committed.
// `landedFrom` is where that land's files are counted from, once what the branch holds before it reached the main line
// another way (land.ts countedFrom); absent, the whole branch counts.
const RepoRecordSchema = z.object({
    repo: z.string(),
    base: z.string(),
    landedTip: z.string().optional(),
    landedHead: z.string().optional(),
    landedFrom: z.string().optional(),
    landedAt: z.number().optional(),
    absorbed: z.number().optional(),
});
export type RepoRecord = z.infer<typeof RepoRecordSchema>;

// Nested repos a conversation's checkout holds (root is always included, never listed) plus the role card it was
// read off, so the preamble can name it. Daemon-local; nothing outside this process reads it.
export const CompositionSchema = z.object({
    role: z.string().optional(),
    repos: z.array(z.string()),
});
export type Composition = z.infer<typeof CompositionSchema>;

// Where the conversation works, latched at its first turn so a stale request can never move it: the shared tree, or a
// checkout of its own on `branch` (on another machine when `runner` names one), carrying `repos` as `composition` says.
const WorktreePlacementSchema = z.object({
    kind: z.literal("worktree"),
    branch: z.string(),
    runner: z.string().optional(),
    repos: z.array(RepoRecordSchema),
    // What the checkout should carry, copied from the opening turn's role card; absent means everything. A later
    // role edit never moves an existing conversation.
    composition: CompositionSchema.optional(),
    // The conversation whose checkout the branch was cut from and is rebased onto: a spawned child branched from its
    // parent's work (land-target.ts), whose `base` rows then name commits of the parent's, not of the main line. Absent
    // for every conversation of its own, which stands on the main line.
    parent: z.string().optional(),
    // Whose checkout took the last land instead of the main tree: its parent's. The repos' landed provenance then names
    // that checkout, and nothing that reads main-tree landings (origins, presence, the version commit) counts it.
    landedInto: z.string().optional(),
    // Added 2026-10-29, optional: the repos started from a branch rather than the main line (`fromBranch` on the opening
    // turn), latched by the opening compose. Each is cut from, synced onto and lands as commits onto that branch
    // (land/branch-repos.ts); its `base` and landed provenance name the branch's commits, never the main tree's.
    branches: z.array(z.object({ repo: z.string(), branch: z.string() })).optional(),
    // Added 2026-12-28, optional: its own agent asked for it to come off `runner`: when, in epoch ms, why, in its words, and
    // what brought outside content into the turn that asked. Done once that turn has ended (loops/asked-move.ts), and gone
    // with the runner.
    leaving: z.object({ at: z.number(), why: z.string(), source: z.string().optional() }).optional(),
    // Added 2026-12-29, optional: on a runner, the sandbox it works for sent this conversation's turns, and says where its
    // work goes (land-target.ts recordedTargetOf). A row from before it takes it with its next turn.
    dispatched: z.literal(true).optional(),
});
export type WorktreePlacement = z.infer<typeof WorktreePlacementSchema>;
export type LeavingRunner = NonNullable<WorktreePlacement["leaving"]>;
const PlacementSchema = z.discriminatedUnion("kind", [z.object({ kind: z.literal("main") }), WorktreePlacementSchema]);
export type Placement = z.infer<typeof PlacementSchema>;

// Latched on the first turn and never re-read: where it came from (`origin` an automation, `startedBy` who asked, as the
// daemon verified them), the fence it was born with as folders (absent: the whole workspace), where it opened and as
// whom, and the conversation it was forked from. `people` is the one field that grows: every person who has asked it for
// a turn, and what spoke into it carries over, since what it may spend is what all of them may
// (secrets/credential-reach.ts). Added 2026-10-13, optional: a row written before it reads its starter alone. `fresh`,
// added 2026-10-19 and optional: a session a person started on another conversation's work without its messages (a code
// review, a test pass), whose `startedBy` names that conversation as its parent.
const IdentitySchema = z.object({
    origin: AgentOriginSchema.optional(),
    // Added 2026-12-14, optional: the extension whose backend opened it, and the job it named (agent.routes.ts). A row
    // written before it reads as nobody's extension run, and stands as its own card.
    extension: OpeningExtensionSchema.optional(),
    startedBy: z.string().optional(),
    areas: z.array(z.string()).optional(),
    // Added 2026-11-22: subagent workspace-relative checkout scope, latched at its opening; absent on older records.
    checkoutPaths: z.array(z.string()).max(50).optional(),
    people: z.array(z.string()).optional(),
    // Added 2026-10-26, optional: every service a turn of it ran as (schemas/services.ts), grown like `people` and never
    // shrinking (access/principal-chain.ts). A row written before it acts for no service.
    services: z.array(z.string()).optional(),
    startIn: z.string().optional(),
    actsAs: z.string().optional(),
    forkedFrom: ForkedFromSchema.optional(),
    fresh: FreshSessionSchema.optional(),
    // Added 2026-10-21, optional: its owner's home conversation (ids/conversation-ids.ts homeConversationId), latched by the
    // route that verified whose it is (agent.routes.ts). It holds its children's work until it merges it (land-target.ts).
    home: z.literal(true).optional(),
});
export type Identity = z.infer<typeof IdentitySchema>;

// The turn settings the last turn ran under, each kept from the turn before when a turn names none; persisted since a
// client on another device has nowhere else to learn them.
const ProfileSchema = z.object({
    provider: AgentProviderSchema,
    harness: AgentHarnessSchema,
    model: z.string().optional(),
    effort: z.string().optional(),
    thinking: z.boolean().optional(),
    fast: z.boolean().optional(),
    account: z.string().optional(),
    // The account a person picked for this conversation (switch-account.ts), and when: it stands only while `account` is
    // still that one (pinnedAccount), so any move elsewhere lifts it without every writer having to. A pinned account is
    // kept while the cache is cold, where an unpinned one is re-placed on the account the sandbox's pick prefers; either one is
    // moved off when it can no longer serve (account-placement.ts). Added 2026-10-28, optional: no row before it was pinned.
    accountPin: z.object({ account: z.string(), at: z.number() }).optional(),
    // The role the last turn ran as: the turn's own, never carried from the one before, since the daemon runs each turn
    // under the role it names (turn-premise.ts), or the one a person switched the conversation to on a card since
    // (agents-registry.ts wearRole). Absent for an ordinary chat, and in rows written before it existed.
    actsAs: z.string().optional(),
});
export type StoredProfile = z.infer<typeof ProfileSchema>;

/** The account a person pinned this conversation to, while it still runs there; undefined for one the sandbox placed. */
export const pinnedAccount = (profile: Pick<StoredProfile, "account" | "accountPin">): string | undefined =>
    profile.accountPin !== undefined && profile.accountPin.account === profile.account ? profile.account : undefined;

/** The profile moved to `account`: a pin given with the move is the new one, and a pin naming another account lapses. */
export const profileOn = (profile: StoredProfile, account: string, pin?: { readonly at: number }): StoredProfile => {
    const { accountPin, ...rest } = profile;
    const kept = pin === undefined ? (accountPin?.account === account ? accountPin : undefined) : { account, at: pin.at };
    return { ...rest, account, ...opt("accountPin", kept) };
};

// How the last turn ended, not a live state (rebuilt from frames) or a land verdict (git answers that live).
// `interrupted` is what a daemon killed mid-turn leaves. A spent allowance is its own kind, the only one with limit facts.
const IdleEndingSchema = z.object({ kind: z.literal("idle") });
const InterruptedEndingSchema = z.object({ kind: z.literal("interrupted") });
const StoppedEndingSchema = z.object({ kind: z.literal("stopped") });
// `own`: the failure is the sandbox's own sentence (the error frame's `own`); absent for the provider's words, and in rows
// written before it was kept.
// `repeats`: how many turns in a row ended on this same failure before the provider answered (failure-codes.ts
// failureFingerprint), counted from one; absent for a failure the provider had answered before, which a retry may get past.
const FailedEndingSchema = z.object({
    kind: z.literal("failed"),
    failure: z.string().optional(),
    code: z.string().optional(),
    own: z.literal(true).optional(),
    repeats: z.number().int().positive().optional(),
});
const LimitedEndingSchema = z.object({
    kind: z.literal("limited"),
    failure: z.string().optional(),
    // Epoch seconds the allowance reopens; absent when the provider publishes no instant.
    resetsAt: z.number().optional(),
    // Held whole for a press: the registry clears it on load unless the entry kept the held turn itself (`limitHold`),
    // which the boot puts back on its actor. Whether and when it goes again is never kept: the card derives it from the
    // hold (conversation-next.ts). Rows written before 2026-10-20 also carry `scheduled`, `moving` and `nextAt`, a copy
    // of that derivation, which the parse drops.
    held: z.boolean(),
});

// The ending a refusal at the door set aside (`over` below): any ending but such a refusal itself, so it never nests.
const PriorEndingSchema = z.discriminatedUnion("kind", [IdleEndingSchema, InterruptedEndingSchema, StoppedEndingSchema, FailedEndingSchema, LimitedEndingSchema]);
export type PriorEnding = z.infer<typeof PriorEndingSchema>;

const EndingSchema = z.discriminatedUnion("kind", [
    IdleEndingSchema,
    InterruptedEndingSchema,
    StoppedEndingSchema,
    // Added 2026-11-24, optional: `over`, on a turn turned away at the door with a person's words handed back to the queue
    // (turn-admission.ts handBack), is the ending that turn's `begin` replaced. Nothing ran, so the refusal stands only
    // for the words it holds, and once none of them wait the card goes back to `over` (turn-failure.ts
    // withdrawRefusal). Absent on every other failure, and on a refusal filed before it.
    FailedEndingSchema.extend({ over: PriorEndingSchema.optional() }),
    LimitedEndingSchema,
]);
export type Ending = z.infer<typeof EndingSchema>;
export type FailedEnding = Extract<Ending, { kind: "failed" | "limited" }>;

// The conversation's own answer to each sandbox-wide default, absent inheriting it: whether its work lands on its own,
// and each ending's one question (turn-break.ts), armed for a resume with nobody watching. One key per ending, spelled as
// the ending is, so the registry's write (setBreakPolicy) and every read (break-policy.ts, wall-answers.ts) index it by
// the ending itself. `memoryKill` added 2026-11-05, optional: a row from before it has no answer of its own to a memory
// kill and follows the sandbox's. Without the key here the parse stripped it, so an answer given in the chat held only
// until the next restart reloaded the row, and the conversation then quietly went back to the sandbox-wide answer.
const PosturesSchema = z.object({
    autoLand: z.boolean().optional(),
    limit: LimitPolicySchema.optional(),
    outage: RetryPolicySchema.optional(),
    stopped: RetryPolicySchema.optional(),
    memory: RoomPolicySchema.optional(),
    memoryKill: MemoryKillPolicySchema.optional(),
    // Added 2026-11-19, optional: whether its turns proceed without asking for a go-ahead (agent/run/decide/proceed.ts);
    // absent follows the conversation that started it, else the guardrails' `agents.questions`.
    proceed: z.boolean().optional(),
    // Added 2026-12-25, optional: the AI accounts its turns and its subagents' keep off (access/avoided-accounts.ts),
    // never empty; absent, none of its own.
    avoidAccounts: z.array(z.string()).optional(),
});
export type Postures = z.infer<typeof PosturesSchema>;

// Who took landed work back out of the main tree, as the presence probe read it (landed-presence.ts): the agent working
// there, or the person who threw the changes away.
export const RemoverSchema = z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("agent"), id: z.string() }),
    z.object({ kind: z.literal("person"), email: z.string().optional(), name: z.string().optional() }),
]);
export type Remover = z.infer<typeof RemoverSchema>;

// Landed work somebody took back out with the conversation's own Undo (land/undo/undo.ts), standing until it is put back
// or a later land moves the tips: when, who pressed, how many files went and how many of its landed files stayed, and per
// repo what puts it back: the commit that reversed each of its commits, in the order they were made, and for work nothing
// had committed the commit the files went from (`landed`) and to (`before`), over the land (`tip`) that had put it there.
const UndoneSchema = z.object({
    at: z.number(),
    by: z.object({ email: z.string().optional(), name: z.string().optional() }),
    files: z.number(),
    left: z.number(),
    repos: z.array(
        z.object({
            repo: z.string(),
            commits: z.array(z.object({ sha: z.string(), subject: z.string(), revert: z.string() })),
            open: z.object({ landed: z.string(), before: z.string(), tip: z.string(), files: z.number() }).optional(),
        }),
    ),
});
export type Undone = z.infer<typeof UndoneSchema>;

// What the last land left: the commit message drafted the moment it landed (a claim on the main tree, retired only by a
// commit), why it refused (evidence standing.ts reads, never state), and the base-to-tip diffstat across the composition.
// `failure` is a land that broke rather than refused, standing until one goes through, or, marked `check`, the
// end-of-turn check that measures held work, standing until a later check reads it; `removedBy` who took the landed
// work back out, while some of it is still missing; `delivery` what the last land did in the owner's folder, on a
// project sandbox (land/project-delivery.ts), cleared by the next land.
const LandingSchema = z.object({
    message: LandedMessageSchema.optional(),
    conflicts: z.array(LandConflictSchema).optional(),
    diff: z.object({ files: z.number(), insertions: z.number(), deletions: z.number(), generated: z.number().optional(), modules: z.record(z.string(), z.number()).optional() }).optional(),
    failure: z.object({ reason: z.string(), code: z.string().optional(), at: z.number(), check: z.boolean().optional() }).optional(),
    removedBy: RemoverSchema.optional(),
    delivery: LandingDeliverySchema.optional(),
    // Added 2026-12-31, optional: a row from before it had no Undo to press.
    undone: UndoneSchema.optional(),
});

// What people left on it rather than anything it did: its name (with the source that ranks it, and what the naming pass
// read in it), who answers for it, a standing ask to land, every mark in press order, and when each person
// last opened it, the unread badge's reference point, kept here so it holds across devices.
const SocialSchema = z.object({
    title: TitleReadingSchema.extend({ text: z.string(), source: AgentTitleSourceSchema }).optional(),
    owner: SessionOwnerSchema.optional(),
    landRequested: z.object({ email: z.string(), name: z.string().optional(), at: z.number() }).optional(),
    reactions: z.array(z.object({ emoji: z.string(), email: z.string(), name: z.string().optional(), at: z.number() })),
    // The sandbox owner's read marker, everybody's until 2026-12-04; each member's and guest's own by lowercased address;
    // and the shared one as the first of those found it, every member's until they open it (auth/scope/read-markers.ts).
    // Both added 2026-12-04, optional: a row from before them has only the shared marker, which is still everybody's.
    seenAt: z.number().optional(),
    seenBy: z.record(z.string(), z.number()).optional(),
    seenBefore: z.number().optional(),
    // Since when a browser's composer has held unsent words for it (the words stay there); keeps the idle sweep off it.
    unsentAt: z.number().optional(),
    // Who took part beyond its starter and owner, and each person's own answer to how much of its news reaches them
    // (sandbox-contract schemas/agent-people.ts). Added 2026-11-06, optional: a row from before them has had
    // nobody take part but its starter, and nobody answer.
    participants: z.array(ParticipantSchema).optional(),
    notify: z.array(NotifyChoiceSchema).optional(),
    // Who asked to be told of its next ending, lowercased; taken off as it is told (agents-registry.ts markTold). Added
    // 2026-12-28, optional: a row from before it has nobody.
    tellWhenDone: z.array(z.string()).optional(),
});
export type Social = z.infer<typeof SocialSchema>;

// Lifetime spend and counts: completed turns, tool calls, and agents started, counted here rather than off the live
// subagent registry, which forgets a child minutes after it settles and everything across a restart.
const TotalsSchema = z.object({
    costUsd: z.number(),
    inputTokens: z.number(),
    outputTokens: z.number(),
    turns: z.number(),
    toolUses: z.number(),
    subagents: z.number(),
    // Turns that counted tokens and named no price (a stream cut before its result, a runtime that prices nothing), so
    // `costUsd` is a lower bound while this is above zero. Added 2026-12-15 (#74), optional: before it, nobody counted.
    unpricedTurns: z.number().optional(),
});
export type Totals = z.infer<typeof TotalsSchema>;

export const PersistedAgentSchema = z.object({
    // The conversation id.
    id: z.string(),
    placement: PlacementSchema,
    identity: IdentitySchema,
    profile: ProfileSchema,
    sessionId: z.string().optional(),
    // How full the session's context window stood when its last turn settled, named by the session it measured so a
    // fresh or cleared session never shows another's fill. The card falls back to it while the live turn has no reading
    // of its own: after a daemon restart, and in a running turn before its loop reports one (a Claude turn reports only
    // as it ends). Added 2026-12-18, optional: before it, the reading lived only in memory and every restart dropped it.
    // `account` and `model` are what the last turn the provider answered ran on, whose prompt cache holds this session
    // (pick/cache-left.ts). Added 2026-12-29, optional: absent, nobody can say the next turn leaves that cache.
    context: z.object({ tokens: z.number(), window: z.number(), session: z.string(), account: z.string().optional(), model: z.string().optional() }).optional(),
    // Turn index the context window was last compacted under; the next turn after it restates its preamble notes.
    compactedTurn: z.number().optional(),
    ending: EndingSchema,
    // What the last turn left open, written by the finish that measured it, never cleared for silence.
    unfinished: UnfinishedWorkSchema.optional(),
    // What a turn's closing words said it left undone, sorted (conversations/left-open/): written as each turn settles,
    // replaced by the next one's reading and taken down item by item as a person sets them aside. Added 2026-12-17,
    // optional: a row from before it has never had its closing read.
    leftOpen: LeftOpenSchema.optional(),
    // How a person answered what earlier closings left open, newest last and few (left-open.ts ANSWERS_KEPT): a closing goes
    // on mentioning what was turned down, and read without this it was asked again. One answered in a message has that
    // message's opening as its words. Added 2026-12-26, optional: before it, an item answered was only taken off.
    // `at`: when one that settles by itself was pressed (leftOpenSettles), which no message told the agent, so its next turn
    // is told (left-open/answered-note.ts). Added 2026-12-30, optional: absent on one a message carried.
    leftOpenAnswered: z.array(LeftOpenAnswerSchema.extend({ text: z.string(), at: z.number().optional() })).optional(),
    // What the last turn that touched code showed of its work, read off its tool calls; a turn that touched none leaves
    // it standing, since the work on the branch has not moved.
    proof: TurnProofSchema.optional(),
    // Where the last turn's work went besides its branch (live files, clones of its own, pushes); replaced by every
    // turn that runs, absent when it all stayed on the branch.
    reach: TurnReachSchema.optional(),
    // The latest code review a turn reported (events/review.ts), counted; a turn that reviews nothing leaves it standing.
    // Added 2026-10-19, optional: a row from before it has never reported one as far as it knows.
    review: ReviewTallySchema.optional(),
    postures: PosturesSchema,
    landing: LandingSchema,
    social: SocialSchema,
    // Set while it is private (schemas/seal.ts): who reads it, who asked, and every opening without asking, kept for good.
    // Added 2026-11-04, optional: every row before it is shared.
    seal: SealSchema.optional(),
    totals: TotalsSchema,
    createdAt: z.number(),
    updatedAt: z.number(),
    // When its model provider last answered it (TurnRuntime.answeredAt), written only by a settle that ran a turn: the
    // instant a card dates itself by, which a land, a rename or a failure the sandbox records does not move.
    // Added 2026-11-02, optional: a row from before it falls back to its turn's end or `updatedAt` on the card.
    answeredAt: z.number().optional(),
    // When archived: off the board, checkout retired, branch kept. The record itself survives untouched.
    archivedAt: z.number().optional(),
    // Its land standing (land/standing.ts) as read the moment it was archived. The live probe reads only the board and
    // keeps its verdicts in memory, so without this every archived card read `idle` after a restart, landed or not
    // (2026-11-30). Cleared when it is restored. Added 2026-11-30, optional: a row archived before it is read off its
    // record (registry archivedStanding).
    archivedStanding: z.enum(["conflict", "ready", "landed", "idle"]).optional(),
    // What waits for its next turn, as its actor last wrote it (conversation-queue.ts); a restart keeps every word of it.
    queue: TurnQueueSchema.optional(),
    // The turn a spent allowance holds, unfired, as its actor last wrote it (actor/limit-hold.ts): what lets a booked
    // resend or move outlive a restart. Read back only while `ending` is still that spent allowance.
    limitHold: StoredLimitHoldSchema.optional(),
    // What a land still owes once the daemon is back: its version commit, or the land a wake held (land-marks.ts).
    landMarks: LandMarksSchema.optional(),
    // A home conversation's latest lands as committed, newest last, kept to HOME_COMMITS_KEPT (version-landed.ts). Added
    // 2026-10-27, optional: a home from before it simply has none on record.
    commits: z.array(HomeCommitSchema).optional(),
    // A long-lived conversation whose next turn opens a fresh session because its person asked, started a new topic or
    // cleared its history (long-lived/session-rollover.ts); cleared by the turn that opens it. Added 2026-10-27, optional;
    // `topic` 2026-12-31.
    freshPending: z.enum(["asked", "topic", "cleared"]).optional(),
    // What a person picked for its next turn since the last one began (standing-pick.ts), beside `profile`, which says what
    // the last one ran on; cleared by the turn that begins. Added 2026-12-23, optional: a row from before it has no pick.
    pick: StandingPickSchema.optional(),
    // How a person had a hand in its last turn (sandbox-contract board/endings.ts), which says whose its ending is: said
    // again by every turn that begins, absent for one nobody typed. Added 2026-12-26, optional: a row from before it
    // reads as whoever opened it.
    typed: z.enum(TYPED_BY).optional(),
    // Whether words a person sent it still wait for an ending: set by the turn that takes them, kept through whatever
    // carries that turn on (a subagent's report, a watch, the sandbox's own rebase), false once an ending was told. `typed`
    // speaks of the last turn alone, and an answer often comes at the end of one nobody typed. What a phone rings for
    // (push/pace/pace.ts). Added 2026-12-28, optional: a row from before it goes by `typed`.
    awaited: z.boolean().optional(),
    // What of its news was told (news-marks.ts). Added 2026-12-26, optional: a row without it is from before the sandbox
    // told any, so how it stands is taken as told.
    news: NewsMarksSchema.optional(),
});
export type PersistedAgent = z.infer<typeof PersistedAgentSchema>;
/** What a conversation's closings left open, and how a person answered what earlier ones did. */
export type LeftOpenHeld = { readonly [K in "leftOpen" | "leftOpenAnswered"]?: PersistedAgent[K] | undefined };
export type LeftOpenAnswered = NonNullable<PersistedAgent["leftOpenAnswered"]>[number];

/**
 * A stored record as it comes back after its conversation was off the list for days (store/conversations-listed-again.ts):
 * nothing in it starts by itself. What people had written waits for a press, as after a Stop; a booked send, a turn held for
 * an allowance and what a land still owed belong to a day that has passed. Read as JSON, since an older build wrote it.
 */
export const nothingPending = (stored: string): string => {
    const { limitHold: _held, landMarks: _owed, ...record } = JSON.parse(stored) as JsonObject;
    const queue = record["queue"] as { readonly items?: readonly JsonObject[]; readonly revision?: number } | undefined;
    const items = (queue?.items ?? []).filter((item) => item["continues"] !== true).map(({ until: _at, after: _land, reopenOf: _reopen, ...item }) => item);
    delete record["queue"];
    return JSON.stringify(items.length === 0 ? record : { ...record, queue: { items, revision: (queue?.revision ?? 0) + 1, paused: "stopped" } });
};

// A queue as records before per-message bookings kept a scheduled one: the booking on the queue, none on its messages.
type LegacyBookedQueue = JsonObject & {
    readonly paused: "scheduled";
    readonly until?: number;
    readonly after?: JsonObject;
    readonly items: readonly JsonObject[];
};

// The `record` column of a `conversation` row, read back with its id and its checkout's repo rows grafted on: a stored
// document like any file, so its shape is frozen and a change to it ships with its conversion here. Not a file the boot
// step can find (a column of conversations.db), so it converts on every read.
export const conversationRecordDocument = defineDocument({
    root: "history",
    path: "conversations.db#conversation.record",
    portability: "carry",
    boot: false,
    schema: PersistedAgentSchema,
    history: [
        // 2026-11-18: personas were renamed roles; a checkout's composition named the card it was read off `persona`.
        at("placement.composition", rename("persona", "role")),
        // The pre-push fix's model role, retired with the push checks on 2026-09-28: a turn queued on it runs on the
        // nearest role that remains, the pipeline fix, which likewise starts only when somebody presses for it.
        at("queue.items.*.turn", mapValue("runRole", { "pre-push-fix": "pipeline-fix" })),
        // 2026-10-06: a queue held one booking for every message in it (`paused: "scheduled"` with the queue's `until` or
        // `after`), so booking a second message re-timed the first. Each message now carries its own; a queue booked as
        // a whole gives that one booking to every message it held, which is when each of them was to go. The queue-level
        // fields stay, as the soonest booking an older build still reads.
        at(
            "queue",
            transform(
                "gives every message of a queue booked as a whole that booking as its own",
                (queue: JsonObject): queue is LegacyBookedQueue =>
                    queue["paused"] === "scheduled" &&
                    (Object.hasOwn(queue, "until") || Object.hasOwn(queue, "after")) &&
                    Array.isArray(queue["items"]) &&
                    !queue["items"].some((item) => item instanceof Object && (Object.hasOwn(item, "until") || Object.hasOwn(item, "after"))),
                (queue: LegacyBookedQueue) => ({
                    ...queue,
                    items: queue.items.map((item) => ({ ...item, ...opt("until", queue.until), ...opt("after", queue.after) })),
                }),
            ),
        ),
        // 2026-10-20: a spent allowance's ending kept a copy of whether, when and where its held turn goes again, re-synced
        // by the resume pass every beat and wrong between beats. The card derives it from the hold (conversation-next.ts).
        at("ending", drop("scheduled")),
        at("ending", drop("moving")),
        at("ending", drop("nextAt")),
        // 2026-12-21: the free trial is retired, and with it the sandbox sending words it turned away as busy again by
        // itself. A queued message's count of those tries goes; its booking stays, so the words go at their time and
        // meet the trial's refusal, which offers another model (model-routes.ts TRIAL_ENDED).
        at("queue.items.*", drop("trialRetry")),
    ],
});

// A conversation that owns a worktree, as a type rather than a runtime re-check.
export type IsolatedAgent = PersistedAgent & { readonly placement: WorktreePlacement };
export const isIsolated = (entry: PersistedAgent): entry is IsolatedAgent => entry.placement.kind === "worktree";

// The worktree a conversation owns, undefined for one working in the shared tree (or none at all).
export const worktreeOf = (entry: PersistedAgent | undefined): WorktreePlacement | undefined =>
    entry?.placement.kind === "worktree" ? entry.placement : undefined;

// The checkout's repos, none for a conversation working in the shared tree.
export const reposOf = (entry: PersistedAgent): readonly RepoRecord[] => worktreeOf(entry)?.repos ?? [];

// The ending in the card's status vocabulary: both failure kinds read as `error`.
export type EndingStatus = Extract<AgentStatus, "idle" | "interrupted" | "stopped" | "error">;
export const endingStatus = (ending: Ending): EndingStatus =>
    ending.kind === "failed" || ending.kind === "limited" ? "error" : ending.kind;

// Whether a compaction happened since the last turn, so its preamble note must repeat. `>=`, not `===`: the read is one
// turn behind the write, so a turn whose count did not advance errs toward telling twice.
export const compactedSinceLastTurn = (entry: { readonly compactedTurn?: number | undefined } | undefined, conversationTurns: number): boolean =>
    entry?.compactedTurn !== undefined && entry.compactedTurn >= conversationTurns - 1;

// What the conversation runs as now, as its last turn left it and as a person picked since (standing-pick.ts): the profile
// a turn the daemon starts on it (a wake, a child's report, a peer's message, a resume press) carries. Only the fields the entry keeps; placement and job are the
// turn's own.
//
// Never the account. A turn's `account` means somebody named it for that turn, and a named account is never moved off
// (blocked-account.ts), so copying the remembered one here pinned every sandbox-started turn to it: on 2026-10-28 a peer's
// message to deft-reef-zwn8 went to an account the refusal ledger had called blocked since 08:48, was refused, and its
// re-run was refused again, while fleet-vale-y4zj had been moved off the same account at 08:49 without a word. Left
// unnamed, the planner fills in the remembered account (routing.ts routingFor) and moves the turn where it cannot serve,
// carrying the session (turn-facts.ts accountRouteOf). Whoever needs the remembered account reads `entry.profile.account`.
export const conversationProfile = (entry: PersistedAgent): TurnProfile => {
    const { provider, harness, model, effort, thinking, fast } = nextProfile(entry);
    return profileOf({
        agent: provider,
        harness,
        model,
        effort,
        thinking,
        fast,
        // The role it wears now: its last turn's, or the one a person switched it to; else the one it started on.
        actsAs: entry.profile.actsAs ?? entry.identity.actsAs,
    });
};

export interface AgentsStore {
    // Every conversation whose record this build can read; one it cannot costs that one, never the roster.
    readonly load: () => PersistedAgent[];
    // Each record whole, its repo rows replaced with it; one transaction, joining the caller's when one is open.
    readonly save: (entries: readonly PersistedAgent[]) => void;
    // Each conversation's row and, by cascade, every row keyed by it in any table; one transaction.
    readonly remove: (ids: readonly string[]) => void;
    // Whether a row exists for the conversation, readable by this build or not.
    readonly has: (id: string) => boolean;
    // Whether any conversation has a row, readable by this build or not.
    readonly any: () => boolean;
}

interface RepoRow {
    readonly conversation_id: string;
    readonly repo: string;
    readonly base: string;
    readonly landed_tip: string | null;
    readonly landed_head: string | null;
    readonly landed_from: string | null;
    readonly landed_at: number | null;
    readonly absorbed: number | null;
}

const fromRow = (row: RepoRow): RepoRecord => ({
    repo: row.repo,
    base: row.base,
    ...(row.landed_tip === null ? {} : { landedTip: row.landed_tip }),
    ...(row.landed_head === null ? {} : { landedHead: row.landed_head }),
    ...(row.landed_from === null ? {} : { landedFrom: row.landed_from }),
    ...(row.landed_at === null ? {} : { landedAt: row.landed_at }),
    ...(row.absorbed === null ? {} : { absorbed: row.absorbed }),
});

// The record column: the entry less its key and its repos, which are rows of their own.
const recordOf = ({ id: _key, placement, ...rest }: PersistedAgent): Record<string, unknown> => {
    if (placement.kind === "main") {
        return { ...rest, placement };
    }
    const { repos: _rows, ...checkout } = placement;
    return { ...rest, placement: checkout };
};

// One row as this build reads it, through the one document read (readDocument): the stored record through the
// document's conversions, its id and repo rows grafted on before the schema, or why it could not be read.
type RowRead =
    | { readonly ok: true; readonly entry: PersistedAgent; readonly carry: (updated: PersistedAgent) => unknown }
    | { readonly ok: false; readonly reason: ManifestProblem["reason"]; readonly detail: string };

const readRow = (id: string, record: string, repos: readonly RepoRecord[]): RowRead => {
    // The first path the schema refused, which a reader of the report needs more than the sentence around it.
    let refused = "";
    const read = readDocument<PersistedAgent>(
        record,
        conversationRecordDocument,
        {
            kind: "whole",
            parse: (raw) => {
                const stored = raw as { readonly placement?: { readonly kind?: unknown } } | null;
                const placement = stored?.placement?.kind === "worktree" ? { ...stored.placement, repos } : stored?.placement;
                const parsed = PersistedAgentSchema.safeParse({ ...(raw as object), id, placement });
                refused = parsed.success ? "" : (parsed.error.issues[0]?.path.join(".") ?? "");
                return parsed.data;
            },
        },
        CHECK_SETTLES,
    );
    if (read.value === undefined) {
        const [problem] = read.problems;
        // Said of the row, not of a file: the detail readDocument gives is about a file's bytes.
        const said =
            problem?.reason === "rejected"
                ? "its record does not match what this build expects"
                : problem?.reason === "not-json"
                  ? "its record is not valid JSON"
                  : (problem?.detail ?? "its record could not be read");
        return { ok: false, reason: problem?.reason, detail: `${said}${refused === "" ? "" : ` (${refused})`}` };
    }
    return { ok: true, entry: read.value, carry: read.carry };
};

// `logger` hears of each conversation a load leaves off the roster. Reported to the browser only, nothing in the daemon's
// log said why three conversations vanished at a restart (2026-11-07).
export const sqliteAgentsStore = ({ db, path, transaction }: ConversationsDb, logger?: Pick<Logger, "warn">): AgentsStore => {
    const upsert = db.prepare("INSERT INTO conversation(id, record) VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET record = excluded.record");
    const dropRepos = db.prepare("DELETE FROM conversation_repo WHERE conversation_id = ?");
    const insertRepo = db.prepare(
        "INSERT INTO conversation_repo(conversation_id, position, repo, base, landed_tip, landed_head, landed_from, landed_at, absorbed) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
    );
    const deleteConversation = db.prepare("DELETE FROM conversation WHERE id = ?");
    const selectConversations = db.prepare("SELECT id, record FROM conversation");
    const selectRepos = db.prepare("SELECT * FROM conversation_repo ORDER BY conversation_id, position");
    const selectOne = db.prepare("SELECT 1 FROM conversation WHERE id = ?");
    const selectAny = db.prepare("SELECT 1 FROM conversation LIMIT 1");
    const selectRecord = db.prepare("SELECT record FROM conversation WHERE id = ?");
    // Known rows by id: the exact JSON string last loaded or written by this store, plus its `carry` function only when
    // the row actually held unknown keys stripped by this build's schema (carry(entry) !== entry). In the normal case
    // where nothing outside this process rewrote the row, `save` skips JSON.parse, conversions and the full Zod parse
    // while still falling back to `readRow` if an external writer mutated the row in SQLite.
    const knownRows = new Map<string, { readonly raw: string; readonly carry: ((updated: PersistedAgent) => unknown) | undefined }>();
    const recordFor = (entry: PersistedAgent): { readonly serialized: string; readonly carry: ((updated: PersistedAgent) => unknown) | undefined } => {
        const updated = recordOf(entry);
        const stored = selectRecord.get(entry.id) as { record: string } | undefined;
        if (stored === undefined) {
            return { serialized: JSON.stringify(updated), carry: undefined };
        }
        const known = knownRows.get(entry.id);
        if (known !== undefined && known.raw === stored.record) {
            const payload = known.carry === undefined ? updated : recordOf(known.carry(entry) as PersistedAgent);
            return { serialized: JSON.stringify(payload), carry: known.carry };
        }
        const before = readRow(entry.id, stored.record, reposOf(entry));
        if (before.ok) {
            const carry = before.carry(before.entry) === before.entry ? undefined : before.carry;
            const payload = carry === undefined ? updated : recordOf(carry(entry) as PersistedAgent);
            return { serialized: JSON.stringify(payload), carry };
        }
        return { serialized: JSON.stringify(updated), carry: undefined };
    };
    return {
        load: () => {
            knownRows.clear();
            const repos = new Map<string, RepoRecord[]>();
            for (const row of selectRepos.all() as unknown as RepoRow[]) {
                const held = repos.get(row.conversation_id);
                if (held === undefined) {
                    repos.set(row.conversation_id, [fromRow(row)]);
                } else {
                    held.push(fromRow(row));
                }
            }
            // A row this build cannot read costs that conversation, never the roster, and is reported, not dropped in
            // silence: it stays in the database as written, where the build that wrote it reads it again.
            const problems: ManifestProblem[] = [];
            const loaded = (selectConversations.all() as unknown as { id: string; record: string }[]).flatMap(({ id, record }) => {
                const read = readRow(id, record, repos.get(id) ?? []);
                if (!read.ok) {
                    problems.push({ kind: "invalidEntry", ...(read.reason === undefined ? {} : { reason: read.reason }), detail: `conversation ${id}: ${read.detail}; it is kept as written` });
                    logger?.warn({ conversationId: id, reason: read.reason, detail: read.detail }, "agents: a conversation this build cannot read, left off the roster and kept as written");
                    return [];
                }
                const carry = read.carry(read.entry) === read.entry ? undefined : read.carry;
                knownRows.set(id, { raw: record, carry });
                return [read.entry];
            });
            recordManifestProblems(path, problems);
            return loaded;
        },
        save: (entries) => {
            const committed: { readonly id: string; readonly raw: string; readonly carry: ((updated: PersistedAgent) => unknown) | undefined }[] = [];
            transaction(() => {
                for (const entry of entries) {
                    const { serialized, carry } = recordFor(entry);
                    upsert.run(entry.id, serialized);
                    dropRepos.run(entry.id);
                    reposOf(entry).forEach((repo, position) =>
                        insertRepo.run(
                            entry.id,
                            position,
                            repo.repo,
                            repo.base,
                            repo.landedTip ?? null,
                            repo.landedHead ?? null,
                            repo.landedFrom ?? null,
                            repo.landedAt ?? null,
                            repo.absorbed ?? null,
                        ),
                    );
                    committed.push({ id: entry.id, raw: serialized, carry });
                }
            });
            for (const row of committed) {
                knownRows.set(row.id, { raw: row.raw, carry: row.carry });
            }
        },
        remove: (ids) => {
            transaction(() => {
                for (const id of ids) {
                    deleteConversation.run(id);
                }
            });
            for (const id of ids) {
                knownRows.delete(id);
            }
        },
        has: (id) => selectOne.get(id) !== undefined,
        any: () => selectAny.get() !== undefined,
    };
};
