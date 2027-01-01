import { isDeepStrictEqual } from "node:util";
import { inheritedSeal } from "../seal/seal-birth.js";
import { clearsOffRunner } from "@intentic/sandbox-contract/policy/failure-codes";
import type { Seal } from "@intentic/sandbox-contract/schemas/seal";
import { type AgentStatus, type AgentSummary, HOME_COMMITS_KEPT, type HomeCommit, type LandConflictReason, type LandedMessageDraft, type NotifyLevel, type Participation, type SessionOwner, type TurnReach } from "@intentic/sandbox-contract/schemas/agents";
import { joinedEntry, notifiedEntry, type Person, personAsking, tellWhenDoneEntry } from "../people/participation.js";
import { markedSeen, type Reader } from "../../auth/scope/read-markers.js";
import { isTurnBreakPolicy, type TurnBreak, type TurnBreakPolicy } from "@intentic/sandbox-contract/schemas/turn-break";
import { planParts } from "@intentic/sandbox-contract/text/title";
import { byFiled } from "@intentic/sandbox-contract/models/archive-copy";
import type { LandingDelivery } from "@intentic/sandbox-contract/schemas/project-delivery";
import type { RosterFrames } from "@intentic/sandbox-contract/events/system-events";
import { type RosterListener, rosterSends } from "./projection/roster-sends.js";
import { placedRoster, type RosterCard } from "./projection/board-places.js";
import { type ArchiveJournal, archiveJournal } from "./archive-journal.js";
import type { NewsMarks } from "../news/news-marks.js";
import { withGitCallerPart } from "@intentic/base/git";
import { freshness } from "@intentic/base/held";
import { oneLine } from "@intentic/base/one-line";
import { routingFor } from "./routing.js";
import { settingsOf } from "./pick/profile-settings.js";
import { openedOnPick, pickedEntry, repointedEntry } from "./pick/pick-entries.js";
import { pickedRouting } from "./pick/standing-pick.js";
import type { TurnProfile } from "@intentic/sandbox-contract/schemas/agent";
import type { AgentPick } from "@intentic/sandbox-contract/schemas/agent-pick";
import type { AutoApproveMark } from "@intentic/sandbox-contract/schemas/auto-approve";
import type { JournalledTurn, TurnJournalRows } from "../../store/journals/turn-journal.js";
import { opt } from "../../opt.js";
import type { RepoBranch } from "@intentic/sandbox-contract/schemas/shared";
import { parentOfActor, supervisorOf } from "../../auth/principal.js";
import { turnComing } from "../actor/conversation-holdings.js";
import { restoredLimitHold } from "../actor/limit-hold.js";
import { nextOf } from "../actor/next/conversation-next.js";
import { chatOf, pressOf } from "./projection/turn-ending.js";
import { keptEnding, limitHold, reportedFailure, switchedEntry } from "./limit-ending.js";
import { unsentEntry } from "../departure/unsent-entry.js";
import { type WallAnswersSource, wallAnswersFollower } from "../actor/wall-answers.js";
import { type AutoApproveSource, autoApproveMarks } from "./auto-approve-marks.js";
import { MAX_NOTE_LENGTH, MAX_SUBJECT_LENGTH } from "../../git/ops/commit-message.js";
import type { ConversationUnits } from "../../store/conversation-units.js";
import { type ConversationActors, type ConversationBooks, createConversationActors } from "../actor/conversation-actors.js";
import { activateLoadedFleet } from "./fleet-activation.js";
import { keptOpenings } from "./kept-openings.js";
import { type LandMarks, landMarksAmender, markedOnLand } from "./land-marks.js";
import type { BeginTurn, SettleFlush } from "../actor/conversation-decide.js";
import { repeatedFailure, turnedAwayEntry, withdrawnEntry } from "../actor/turn-failure.js";
import { unfinishedOf } from "./unfinished-work.js";
import { identityOf, peopleOfConversation, servicesOfConversation } from "../actor/identity-latch.js";
import { activityLive, type ConversationState, NO_USAGE } from "../actor/conversation-state.js";
import { conversationStatus, needsUndrawn, parkedKinds, permissionAskOf } from "../actor/conversation-status.js";
import { type AgentsStore, type AgentTitleSource, type Composition, conversationProfile, type Ending, endingStatus, isIsolated, type LeavingRunner, type LeftOpenHeld, type PersistedAgent, type Postures, profileOn, type Remover, type RepoRecord, type Social, type TitleReading, type Undone } from "./agents-store.js";
import type { LandOutcome } from "../land/land.js";
import { openingPostures } from "../land/kept-separate.js";
import { landingComes, landsItself } from "../land/lands-itself.js";
import { countsOf, rankedModules } from "../land/change-modules.js";
import { landFailureOnCard } from "../land/land-failure.js";
import type { LandedPresence, LandedPresences } from "../land/landed-presence.js";
import { undoable } from "../land/undo/undoable.js";
import type { LandStanding, LandStandings } from "../land/standing.js";
import { landingInputs, mainTreeWriters, readsMainFiles, renamedRemovers, type StandingChange, standAfterLand } from "../land/standing-probe.js";
import { subagentCountsOf } from "../actor/subagent-roster.js";
import { sanitizeTitle, titleOver, withHomeTitle, automaticMayWrite, openingTitle } from "./naming/title-policy.js";
import { postures, reportedOpenWork, leftOpenFlag, queueClause, describedBy, spentBy, liveReadings } from "./projection/agent-summary.js";

// The persisted half of the fleet: the in-memory entry list (loaded once, written through on persisted mutations), the
// AgentSummary each card is projected as, and the roster's subscribers. Every card-visible change broadcasts the full
// roster as a snapshot, never a diff (system.routes relays it onto /events); what a turn is doing lives in its actor.

// How long a watched standing stands with no ref or checkout event about it: a move the feed missed shows within this.
const STANDINGS_MAX_MS = 60_000;

// One line cut silently to `limit`: what is stored is compared and re-sent, where a `…` would be noise. A parameter, not
// a constant, since a title's card width and a changelog sentence's length must not share one ceiling.
const sanitizeLine = (text: string, limit: number): string | undefined => {
    const clean = oneLine(text, limit, { ellipsis: false });
    return clean === "" ? undefined : clean;
};

// One-line scrub on its own limit (MAX_NOTE_LENGTH), never the title's 80-character card width: sharing that ceiling
// once truncated changelog entries mid-word. A backstop; the drafter clips on a word boundary before this is reached.
const sanitizeNote = (note: string): string | undefined => sanitizeLine(note, MAX_NOTE_LENGTH);

// A commit subject's own limit (MAX_SUBJECT_LENGTH, git's header max), never the title's 80-character card width. A
// backstop; the drafter clips on a word boundary before this is reached.
const sanitizeSubject = (subject: string): string | undefined => sanitizeLine(subject, MAX_SUBJECT_LENGTH);

// How many different emoji one conversation may carry. Bounded by kinds, not by presses: a hundred people agreeing is
// still one chip, while a hundred different emoji is a row no card can draw.
export const MAX_REACTION_KINDS = 24;

// Session id and account move together: a session resumes only under the account that minted it. Taken from the frame,
// not the request; a frame naming none leaves the existing account alone rather than clearing it.
const sessionBinding = (
    entry: PersistedAgent | undefined,
    frame: { readonly sessionId: string; readonly account?: string | undefined },
): { readonly sessionId: string; readonly account?: string } | undefined => {
    // Entry gone (archived, purged) mid-turn: nothing to bind, and no next turn to read it.
    if (entry === undefined) {
        return undefined;
    }
    const account = frame.account ?? entry.profile.account;
    const moved = entry.sessionId !== frame.sessionId || entry.profile.account !== account;
    return moved ? { sessionId: frame.sessionId, ...(account !== undefined ? { account } : {}) } : undefined;
};

// Who answers for it, `held` with the identity this turn leaves it: kept once set, else the opening turn's member, else
// the parent's owner for a child (`since` is the child's own birth, not the parent's; a parent handed over later keeps its
// children where they were). A program's or a wake's conversation gets none, and stays claimable.
const ownerOf = (
    held: PersistedAgent,
    turn: BeginTurn,
    entryOf: (id: string) => PersistedAgent | undefined,
    now: number,
): { readonly owner?: SessionOwner } => {
    if (held.social.owner !== undefined) {
        return { owner: held.social.owner };
    }
    const parentId = parentOfActor(held.identity.startedBy);
    const opener = turn.owner ?? (parentId === undefined ? undefined : entryOf(parentId)?.social.owner);
    return opener === undefined ? {} : { owner: { email: opener.email, ...opt("name", opener.name), since: now } };
};

// An authored title, a browser derivation, or a mid-turn rename all stand as written; a turn naming none is titled the
// way the browser would derive it. A held title keeps its source and action with it.
// A person who asks it for a turn takes part in it (people/participation.ts), whoever started it.
const socialOf = (held: PersistedAgent, turn: BeginTurn, entryOf: (id: string) => PersistedAgent | undefined, now: number): Social => {
    const social = { ...held.social, ...opt("title", held.social.title ?? openingTitle(turn, entryOf)), ...ownerOf(held, turn, entryOf, now) };
    const asker = personAsking(turn.startedBy, turn.owner);
    return asker === undefined ? social : (joinedEntry({ ...held, social }, asker, "prompt", now)?.social ?? social);
};

// A refusal that stood on the runner stands on nothing once the conversation is off it: its card offers Continue again,
// where it offered the move (the editor's wayOut.ts).
const offRunnerEnding = (ending: Ending): Ending => {
    if (ending.kind !== "failed" || !clearsOffRunner(ending.code)) {
        return ending;
    }
    const { code: _refused, repeats: _count, ...failed } = ending;
    return failed;
};

// A conversation's checkout taken off its runner: the one exception to placement latching (below), for a spawned child
// whose runner could not prepare its workspace, so nothing ran there (children.ts): its turns run here from then on, in
// the worktree its runner turns mirrored into. Undefined for one on no runner.
const offRunner = (entry: PersistedAgent): PersistedAgent | undefined => {
    if (entry.placement.kind !== "worktree" || entry.placement.runner === undefined) {
        return undefined;
    }
    const { runner: _left, leaving: _asked, ...placement } = entry.placement;
    return { ...entry, placement, ending: offRunnerEnding(entry.ending) };
};

// Books its own agent's ask to come off its runner, or drops it; undefined for one on no runner.
const leavingRunner = (entry: PersistedAgent, asked: LeavingRunner | undefined): PersistedAgent | undefined => {
    if (entry.placement.kind !== "worktree" || entry.placement.runner === undefined) {
        return undefined;
    }
    const { leaving: _before, ...placement } = entry.placement;
    return { ...entry, placement: { ...placement, ...opt("leaving", asked) } };
};

// What a conversation's first turn starts from. Placement latches with identity from here on: a later turn keeps its
// workspace or worktree, and its runner, whatever a stale request says; a runner implies a worktree, since a remote
// conversation is isolated by construction. So do the answers to the sandbox-wide defaults it opens with (a spawned
// child's to a spent allowance, a fork's hold from what it was cut from): a later turn's are never read, so an answer its
// owner gives or clears since stands.
const freshEntry = (turn: BeginTurn, entryOf: (id: string) => PersistedAgent | undefined, now: number): PersistedAgent => ({
    id: turn.conversationId,
    placement:
        turn.isolated || turn.runner !== undefined
            ? { kind: "worktree", branch: `agent/${turn.conversationId}`, ...opt("runner", turn.runner), repos: [] }
            : { kind: "main" },
    identity: {},
    profile: { provider: "claude", harness: "native" },
    ending: { kind: "interrupted" },
    postures: openingPostures(turn, entryOf),
    landing: {},
    social: { reactions: [] },
    totals: { costUsd: 0, inputTokens: 0, outputTokens: 0, turns: 0, toolUses: 0, subagents: 0 },
    createdAt: now,
    updatedAt: now,
});

// Marked by any turn sent here, not the opening one alone: a runner holds rows from before the mark.
const placedBy = (placement: PersistedAgent["placement"], turn: BeginTurn): PersistedAgent["placement"] =>
    turn.dispatched === true && placement.kind === "worktree" ? { ...placement, dispatched: true } : placement;

// The entry a turn opens: every record carried whole, since each outlives the turn that wrote it, except what a turn
// restates (identity it may still fill in, settings, title and owner). Its ending is the resting state for a turn that
// never reports back: only a daemon killed mid-turn ever sees it. Never archived: an archived conversation refuses the
// turn before this (refusesArchived), and a person reopens one at the door that carries their words (clearArchived).
const openedEntry = (
    existing: PersistedAgent | undefined,
    turn: BeginTurn,
    entryOf: (id: string) => PersistedAgent | undefined,
    now: number,
): PersistedAgent => {
    // A person's pick is spent by the turn that was routed past it; one made since is the next turn's (pick-entries.ts).
    const { pick: standing, ...stored } = existing ?? freshEntry(turn, entryOf, now);
    const { profile: before, pick } = openedOnPick({ profile: stored.profile, ...opt("pick", standing) }, turn);
    const held: PersistedAgent = { ...stored, profile: before, ...opt("pick", pick) };
    const identity: PersistedAgent["identity"] = {
        ...identityOf(held.identity, turn, entryOf, { born: existing === undefined, unrun: held.totals.turns === 0 }),
        ...peopleOfConversation(held, turn, entryOf),
        ...servicesOfConversation(held, turn, entryOf),
    };
    return {
        ...held,
        placement: placedBy(held.placement, turn),
        identity,
        profile: settingsOf(held.profile, turn.profile),
        typed: turn.typed,
        ...opt("awaited", turn.typed === undefined ? held.awaited : true),
        // What was told stands: an ending is told by its own turn. A turn of a conversation the sandbox never told
        // anything of starts it, so what this one comes to is news.
        news: held.news ?? {},
        // Retire the old binding before a new runtime can fail without minting a session of its own.
        sessionId: routingFor(held.profile, turn.profile).continues ? held.sessionId : undefined,
        ending: { kind: "interrupted" },
        social: socialOf({ ...held, identity }, turn, entryOf, now),
        // Born with it, never restated by a later turn: inherited from the words it carries, else its opening's.
        ...opt("seal", existing === undefined ? (inheritedSeal({ startedBy: turn.startedBy, fresh: turn.fresh, forkedFrom: turn.forkedFrom }, entryOf) ?? turn.seal) : held.seal),
        updatedAt: now,
    };
};

// The entry a scheduled send opens before any turn runs: everything a first turn's `begin` would write, from the same
// opening, so the turn that runs later finds its placement and owner decided, resting as idle rather than as a turn cut
// short, since none ran. An existing entry is left alone: a booking never restates a conversation.
const bookedEntry = (turn: BeginTurn, entryOf: (id: string) => PersistedAgent | undefined, now: number): PersistedAgent | undefined =>
    entryOf(turn.conversationId) === undefined ? { ...openedEntry(undefined, turn, entryOf, now), ending: { kind: "idle" } } : undefined;

// An archived conversation's standing, which the live probe never reads (it probes the board alone) and whose verdict
// it held only in memory: what was stamped as it was filed away, else, for a row archived before the stamp, the one
// fact its record keeps without git, whether a land of its ever went through. Work held unlanded, or landed then added
// to, reads as idle or landed there; only a probe could tell, and an archive of thousands is not worth one per restart.
const archivedStanding = (entry: PersistedAgent): LandStanding =>
    entry.archivedStanding ?? (isIsolated(entry) && entry.placement.repos.some((repo) => repo.landedTip !== undefined) ? "landed" : "idle");

// A conversation's land standing: none for a workspace one, the record's for an archived one, else the live probe's.
const standingOfEntry = (entry: PersistedAgent, standings: LandStandings): LandStanding =>
    entry.placement.kind === "main" ? "idle" : entry.archivedAt !== undefined ? archivedStanding(entry) : standings.of(entry.id);

// The entry as `setArchived` files it away, stamped with the standing just probed of what its branch now holds; cheap,
// since a probe re-reads git only for agents whose shas moved since the last one.
const filedAway = (entry: PersistedAgent, now: number, standings: LandStandings): PersistedAgent => ({
    ...entry,
    archivedAt: now,
    ...opt("archivedStanding", isIsolated(entry) ? standingOfEntry(entry, standings) : undefined),
});

// The registry's `standingOf`, over the fleet's own reader and the live probe.
const standingIn =
    (entryOf: (id: string) => PersistedAgent | undefined, standings: LandStandings): AgentsRegistry["standingOf"] =>
    (id) => {
        const entry = entryOf(id);
        return entry === undefined ? "idle" : standingOfEntry(entry, standings);
    };

// A reach with one stranded clone taken off it; undefined once nothing is left in it to say.
const withoutStranded = (reach: TurnReach, dir: string): TurnReach | undefined => {
    const { stranded, ...rest } = reach;
    const left = (stranded ?? []).filter((clone) => clone.dir !== dir);
    const next = { ...rest, ...opt("stranded", left.length > 0 ? left : undefined) };
    return Object.keys(next).length === 0 ? undefined : next;
};

// An entry rewritten by `change`, over the fleet's own reader and writer; nothing for one that is gone, or that the
// change leaves as it was.
const rewriteIn =
    (entryOf: (id: string) => PersistedAgent | undefined, replace: (entry: PersistedAgent) => void) =>
    (id: string, change: (entry: PersistedAgent) => PersistedAgent): void => {
        const entry = entryOf(id);
        const changed = entry === undefined ? undefined : change(entry);
        if (changed !== undefined && changed !== entry) {
            replace(changed);
        }
    };

// How the turn ended: its failure, the user's stop, or the clean ending that hands off to standing.ts, which a dismissal
// takes too. A settle with no turn under it (a land by hand) has none of those, so it reads clean: a person's press files
// the card as done.
const settledEnding = (before: Ending, flush: SettleFlush): Ending =>
    flush.failure === undefined ? (flush.stopped === "stopped" ? { kind: "stopped" } : { kind: "idle" }) : repeatedFailure(before, flush.failure, flush);

// The running count of turns filed with no price; absent while none was, so a row that never had one keeps its shape.
const unpricedTurnsOf = (before: number | undefined, unpriced: boolean): number | undefined => {
    const count = (before ?? 0) + (unpriced ? 1 : 0);
    return count > 0 ? count : undefined;
};

// The window's fill the entry keeps: this turn's reading under the session it ran in, else the last one while the
// session is still the one it measured. A session with no id has nothing to name its reading by, and keeps none. Beside it,
// what the turn ran on, which is where its prompt cache is: a turn the provider never answered and a settle with no turn
// under it (a land by hand) wrote no cache, so the one before stands.
const settledContext = (entry: PersistedAgent, flush: SettleFlush): PersistedAgent["context"] => {
    const session = flush.sessionId ?? entry.sessionId;
    if (session === undefined) {
        return undefined;
    }
    const kept = entry.context?.session === session ? entry.context : undefined;
    const { contextTokens, contextWindow } = flush.context;
    const fill = contextTokens !== undefined && contextWindow !== undefined ? { tokens: contextTokens, window: contextWindow } : kept;
    if (fill === undefined) {
        return undefined;
    }
    const ranOn = flush.ranTurn && flush.answeredAt !== undefined ? entry.profile : kept;
    return { tokens: fill.tokens, window: fill.window, session, ...opt("account", ranOn?.account), ...opt("model", ranOn?.model) };
};

// How the turn ended goes on the entry (settledEnding), unless the settle keeps the ending it had. The open work is
// dropped and re-added only as this settle says.
const settledEntry =(entry: PersistedAgent, flush: SettleFlush, now: number): PersistedAgent => {
    if (flush.stopped === "unsent") {
        return unsentEntry(entry, flush.before, now);
    }
    const { unfinished: _open, reach: _reach, context: _context, ...carried } = entry;
    return {
        ...carried,
        ...opt("sessionId", flush.sessionId ?? entry.sessionId),
        ...opt("context", settledContext(entry, flush)),
        ...opt("typed", entry.typed ?? (flush.steered === true ? "steered" : undefined)),
        ...opt("awaited", flush.steered === true ? true : entry.awaited),
        // The one field here that can be true even of a turn that ended perfectly cleanly.
        ...opt("unfinished", unfinishedOf(entry, flush, now)),
        // A turn that touched no code brings no proof, and the branch's last record stands.
        ...opt("proof", flush.proof ?? entry.proof),
        // The latest review wins, stamped with this settle; a turn that reported none leaves the one before standing.
        ...opt("review", flush.review === undefined ? entry.review : { at: now, ...flush.review }),
        // Replaced by every turn that ran, a turn whose work all stayed on its branch clearing it; a settle with no turn
        // (a manual land) leaves it standing.
        ...opt("reach", flush.ranTurn ? flush.reach : entry.reach),
        // Only the provider's answer moves it: a land, a conflict, a failure the sandbox records on its own leave the
        // card's "how long since it last worked" alone, which is what the reader times a cold cache by.
        ...opt("answeredAt", flush.answeredAt ?? entry.answeredAt),
        ending: flush.keepsEnding === true ? keptEnding(entry.ending) : settledEnding(entry.ending, flush),
        totals: {
            costUsd: entry.totals.costUsd + flush.usage.costUsd,
            inputTokens: entry.totals.inputTokens + flush.usage.inputTokens,
            outputTokens: entry.totals.outputTokens + flush.usage.outputTokens,
            // A manual land settles outside any turn and must not inflate `turns`.
            turns: entry.totals.turns + (flush.ranTurn ? 1 : 0),
            toolUses: entry.totals.toolUses + flush.usage.toolUses,
            subagents: entry.totals.subagents + flush.usage.subagents,
            // Turns whose spend was counted with no price: the cost above is a lower bound while any are (#74).
            ...opt("unpricedTurns", unpricedTurnsOf(entry.totals.unpricedTurns, flush.usage.unpriced === true)),
        },
        updatedAt: now,
    };
};

// The record with this much of its news told. An ending answers whoever waited for one: the person whose words it took,
// and everybody who asked to be told when it is done.
const toldEntry = (entry: PersistedAgent, news: NewsMarks): PersistedAgent => {
    if (news.finished === undefined || news.finished.turn === entry.news?.finished?.turn) {
        return { ...entry, news };
    }
    const { tellWhenDone: _told, ...social } = entry.social;
    return { ...entry, news, awaited: false, social };
};

// A spent allowance's hold, booking and move stand after a restart only where the entry kept the held turn itself
// (actor/limit-hold.ts), which the boot puts back on the conversation's actor (limit-hold.ts restoreLimitHolds); any
// other is memory of the process that made it, which a fresh daemon does not have. A kept hold the ending no longer
// matches (an older build ran a turn since, or it was archived) is taken off rather than read.
const restored = (entry: PersistedAgent): PersistedAgent => {
    if (restoredLimitHold(entry) !== undefined) {
        return entry;
    }
    const { limitHold: _stale, ...rest } = entry;
    return rest.ending.kind === "limited"
        ? { ...rest, ending: { kind: "limited", ...opt("failure", rest.ending.failure), ...opt("resetsAt", rest.ending.resetsAt), held: false } }
        : rest;
};

/** The archive for a reader that keeps a copy of it up (conversations/archived-cards.ts). */
export interface ArchiveSource extends Pick<ArchiveJournal, "version" | "since"> {
    readonly ids: () => Iterable<string>;
    // The conversation's card as the registry builds it, the same object for as long as it reads the same; undefined
    // for one that is not filed.
    readonly card: (id: string) => RosterCard | undefined;
    // The filed conversations whose card also reads what moves without a line in the journal (a turn on its way, a
    // subagent's record, an actor of its own at all): few, and looked at on every read.
    readonly restless: () => string[];
}

export interface AgentsRegistry {
    readonly init: () => Promise<void>;
    // Takes in the rows an arrival just wrote for `ids`, each read back as a boot reads it and replacing what this process
    // held for it; every other conversation keeps what this process holds of it, its limit hold included.
    readonly adopted: (ids: readonly string[]) => void;
    readonly ids: () => string[];
    // The board's roster, live agents only; archived ones are excluded here and from every broadcast.
    readonly list: () => RosterCard[];
    // The archive, newest first; read on demand, never broadcast.
    readonly listArchived: () => AgentSummary[];
    readonly archive: ArchiveSource;
    // How many conversations (live and archived) carry a seal, maintained in O(1) so seal-jail checks never project every summary.
    readonly sealedCount: () => number;
    readonly get: (id: string) => AgentSummary | undefined;
    // The persisted entry, including the per-repo bases diff and land need.
    readonly entry: (id: string) => PersistedAgent | undefined;
    // What a turn the daemon starts on it carries (agents-store.ts conversationProfile), for a layer below this one, which
    // may not import it.
    readonly profile: (id: string) => TurnProfile | undefined;
    // The entry once it exists: at once for one already there, else the moment it opens (a new conversation's record
    // opens a moment after its run starts), or undefined once `withinMs` passed without it.
    readonly entryOpened: (id: string, withinMs: number) => Promise<PersistedAgent | undefined>;
    // What of the conversation's work is outstanding against the workspace, as its card's status reads it beneath any
    // ending (land/standing.ts): `ready` or `conflict` while some is, `landed` or `idle` once none is. `idle` for a
    // workspace conversation, which has nothing of its own to land, and for one there is no entry for.
    readonly standingOf: (id: string) => LandStanding;
    // Writes what a worktree conversation's checkout is (its repos, each with the main-line base) and, only when given,
    // what it should carry (`composition`); callers that merely rewrite repos keep the opening turn's decision.
    // `parent`, once, on the opening compose of a spawned child cut from its parent's checkout (placement.parent).
    // `branches`, once too, on the opening compose of a conversation started from a branch (placement.branches).
    readonly recordWorktree: (id: string, repos: readonly RepoRecord[], composition?: Composition, parent?: string, branches?: readonly RepoBranch[]) => Promise<void>;
    // Strips a deleted repo out of every checkout, live and archived. Only the registry's half; conversations/registry/vanished/vanished-repos.ts
    // decides the rest.
    readonly dropRepos: (repos: readonly string[]) => Promise<string[]>;
    // Sets the title per the source ranking (AgentTitleSource): a rename always lands, an automatic source only moves
    // it up, or adds a reading its own words lacked. A rejected promotion still returns the entry's current summary,
    // not `undefined`. `reading` is what the naming pass read in the title; new words from any other source clear it.
    readonly setTitle: (id: string, title: string, source: AgentTitleSource, reading?: TitleReading) => Promise<AgentSummary | undefined>;
    // Records what the landed work did, as a commit subject; no ranking, the newest land simply describes the most
    // current claim. Broadcast so the Changes panel picks it up immediately.
    readonly setLandedSubject: (
        id: string,
        draft: { subject: string; note?: string; breaking?: string; testNote?: string; allows?: readonly string[] },
    ) => Promise<void>;
    // Publishes the live account of a landed message being drafted, as it changes; the wait is the one part of a land a
    // user watches. Runtime and broadcast only, never persisted; `undefined` withdraws it.
    readonly setLandedMessageDraft: (id: string, draft: LandedMessageDraft | undefined) => void;
    // Stamps one reader's own read marker (auth/scope/read-markers.ts); leaves `updatedAt` alone, since reading is not activity.
    readonly markSeen: (id: string, reader: Reader, now: number) => Promise<AgentSummary | undefined>;
    // Records (or clears, null) since when a composer holds unsent words for it; leaves `updatedAt` alone, since typing
    // into a composer is not the conversation doing something.
    readonly setUnsent: (id: string, at: number | null) => Promise<AgentSummary | undefined>;
    // Set/clear the autoLand override (null inherits the sandbox setting); read at turn completion, so a mid-turn flip
    // holds only this turn's work.
    readonly setAutoLand: (id: string, autoLand: boolean | null) => Promise<AgentSummary | undefined>;
    // Same grammar as `setAutoLand`, once for every ending: read by the resume pass after the turn has already
    // died, so arming it mid-unwind is the ordinary case, and a limit's press is often made on a card whose turn died
    // hours ago. Refuses an answer the ending does not allow rather than persisting one no pass would ever read. The
    // card's `next` is derived from the answer it now holds, so the write's own broadcast says what the pass will do.
    readonly setBreakPolicy: (id: string, ending: TurnBreak, policy: TurnBreakPolicy | null) => Promise<AgentSummary | undefined>;
    // Same grammar again, for whether its turns proceed without asking (agent/run/decide/proceed.ts): read as each turn
    // is planned, so a flip mid-turn holds from the next one, for its subagents too where they have no answer of their own.
    readonly setProceed: (id: string, proceed: boolean | null) => Promise<AgentSummary | undefined>;
    // Puts an AI account (`provider:account`) on the list its turns and its subagents' keep off, or takes it off
    // (access/avoided-accounts.ts): read as each turn is placed, so it holds from the next one.
    readonly setAvoidAccount: (id: string, account: string, avoid: boolean) => Promise<AgentSummary | undefined>;
    // Points the conversation at another account of the provider it runs on: the one write that moves who pays
    // (switchAccount). The session goes with the caller's say, separately (`session-cleared`). Leaves `updatedAt` alone.
    // `limit` re-times a spent-allowance ending to the new account's reopen (absent: it reads unspent), so the card states
    // the reset of the account it now waits on.
    // `pin` is a person's pick (switch-account.ts): the conversation stays there while its cache is cold. A move without
    // one lifts any pin on another account (agents-store.ts profileOn).
    readonly switchAccount: (
        id: string,
        account: string,
        limit?: { readonly resetsAt?: number },
        pin?: { readonly at: number },
    ) => Promise<AgentSummary | undefined>;
    // Records what a person picked for its next turn, standing until one begins (standing-pick.ts); a second pick
    // replaces the first. What the last turn ran on, and `updatedAt`, stay.
    readonly pick: (id: string, pick: AgentPick, now: number) => Promise<AgentSummary | undefined>;
    // Puts the conversation on another role, as a person picked it on a card (needs/kinds/grant-need.ts): what its
    // next wake wears (agents-store.ts conversationProfile) and what its panes' role pill follows. Leaves `updatedAt`
    // alone.
    readonly wearRole: (id: string, role: string) => Promise<AgentSummary | undefined>;
    // Moves every conversation running on account `from` to `to`, the survivor a superseded account merged into
    // (account-identity.ts). One write; answers how many moved. Leaves `updatedAt` and every session alone: it is the same
    // person's seat.
    readonly repointAccount: (from: string, to: string) => Promise<number>;
    // Stamps a collaborator's ask to land; leaves `updatedAt` alone. Re-asking re-stamps rather than queuing; the land
    // or discard that answers it clears the ask.
    readonly requestLand: (id: string, by: { email: string; name?: string | undefined }, at: number) => Promise<AgentSummary | undefined>;
    // Makes a member answerable for the conversation; who may is the route's decision (conversations/ownership.ts). Leaves
    // `updatedAt` alone: changing hands is not the conversation doing something.
    readonly assign: (id: string, to: { email: string; name?: string }, at: number) => Promise<AgentSummary | undefined>;
    // Rewrites one conversation's seal (conversations/seal/): absent makes it shared. Its own writers decide who may.
    readonly setSeal: (id: string, seal: Seal | undefined) => Promise<AgentSummary | undefined>;
    // Rewrites what its last turn's closing said it left undone, and how a person answered it (conversations/left-open/):
    // `change` answers both from the ones held, the same ones to write nothing. Leaves `updatedAt` alone: reading a
    // closing, or a person setting an item aside, is not the conversation doing something.
    readonly amendLeftOpen: (id: string, change: (held: LeftOpenHeld) => LeftOpenHeld) => Promise<AgentSummary | undefined>;
    // Whether the list it holds is one a person has written since and no closing has been read after: kept off the card and
    // the chat meanwhile. Runtime only: after a restart nothing is being read.
    readonly setLeftOpenStale: (id: string, stale: boolean) => void;
    // Takes a conversation off the runner it was placed on, for one whose turn could not start there (offRunner).
    readonly placeHere: (id: string) => Promise<AgentSummary | undefined>;
    // Books its own agent's ask to come off its runner once its turn ends (loops/asked-move.ts), or drops it.
    readonly askOffRunner: (id: string, asked: LeavingRunner | undefined) => Promise<AgentSummary | undefined>;
    // Adds or takes back one person's mark. `on` is the intent, not a flip, so a retried request settles where the
    // first one did. Leaves `updatedAt` alone: somebody reacting is not the conversation doing something.
    readonly react: (id: string, emoji: string, by: { email: string; name?: string | undefined }, on: boolean, at: number) => Promise<AgentSummary | undefined>;
    // Counts a person among those who took part (people/participation.ts), and sets one person's answer to how much of its
    // news reaches them (null clears it). Neither writes when nothing changes; both leave `updatedAt` alone.
    readonly join: (id: string, person: Person, via: Participation, at: number) => Promise<AgentSummary | undefined>;
    readonly setNotify: (id: string, email: string, level: NotifyLevel | null, at: number) => Promise<AgentSummary | undefined>;
    /** Whether this person is told of its next ending, once (push/pace/pace.ts). */
    readonly setTellWhenDone: (id: string, email: string, on: boolean) => Promise<AgentSummary | undefined>;
    // Stamps one reader's marker on every card they are shown at once (`shown`, archived ones included; absent is every
    // card), the board's one escape hatch for unread badges.
    readonly markAllSeen: (reader: Reader, now: number, shown?: (entry: PersistedAgent) => boolean) => Promise<void>;
    // Persists a land's outcome (advanced landedTips, diffstat, conflict report) as one write, so the report cannot
    // drift from the tips it belongs to; an outcome with no conflicts clears the stored one.
    readonly recordLanded: (id: string, outcome: LandOutcome) => Promise<void>;
    // Keeps a land that broke (rather than refused) on the card until a land runs to a verdict, which `recordLanded`
    // clears it on: unlike a turn's failure, the next turn does not, since the work stays stuck on its branch whatever
    // runs after it (AgentSummary.landFailure).
    // `check`: the end-of-turn check that measures held work broke rather than a land, which never replaces a land's own
    // failure and which the next check that reads the books clears (clearCheckFailure).
    readonly recordLandFailure: (id: string, failure: { readonly reason: string; readonly code?: string; readonly check?: boolean }) => Promise<void>;
    // Clears a failure the end-of-turn check left, once a later check read the books: a passing index.lock is not a
    // broken land, and saying so until somebody landed by hand was wrong. A land's own failure stays.
    readonly clearCheckFailure: (id: string) => Promise<void>;
    // What became of its last land in the folder on the owner's computer (land/project-delivery.ts), replacing what the
    // record said of it before: a delivery speaks for one land, so the next land that moves the tips clears it
    // (recordLanded), and only this writes one.
    readonly recordDelivery: (id: string, delivery: LandingDelivery) => Promise<void>;
    // Keeps what its own Undo took back out of the main tree, with its repos' rows as that left them, or clears it once it is
    // put back (land/undo/undo.ts). A later land that moves the tips clears it too (recordLanded).
    readonly recordUndone: (id: string, repos: readonly RepoRecord[], undone: Undone | undefined) => Promise<void>;
    // Files one of a home conversation's lands as committed, keeping the newest HOME_COMMITS_KEPT (AgentSummary.commits).
    readonly recordHomeCommit: (id: string, commit: HomeCommit) => Promise<void>;
    // Takes a clone of its own off the card's reach once it was folded in or made a workspace repo (land/nested-clone.ts):
    // what it named is no longer stranded. The rest of the reach stands.
    readonly forgetStranded: (id: string, dir: string) => Promise<void>;
    // Marks (or, undefined, clears) that a long-lived conversation's next turn opens a fresh session, and why (long-lived/session-rollover.ts).
    // Leaves `updatedAt` alone: a person asking for a fresh start is not the conversation doing something.
    readonly setFreshPending: (id: string, why: PersistedAgent["freshPending"]) => Promise<AgentSummary | undefined>;
    // Rewrites what a land still owes once the daemon is back (land-marks.ts); written at once, never broadcast.
    readonly amendLandMarks: (id: string, change: (marks: LandMarks) => LandMarks) => Promise<void>;
    // Somebody about to take changes out of the main tree by hand (a discard in the Changes panel), for the presence
    // probe to name if landed work goes with them (landed-presence.ts).
    readonly noteRemover: (remover: Remover) => void;
    // Records once that a landing is fully absorbed, instead of re-deriving it from git on every scan; the (landedHead,
    // landedTip) pair guards it. No broadcast: nothing visible changes.
    readonly markLandingAbsorbed: (id: string, repo: string, landedHead: string, landedTip: string, size: number) => Promise<void>;
    // Re-derives every live agent's land standing and publishes if any moved; called wherever the answer could have
    // changed outside the daemon. Once a feed is watched, free when nothing moved: no git runs at all.
    readonly refreshStandings: () => Promise<void>;
    // Reads the auto-approve marks again (auto-approve-marks.ts) and publishes the cards they moved, so a write that put
    // one on can answer with the cards as they read after it.
    readonly reloadMarks: () => Promise<void>;
    // What can move a standing from outside the registry: a ref, or a file in a main checkout. Once given, a refresh
    // re-reads git only after the feed reported something the last probe read or an agent's own landing record changed;
    // until then, always.
    readonly watchStandings: (changes: (changed: (what: StandingChange) => void) => () => void) => () => void;
    // Stamps/clears the archive marker; the caller must have already retired or restored the checkout
    // (conversations/archive.ts owns that order).
    readonly setArchived: (ids: readonly string[], now: number) => Promise<void>;
    readonly clearArchived: (ids: readonly string[]) => Promise<void>;
    // Delivers an immediate snapshot on subscribe, tagged with the revision it was taken at, so a fresh connection
    // paints without waiting. A listener asking for `changes` is handed a send only progress raised as just the cards
    // that moved since the send before; every other send, and every send to any other listener, is the whole roster.
    readonly subscribe: (listener: RosterListener, frames?: RosterFrames) => () => void;
    // Told that a card may have moved, handed none of them (projection/roster-sends.ts): for what reads the roster in its
    // own time. `progressed` when only a running turn's frame moved one. Answers the unsubscribe.
    readonly onMoved: (listener: (progressed: boolean) => void) => () => void;
    // Records what of these conversations' news was told (news/news-marks.ts), in one write, and sends the cards carrying
    // it. Leaves `updatedAt` alone: telling somebody is not the conversation doing something.
    readonly markTold: (told: ReadonlyMap<string, NewsMarks>) => Promise<void>;
    // Bumped on every broadcast, so a browser reconciling this stream against its own GET and optimistic writes can
    // tell which snapshot is newer. Resets to 0 on reboot; a fresh connection adopts the first roster it sees.
    readonly revision: () => number;
}

// The fleet's two halves over one entry list: the registry that persists and projects it, and the actors that run each
// conversation's lifecycle, writing through the registry's books, which nothing else can reach.
export interface Fleet {
    readonly agents: AgentsRegistry;
    readonly conversations: ConversationActors;
}

// What the fleet writes through: its entries and the turn each has in flight, in one database whose transaction makes a
// turn's opening entry and its journal row one write, and the directory a conversation that leaves takes with it.
export interface FleetStore {
    readonly agents: AgentsStore;
    readonly journal: TurnJournalRows;
    readonly transaction: <T>(work: () => T) => T;
    // Once every write made before it is on disk (store/conversations-db.ts).
    readonly flushed: () => Promise<void>;
    readonly units: Pick<ConversationUnits, "remove">;
}

// Milliseconds between two sends of the roster, however many changes land between them.
export const ROSTER_WINDOW_MS = 100;

// How long a change the feed reports waits before a refusing card is re-probed: long enough for a commit's burst of
// ref and file events to arrive as one, short enough that the card moves while the person is still looking.
export const REFUSAL_RECHECK_MS = 1_000;

// A reading as a card names it: an agent by its title too, read off the record, archived ones included.
const presenceOnCard = (
    presence: LandedPresence | undefined,
    entryOf: (id: string) => PersistedAgent | undefined,
): AgentSummary["landedPresence"] => {
    if (presence === undefined) {
        return undefined;
    }
    const { removedBy, ...counts } = presence;
    if (removedBy?.kind !== "agent") {
        return presence;
    }
    return { ...counts, removedBy: { ...removedBy, ...opt("title", entryOf(removedBy.id)?.social.title?.text) } };
};

// The entry with what its last turn left open, and what was answered of it, as `change` has them; undefined when it leaves both.
const withLeftOpen = ({ leftOpen, leftOpenAnswered, ...rest }: PersistedAgent, change: (held: LeftOpenHeld) => LeftOpenHeld): PersistedAgent | undefined => {
    const next = change({ leftOpen, leftOpenAnswered });
    return next.leftOpen === leftOpen && next.leftOpenAnswered === leftOpenAnswered
        ? undefined
        : { ...rest, ...opt("leftOpen", next.leftOpen), ...opt("leftOpenAnswered", next.leftOpenAnswered) };
};

// The entry with a land asked for by `by`, who joins the conversation by asking.
const landAsked = (entry: PersistedAgent, by: { email: string; name?: string | undefined }, at: number): PersistedAgent => {
    const asked = { ...entry, social: { ...entry.social, landRequested: { email: by.email, ...opt("name", by.name), at } } };
    return joinedEntry(asked, by, "land", at) ?? asked;
};

// One override of a sandbox-wide default set, or cleared with null: absent is the only state that means inherit, so a
// conversation never holds a frozen copy of a default it has quietly stopped following. The others carry through.
const withPosture = (entry: PersistedAgent, key: keyof Postures, value: Postures[keyof Postures] | null): PersistedAgent => {
    const { [key]: _cleared, ...held } = entry.postures;
    return { ...entry, postures: (value === null ? held : { ...held, [key]: value }) as Postures };
};

// The entry with one AI account on the list it keeps off, or taken off it; an emptied list is no answer at all.
const avoidingEntry = (entry: PersistedAgent, account: string, avoid: boolean): PersistedAgent => {
    const others = (entry.postures.avoidAccounts ?? []).filter((key) => key !== account);
    const next = avoid ? [...others, account] : others;
    return withPosture(entry, "avoidAccounts", next.length === 0 ? null : next);
};

// The entry with a land that broke on it, or undefined where nothing is to be kept. A land's own failure outranks a
// check's: the check says less, and its success must not clear what a land said.
const withLandFailure = (entry: PersistedAgent, failure: Parameters<AgentsRegistry["recordLandFailure"]>[1]): PersistedAgent | undefined => {
    const standing = entry.landing.failure;
    if (!isIsolated(entry) || (failure.check === true && standing !== undefined && standing.check !== true)) {
        return undefined;
    }
    const kept = { reason: failure.reason, ...opt("code", failure.code), at: Date.now(), ...(failure.check === true ? { check: true } : {}) };
    return { ...entry, landing: { ...entry.landing, failure: kept } };
};

// The entry with the end-of-turn check's failure off it, or undefined where it holds none.
const withoutCheckFailure = (entry: PersistedAgent): PersistedAgent | undefined => {
    const { failure, ...landing } = entry.landing;
    return isIsolated(entry) && failure?.check === true ? { ...entry, landing } : undefined;
};

// The registry's writes (`wrote`): each entry owed to the next persist, and whoever waits for one not opened yet
// (AgentsRegistry.entryOpened) told the moment a write opens it.
const entryWrites = (entryOf: (id: string) => PersistedAgent | undefined, dirty: Set<string>) => {
    const opening = new Map<string, Set<(entry: PersistedAgent) => void>>();
    const wrote = (written: readonly PersistedAgent[]): void => {
        for (const entry of written) {
            dirty.add(entry.id);
            const waiting = opening.size === 0 ? undefined : opening.get(entry.id);
            opening.delete(entry.id);
            for (const tell of waiting ?? []) {
                tell(entry);
            }
        }
    };
    const entryOpened: AgentsRegistry["entryOpened"] = async (id, withinMs) => {
        const known = entryOf(id);
        if (known !== undefined) {
            return known;
        }
        const { promise, resolve } = Promise.withResolvers<PersistedAgent | undefined>();
        const waiting = opening.get(id) ?? new Set();
        opening.set(id, waiting.add(resolve));
        const deadline = setTimeout(() => resolve(undefined), withinMs);
        deadline.unref();
        try {
            return await promise;
        } finally {
            clearTimeout(deadline);
            waiting.delete(resolve);
            if (waiting.size === 0 && opening.get(id) === waiting) {
                opening.delete(id);
            }
        }
    };
    return { wrote, entryOpened };
};

export const createFleet = (
    store: FleetStore,
    standings: LandStandings,
    presences: LandedPresences,
    {
        rosterWindowMs = ROSTER_WINDOW_MS,
        refusalRecheckMs = REFUSAL_RECHECK_MS,
        settings,
        marks: marksSource,
    }: { readonly rosterWindowMs?: number; readonly refusalRecheckMs?: number; readonly settings?: WallAnswersSource; readonly marks?: AutoApproveSource } = {},
): Fleet => {
    // Moves with the sandbox's answers, which `summaryOf` reads outside the entry and actor state.
    let answersVersion = 0;

    // Per-card memo of `summaryOf(entry)` keyed by conversation id. Every input `summaryOf` reads is either
    // checked directly by reference/value here or gated by the version above. Cards whose `press`/`chat`
    // depend on wall-clock time or an active provider outage hold (`state?.resume.held !== undefined`) bypass the
    // cache so time-sensitive fields (`nextAt`, `restsUntil`, provider outage backoff) stay exact.
    interface SummaryCache {
        readonly entry: PersistedAgent;
        readonly state: ConversationState | undefined;
        readonly standing: LandStanding;
        readonly conflictCauses: readonly LandConflictReason[];
        readonly presence: LandedPresence | undefined;
        readonly removerTitle: string | undefined;
        readonly draft: LandedMessageDraft | undefined;
        readonly stale: boolean;
        readonly coming: boolean;
        readonly subRunning: number;
        readonly subTotal: number;
        readonly answersVersion: number;
        readonly mark: AutoApproveMark;
        readonly summary: AgentSummary;
    }
    const summaryCache = new Map<string, SummaryCache>();
    const filed = archiveJournal();

    const EMPTY_CONFLICT_CAUSES: readonly LandConflictReason[] = [];
    const sameCauses = (left: readonly LandConflictReason[], right: readonly LandConflictReason[]): boolean =>
        left === right || (left.length === right.length && left.every((cause, index) => cause === right[index]));

    // The answers each card's `next` is derived by: its own, else the sandbox's, followed as Settings changes them.
    const answers = wallAnswersFollower(settings);
    const marks = autoApproveMarks(
        marksSource,
        (id) => entryOf(id),
        () => {
            filed.allMoved();
            broadcast();
        },
    );
    // A mark reaches down from whoever started a conversation, so one whose starter reads otherwise than it did can move
    // the mark of any below it, the filed ones too.
    const starterMoved = (previous: PersistedAgent | undefined, next: PersistedAgent | undefined): void => {
        if (marks.any() && supervisorOf(previous?.identity ?? {}) !== supervisorOf(next?.identity ?? {})) {
            filed.allMoved();
        }
    };
    // Insertion-ordered by last write (oldest first, newest last), matching the array order it replaced: O(1) lookup,
    // replace and dirty flush without copying all archived conversations or rebuilding the index map on every write.
    // `boardIds` tracks only non-archived ids in the same order so `list`, `refusing` and standing probes never scan
    // thousands of archived conversations.
    const entries = new Map<string, PersistedAgent>();
    const boardIds = new Set<string>();
    const archivedIds = new Set<string>();
    let sealedTotal = 0;
    const putEntry = (next: PersistedAgent): void => {
        const previous = entries.get(next.id);
        if (previous?.seal !== undefined) {
            sealedTotal -= 1;
        }
        if (next.seal !== undefined) {
            sealedTotal += 1;
        }
        entries.delete(next.id);
        entries.set(next.id, next);
        boardIds.delete(next.id);
        const wasArchived = archivedIds.delete(next.id);
        (next.archivedAt === undefined ? boardIds : archivedIds).add(next.id);
        if (wasArchived || next.archivedAt !== undefined) {
            filed.moved(next.id);
        }
        summaryCache.delete(next.id);
        starterMoved(previous, next);
    };
    const deleteEntry = (id: string): void => {
        const previous = entries.get(id);
        if (previous?.seal !== undefined) {
            sealedTotal -= 1;
        }
        entries.delete(id);
        boardIds.delete(id);
        if (archivedIds.delete(id)) {
            filed.moved(id);
        }
        summaryCache.delete(id);
        starterMoved(previous, undefined);
    };
    const boardEntries = (): PersistedAgent[] => {
        const result: PersistedAgent[] = [];
        for (const id of boardIds) {
            const entry = entries.get(id);
            if (entry !== undefined) {
                result.push(entry);
            }
        }
        return result;
    };
    // Entries changed since the last write, and the journal row of each turn opened since, which goes down with its
    // opening entry; both drained only once the write commits, so a failed one is retried by the next.
    const dirty = new Set<string>();
    const journalled = new Map<string, JournalledTurn>();
    const openings = keptOpenings(store.agents);
    // Live account of each agent's commit message being drafted: drafting starts after the landing turn has ended, and a
    // finished report stays until the next land replaces it.
    const messageDrafts = new Map<string, LandedMessageDraft>();
    const staleLeftOpen = new Set<string>();
    // The roster's listeners and revision line; reads the projection below, built once the actors are.
    const sends = rosterSends({ list: () => list(), cardsOf: (ids) => cardsOf(ids) }, rosterWindowMs);
    const { broadcast } = sends;

    const entryOf = (id: string): PersistedAgent | undefined => entries.get(id);

    const { wrote, entryOpened } = entryWrites(entryOf, dirty);
    const replace = (entry: PersistedAgent): PersistedAgent => {
        const next = withHomeTitle(entry);
        putEntry(next);
        wrote([next]);
        return next;
    };
    const rewrite = rewriteIn(entryOf, replace);
    const replaceMany = (changed: readonly PersistedAgent[]): void => {
        const next = changed.map(withHomeTitle);
        for (const entry of next) {
            putEntry(entry);
        }
        wrote(next);
    };

    // Every entry changed since the last write and every journal row owed with them, one transaction. Synchronous
    // underneath, so writes land in the order they were asked for; async only so a caller can await it like any write.
    // On disk only once `store.flushed` says so: whoever changes the registry and waits for it (every asynchronous change
    // below) waits for that too, after the board is told, which waits for no disk.
    const persist = async (): Promise<void> => {
        if (dirty.size === 0 && journalled.size === 0 && !openings.owing()) {
            return;
        }
        const changed: PersistedAgent[] = [];
        for (const id of dirty) {
            const entry = entries.get(id);
            if (entry !== undefined) {
                changed.push(entry);
            }
        }
        const rows = [...journalled];
        store.transaction(() => {
            store.agents.save(changed);
            openings.write();
            for (const [, turn] of rows) {
                store.journal.putTurn(turn);
            }
        });
        dirty.clear();
        openings.written();
        journalled.clear();
    };

    // The one place the title-rank comparison is applied, so every caller agrees on who may rename what. A rename
    // always lands, even a second one; anything else must strictly outrank what's there, or only add its reading.
    const promoteTitle = (id: string, title: string | undefined, source: AgentTitleSource, reading: TitleReading = {}): boolean => {
        const entry = entryOf(id);
        const clean = title === undefined ? undefined : sanitizeTitle(title);
        if (entry === undefined || clean === undefined) {
            return false;
        }
        if (entry.identity.home === true && source !== "user") {
            return false;
        }
        const held = entry.social.title;
        if (source !== "user" && !automaticMayWrite(held, clean, source, reading)) {
            return false;
        }
        const next = titleOver(held, clean, source, reading);
        if (isDeepStrictEqual(held, next)) {
            return false;
        }
        replace({ ...entry, social: { ...entry.social, title: next } });
        return true;
    };

    // Whether a refresh must re-read git: stale on the watched feed, on a probe that failed, at start, and past
    // STANDINGS_MAX_MS, so a ref event the feed missed moves a standing late instead of never. `watched` says a feed
    // exists at all, without which nothing could keep a reading fresh honestly.
    let watched = false;
    const probed = freshness({ maxAgeMs: STANDINGS_MAX_MS });
    // The live agents' landing inputs as the last probe saw them, and whether it read files (readsMainFiles).
    let probedInputs = ``;
    let probedFiles = true;

    // Two best-effort readings (landed presence, then standing) that must never throw: a settle waits on this.
    // `allSettled`, so a failing half costs only its own reading. Chained, since a refused Land again is a conflict only
    // while the landed work it would put back is still missing (standing.ts awayRefused).
    const probeFleet = async (): Promise<boolean> => {
        const live = boardEntries().filter(isIsolated);
        probed.taken();
        probedInputs = landingInputs(live);
        probedFiles = readsMainFiles(live);
        // Who worked in the main tree since the last probe, read before this one moves the mark.
        const writers = mainTreeWriters([...entries.values()], conversations, probedAt);
        probedAt = Date.now();
        const [presence] = await Promise.allSettled([presences.refresh(live, writers)]);
        // One archived while the probe read it: its card shows what was just read of its landed work too.
        for (const { id } of live) {
            if (archivedIds.has(id)) {
                filed.moved(id);
            }
        }
        const [standing] = await Promise.allSettled([standings.refresh(live, (id) => presences.of(id) !== undefined)]);
        const probes = [standing, presence];
        if (probes.some((probe) => probe.status === "rejected")) {
            probed.changed();
        }
        // Who the probe named, onto each record it read, so a restart still says who took the work out.
        const renamed = renamedRemovers(live, entryOf, presences);
        for (const entry of renamed) {
            replace(entry);
        }
        if (renamed.length > 0) {
            void persist();
        }
        return probes.some((probe) => probe.status === "fulfilled" && probe.value);
    };
    // When the probe before this one ran: a main-tree conversation that did something since is a candidate remover.
    let probedAt = 0;
    // One probe at a time, shared: a caller arriving mid-probe may be asking after a change that probe began too early
    // to see (a land's moved tips), so one more follows it, shared in turn by everyone who asked meanwhile.
    let probing: Promise<boolean> | undefined;
    let following: Promise<boolean> | undefined;
    const reprobe = (): Promise<boolean> => {
        if (probing === undefined) {
            // Named for the git it runs: a standings probe reads every live agent's branch against main. Kept inside the
            // entry that asked first (`bg ref-watch › agents.standings`), which says what keeps re-probing.
            probing = withGitCallerPart("agents.standings", probeFleet).finally(() => {
                probing = undefined;
            });
            return probing;
        }
        const again = (): Promise<boolean> => {
            following = undefined;
            return reprobe();
        };
        following ??= probing.then(again, again);
        return following;
    };

    const refreshStandings = async (): Promise<void> => {
        const live = boardEntries().filter(isIsolated);
        if (watched && probed.fresh() && landingInputs(live) === probedInputs) {
            // Fresh counts from the start of the probe under way, which nothing has moved since: its answer is this
            // caller's, and the standings it is replacing may be from before the change it was started for.
            await probing;
            return;
        }
        if (await reprobe()) {
            broadcast();
        }
    };

    // A refused land is the one standing a person is busy clearing (committing the edits in its way, a version commit
    // absorbing another agent's land), and the feed marking it stale is not enough for that: only a roster read
    // re-derives, and a board left open never makes one, so the card went on asking for edits already gone. While any
    // live card holds a refusal, a reported change is re-probed and published by itself, at most once a window; a
    // change arriving mid-probe is the follow-up `reprobe` already chains. An ordinary board pays nothing.
    let rechecking: ReturnType<typeof setTimeout> | undefined;
    const refusing = (): boolean =>
        boardEntries().some((entry) => isIsolated(entry) && (entry.landing.conflicts?.length ?? 0) > 0);
    const recheckRefusals = (): void => {
        if (rechecking !== undefined || !refusing()) {
            return;
        }
        rechecking = setTimeout(() => {
            rechecking = undefined;
            // reprobe never throws; a broadcast that does leaves the next change to carry the standings.
            refreshStandings().catch(() => undefined);
        }, refusalRecheckMs);
    };

    const books: ConversationBooks = {
        entry: entryOf,
        picked: (held) => pickedRouting(entryOf(held.input.conversationId), held),
        // The turn's journal row rides with the entry that opens it, so neither is ever written without the other.
        open: (turn, now, inFlight) => {
            replace(openedEntry(entryOf(turn.conversationId), turn, entryOf, now));
            openings.opened(turn.conversationId);
            if (inFlight !== undefined) {
                journalled.set(turn.conversationId, inFlight);
            }
        },
        book: (turn, now) => {
            const booked = bookedEntry(turn, entryOf, now);
            if (booked !== undefined) {
                replace(booked);
                openings.opened(turn.conversationId);
            }
        },
        keepOpening: (turn, now) => {
            const opening = bookedEntry(turn, entryOf, now);
            if (opening !== undefined) {
                openings.keep(withHomeTitle(opening));
            }
        },
        dropOpening: openings.drop,
        settle: (id, flush, now) => rewrite(id, (entry) => settledEntry(entry, flush, now)),
        // The daemon's own sentence about a resume that never came; the original failure's classification goes with it.
        abandon: (id, failure, now) => rewrite(id, (entry) => ({ ...entry, ending: { kind: "failed", ...opt("failure", failure), own: true }, updatedAt: now })),
        stopped: (id, now) => rewrite(id, (entry) => ({ ...entry, ending: { kind: "stopped" }, updatedAt: now })),
        turnedAway: (id, over) => rewrite(id, (entry) => turnedAwayEntry(entry, over)),
        withdrawRefusal: (id, holds) => rewrite(id, (entry) => withdrawnEntry(entry, holds)),
        // Written through at once, not only at the settle: a daemon killed mid-turn otherwise loses the only key into the
        // provider's session store. Fire-and-forget.
        bindSession: (id, sessionId, account) => {
            const entry = entryOf(id);
            const binding = sessionBinding(entry, { sessionId, ...opt("account", account) });
            if (entry !== undefined && binding !== undefined) {
                replace({ ...entry, sessionId: binding.sessionId, profile: binding.account === undefined ? entry.profile : profileOn(entry.profile, binding.account) });
                void persist();
            }
        },
        dropSession: (id) => rewrite(id, ({ sessionId: _dropped, ...carried }) => carried),
        planTitle: (id, text) => {
            if (promoteTitle(id, planParts(text).title, "plan")) {
                void persist();
            }
        },
        // Filed so the next turn's plan can restate what a compaction summarized away; once per turn however often it
        // compacts. Fire-and-forget, no broadcast.
        compacted: (id) => {
            const entry = entryOf(id);
            if (entry !== undefined && entry.compactedTurn !== entry.totals.turns) {
                replace({ ...entry, compactedTurn: entry.totals.turns });
                void persist();
            }
        },
        queue: (id, queue) => {
            const entry = entryOf(id);
            if (entry === undefined) {
                openings.queue(id, queue);
                return;
            }
            // One nothing ever waited in is no queue, as an entry nothing was queued on has none.
            const { queue: _was, ...rest } = entry;
            replace(queue.revision === 0 ? rest : { ...rest, queue });
        },
        hold: (id, hold) => {
            const entry = entryOf(id);
            if (entry !== undefined) {
                const { limitHold: _was, ...rest } = entry;
                replace(hold === undefined ? rest : { ...rest, limitHold: hold });
            }
        },
        // The begun run's row as it changes: still waiting on the write that opens the turn, it goes with that write;
        // otherwise it is written now, on its own, since a turn in flight must not wait on anything else's write.
        journal: async (id, turn) => {
            if (journalled.has(id)) {
                journalled.set(id, turn);
                return;
            }
            store.journal.putTurn(turn);
        },
        stageJournal: (id, turn) => void journalled.set(id, turn),
        unjournal: async (id) => {
            if (!journalled.delete(id)) {
                store.journal.deleteTurn(id);
            }
        },
        persist,
        flushed: store.flushed,
        reprobe,
        broadcast,
        progress: sends.progress,
        // The actors' own half, watch timers included, went first, in dispose. Rows before the directories, on disk too: a
        // directory left behind by a failed removal is one the boot sweep finds unowned.
        remove: async (ids) => {
            for (const id of ids) {
                deleteEntry(id);
                messageDrafts.delete(id);
                staleLeftOpen.delete(id);
                dirty.delete(id);
                journalled.delete(id);
                openings.opened(id);
            }
            standings.forget(ids);
            presences.forget(ids);
            store.agents.remove(ids);
            await store.flushed();
            await store.units.remove(ids);
            broadcast();
        },
    };
    const conversations = createConversationActors(books);

    // What the checkout has landed and how that stands: the base it sits on, the drafted message and its live account,
    // the diffstat, and whether what landed is still in the tree. Worktree conversations only.
    const landingClause = (
        entry: PersistedAgent,
        status: AgentStatus,
        conflictCauses: readonly LandConflictReason[],
        presence: LandedPresence | undefined,
        draft: LandedMessageDraft | undefined,
    ) => {
        if (entry.placement.kind === "main") {
            return {};
        }
        const { repos } = entry.placement;
        const base = (repos.find((repo) => repo.repo === "root") ?? repos[0])?.base.slice(0, 7);
        return {
            ...opt("base", base),
            // Rides beside the attention flag, from the same live probe: the flag says a press is owed, this says whose.
            ...opt("conflictCauses", status === "conflict" && conflictCauses.length > 0 ? [...conflictCauses] : undefined),
            // Live account of the commit message being drafted; kept until the next land replaces it.
            ...opt("landedMessageDraft", draft),
            // The finished sentence itself, the moment it exists, for the Changes panel's 'From' chip.
            ...opt("landedMessage", entry.landing.message),
            ...opt("diff", countsOf(entry.landing.diff)),
            ...opt("modules", rankedModules(entry.landing.diff?.modules)),
            // Present only when some of what this agent landed is no longer in the tree; absence says nothing.
            ...opt("landedPresence", presenceOnCard(presence, entryOf)),
            ...opt("undoable", undoable(entry, presence) || undefined),
            // Stands until a land runs to a verdict, whatever turns run meanwhile.
            ...opt("landFailure", entry.landing.failure === undefined ? undefined : landFailureOnCard(entry.landing.failure)),
            // What its last land did in the owner's folder, on a project sandbox.
            ...opt("delivery", entry.landing.delivery),
        };
    };

    const summaryOf = (entry: PersistedAgent): AgentSummary => {
        const state = conversations.state(entry.id);
        const standing = standingOfEntry(entry, standings);
        const conflictCauses = standing === "conflict" ? standings.causesOf(entry.id) : EMPTY_CONFLICT_CAUSES;
        const presence = entry.placement.kind === "main" ? undefined : presences.of(entry.id);
        const removerTitle = presence?.removedBy?.kind === "agent" ? entryOf(presence.removedBy.id)?.social.title?.text : undefined;
        const draft = entry.placement.kind === "main" ? undefined : messageDrafts.get(entry.id);
        const stale = staleLeftOpen.has(entry.id);
        const coming = turnComing(conversations, entry.id);
        const subagents = subagentCountsOf(conversations, entry.id);
        const mark = marks.of(entry);
        const cacheable = state?.resume.held === undefined;
        if (cacheable) {
            const cached = summaryCache.get(entry.id);
            if (
                cached !== undefined &&
                cached.entry === entry &&
                cached.state === state &&
                cached.standing === standing &&
                sameCauses(cached.conflictCauses, conflictCauses) &&
                cached.presence === presence &&
                cached.removerTitle === removerTitle &&
                cached.draft === draft &&
                cached.stale === stale &&
                cached.coming === coming &&
                cached.subRunning === subagents.running &&
                cached.subTotal === subagents.total &&
                cached.answersVersion === answersVersion &&
                cached.mark === mark
            ) {
                return cached.summary;
            }
        }
        // A turn holding any unanswered card reads as `awaiting`, whatever else is in flight beside it.
        const parked = parkedKinds(state);
        const held = { ...spentBy(entry.totals, state?.turn.usage ?? NO_USAGE, subagents), ...liveReadings(entry, state) };
        const next = nextOf(state, entry, answers.of(entry.postures));
        const byItself = landsItself(entry, answers.rules());
        const facts = {
            coming,
            child: parentOfActor(entry.identity.startedBy) !== undefined,
            landsLater: byItself && landingComes({ ...held, next }),
        };
        const status = conversationStatus(state, endingStatus(entry.ending), standing, facts);
        const atRest = { status, atWork: held, stale };
        const card: AgentSummary = {
            id: entry.id,
            status,
            updatedAt: state !== undefined && activityLive(state) ? Math.max(entry.updatedAt, state.turn.lastAt ?? 0) : entry.updatedAt,
            ...opt("answeredAt", state?.turn.answeredAt ?? entry.answeredAt),
            attention: {
                plan: parked.includes("plan"),
                // A page asked to be answered on is a question in another form: it waits on the same person.
                question: parked.includes("question") || parked.includes("page_ask"),
                permission: parked.includes("permission"),
                capability: parked.includes("capability_offer"),
                // Its own lane, not folded into `permission`: the reader looking at the board often cannot be the one
                // who clears it.
                credential: parked.includes("credential_offer"),
                // Reads the derived verdict, not a stored status; a cached status here was the original bug's shape.
                conflict: status === "conflict",
                // Stands while the turn is idle too. One the turn shows as a gate's card is that card's own flag above.
                ...(needsUndrawn(state) ? { need: true } : {}),
                ...leftOpenFlag(entry, state, atRest),
            },
            // The oldest permission beside the flag, so the card can answer it where it is drawn.
            ...opt("permissionAsk", permissionAskOf(state)),
            ...describedBy(entry),
            ...reportedOpenWork(entry, state, atRest),
            ...opt("proof", entry.proof),
            ...opt("review", entry.review),
            ...opt("reach", entry.reach),
            ...reportedFailure(entry.ending, status, limitHold(state)),
            ...opt("next", next),
            ...(byItself && standing === "ready" && status === "idle" ? { landsWithNextTurn: true as const } : {}),
            ...postures(entry.postures),
            ...opt("autoApprove", mark),
            ...held,
            // Only while its turn runs: a settled card must not name the run it just finished as under way.
            ...(state?.phase.kind === "running" ? opt("run", state.phase.run) : {}),
            ...queueClause(entry, state),
            ...landingClause(entry, status, conflictCauses, presence, draft),
        };
        // What a press does now and what its chat shows, off the card's own fields and the turn the actor holds
        // (turn-ending.ts): the very ending the record states, so a chat's strip cannot say otherwise than its card. A land runs beside the turn's ending,
        // never instead of it: while its lease shows (`landing`), the press is still what the turn left, read as the card
        // reads once the land lets go, or the strip would go for the length of every land and come back after it.
        const resting =
            status === "landing" && state !== undefined
                ? conversationStatus({ ...state, turn: { ...state.turn, landing: false } }, endingStatus(entry.ending), standing, facts)
                : status;
        const rested = resting === status ? card : { ...card, status: resting, ...reportedFailure(entry.ending, resting, limitHold(state)) };
        const summary: AgentSummary = { ...card, press: pressOf(rested, state?.resume.held), chat: chatOf(rested, state, coming) };
        if (cacheable) {
            summaryCache.set(entry.id, {
                entry,
                state,
                standing,
                conflictCauses: conflictCauses.length === 0 ? EMPTY_CONFLICT_CAUSES : [...conflictCauses],
                presence,
                removerTitle,
                draft,
                stale,
                coming,
                subRunning: subagents.running,
                subTotal: subagents.total,
                answersVersion,
                mark,
                summary,
            });
        } else {
            summaryCache.delete(entry.id);
        }
        return summary;
    };

    const list = (): RosterCard[] => placedRoster(boardEntries().map(summaryOf));

    // The cards these conversations show, for those still on the board; and one card answered alone, placed where the
    // listeners were last told it belongs, since a place is read off the whole roster, which one card must not cost.
    const cardsOf = (ids: readonly string[]): AgentSummary[] => ids.map(entryOf).flatMap((entry) => (entry === undefined || entry.archivedAt !== undefined ? [] : [summaryOf(entry)]));
    const cardOf = (entry: PersistedAgent): RosterCard => ({ ...summaryOf(entry), ...sends.placeOf(entry.id) });

    // Applies `change` to the entry and writes it, answering the summary it left; undefined for an unknown id. A change
    // that turns out to be none answers undefined, which writes nothing and answers the card as it stands.
    const amend = async (id: string, change: (entry: PersistedAgent) => PersistedAgent | undefined): Promise<AgentSummary | undefined> => {
        const entry = entryOf(id);
        const changed = entry === undefined ? undefined : change(entry);
        if (changed === undefined) {
            return entry === undefined ? undefined : cardOf(entry);
        }
        const next = replace(changed);
        await persist();
        broadcast();
        await store.flushed();
        return cardOf(next);
    };

    const filedCard = (id: string): RosterCard | undefined => {
        const entry = archivedIds.has(id) ? entryOf(id) : undefined;
        return entry === undefined ? undefined : summaryOf(entry);
    };

    const agents: AgentsRegistry = {
        init: async () => {
            entries.clear();
            boardIds.clear();
            archivedIds.clear();
            summaryCache.clear();
            sealedTotal = 0;
            const loaded = store.agents.load().map(restored).map(withHomeTitle);
            for (const entry of loaded) {
                putEntry(entry);
            }
            activateLoadedFleet(loaded, conversations, broadcast, reprobe);
            const answersMoved = (): void => {
                answersVersion += 1;
                filed.allMoved();
            };
            await answers.follow(() => {
                answersMoved();
                broadcast();
            });
            answersMoved();
            await marks.follow();
        },
        adopted: (ids) => {
            const arrived = new Set(ids);
            for (const id of arrived) {
                deleteEntry(id);
            }
            for (const entry of store.agents
                .load()
                .filter((loaded) => arrived.has(loaded.id))
                .map(restored)
                .map(withHomeTitle)) {
                putEntry(entry);
            }
            standings.forget(ids);
            presences.forget(ids);
            broadcast();
        },
        refreshStandings,
        reloadMarks: marks.reload,
        watchStandings: (changes) => {
            watched = true;
            probed.changed();
            const stop = changes((what) => {
                if (what === "files" && !probedFiles) {
                    return;
                }
                probed.changed();
                recheckRefusals();
            });
            return () => {
                watched = false;
                clearTimeout(rechecking);
                rechecking = undefined;
                stop();
            };
        },
        ids: () => [...entries.keys()],
        list,
        listArchived: () => [...archivedIds].flatMap((id) => filedCard(id) ?? []).sort(byFiled),
        archive: {
            version: filed.version,
            since: filed.since,
            ids: () => archivedIds,
            card: filedCard,
            restless: () => [...conversations.heardFrom()].filter((id) => archivedIds.has(id)),
        },
        sealedCount: () => sealedTotal,
        get: (id) => {
            const entry = entryOf(id);
            return entry === undefined ? undefined : cardOf(entry);
        },
        entry: entryOf,
        profile: (id) => {
            const entry = entryOf(id);
            return entry === undefined ? undefined : conversationProfile(entry);
        },
        entryOpened,
        standingOf: standingIn(entryOf, standings),
        recordWorktree: async (id, repos, composition, parent, branches) => {
            const entry = entryOf(id);
            if (entry === undefined || !isIsolated(entry)) {
                return;
            }
            const started = branches === undefined || branches.length === 0 ? {} : { branches: [...branches] };
            replace({ ...entry, placement: { ...entry.placement, repos: [...repos], ...opt("composition", composition), ...opt("parent", parent), ...started } });
            await persist();
            await store.flushed();
        },
        dropRepos: async (repos) => {
            const gone = new Set(repos);
            // Snapshotted before replacing entries; rows are copied, never mutated.
            const touched = [...entries.values()].filter(isIsolated).filter((entry) => entry.placement.repos.some(({ repo }) => gone.has(repo)));
            if (touched.length === 0) {
                return [];
            }
            for (const entry of touched) {
                replace({ ...entry, placement: { ...entry.placement, repos: entry.placement.repos.filter(({ repo }) => !gone.has(repo)) } });
            }
            // One write and broadcast for the whole sweep; nothing on a card moves, but the roster should stop naming a
            // repo that's gone.
            await persist();
            broadcast();
            await store.flushed();
            return touched.map((entry) => entry.id);
        },
        setTitle: async (id, title, source, reading) => {
            if (entryOf(id) === undefined || sanitizeTitle(title) === undefined) {
                return undefined;
            }
            if (promoteTitle(id, title, source, reading)) {
                await persist();
                broadcast();
                await store.flushed();
            }
            const entry = entryOf(id);
            return entry === undefined ? undefined : cardOf(entry);
        },
        setLandedSubject: async (id, draft) => {
            const entry = entryOf(id);
            const subject = sanitizeSubject(draft.subject);
            // Bounded to the subject's own ceiling, not the card's; an empty draft writes nothing rather than clearing
            // the last one.
            if (entry === undefined || subject === undefined) {
                return;
            }
            // Both notes clear when this land wrote none; they describe the claim as it now stands, not a leftover from
            // an earlier land.
            const note = draft.note === undefined ? undefined : sanitizeNote(draft.note);
            const breaking = draft.breaking === undefined ? undefined : sanitizeNote(draft.breaking);
            const testNote = draft.testNote === undefined ? undefined : sanitizeNote(draft.testNote);
            const allows = (draft.allows ?? []).flatMap((allow) => sanitizeNote(allow) ?? []);
            replace({
                ...entry,
                landing: {
                    ...entry.landing,
                    message: {
                        subject,
                        ...opt("note", note),
                        ...opt("breaking", breaking),
                        ...opt("testNote", testNote),
                        ...opt("allows", allows.length === 0 ? undefined : allows),
                    },
                },
            });
            broadcast();
            await persist();
            await store.flushed();
        },
        // The draft's whole story, re-sent complete on every beat, so a browser that missed one frame is merely late,
        // never wrong. Runtime only, never persisted.
        setLandedMessageDraft: (id, draft) => {
            if (entryOf(id) === undefined) {
                return;
            }
            if (draft === undefined) {
                if (!messageDrafts.delete(id)) {
                    return;
                }
            } else {
                messageDrafts.set(id, draft);
            }
            summaryCache.delete(id);
            if (archivedIds.has(id)) {
                filed.moved(id);
            }
            broadcast();
        },
        // Broadcasts so the badge clears on every surface its reader has open; each frame is framed to its own reader.
        markSeen: (id, reader, now) => amend(id, (entry) => ({ ...entry, social: markedSeen(entry.social, reader, now) })),
        markAllSeen: async (reader, now, shown = () => true) => {
            replaceMany([...entries.values()].filter(shown).map((entry) => ({ ...entry, social: markedSeen(entry.social, reader, now) })));
            await persist();
            broadcast();
            await store.flushed();
        },
        setUnsent: (id, at) =>
            amend(id, (entry) => {
                const { unsentAt: _cleared, ...social } = entry.social;
                return { ...entry, social: at === null ? social : { ...social, unsentAt: at } };
            }),
        // null strips the override entirely; absent is the inherit state, so the agent keeps following the sandbox toggle.
        setAutoLand: (id, autoLand) => amend(id, (entry) => withPosture(entry, "autoLand", autoLand)),
        setBreakPolicy: async (id, ending, policy) => {
            // An answer the ending cannot take is refused here rather than stored: no pass would ever read it, and a card
            // showing a policy nothing acts on is worse than one showing none.
            if (policy !== null && !isTurnBreakPolicy(ending, policy)) {
                return undefined;
            }
            return amend(id, (entry) => withPosture(entry, ending, policy));
        },
        setProceed: (id, proceed) => amend(id, (entry) => withPosture(entry, "proceed", proceed)),
        setAvoidAccount: (id, account, avoid) => amend(id, (entry) => avoidingEntry(entry, account, avoid)),
        switchAccount: (id, account, limit, pin) => amend(id, (entry) => switchedEntry(entry, account, limit, pin)),
        pick: (id, pick, now) => amend(id, (entry) => pickedEntry(entry, pick, now)),
        wearRole: (id, role) => amend(id, (entry) => ({ ...entry, profile: { ...entry.profile, actsAs: role } })),
        repointAccount: async (from, to) => {
            const moving = [...entries.values()].filter((entry) => repointedEntry(entry, from, to) !== entry);
            replaceMany(moving.map((entry) => repointedEntry(entry, from, to)));
            if (moving.length > 0) {
                await persist();
                broadcast();
                await store.flushed();
            }
            return moving.length;
        },
        requestLand: (id, by, at) => amend(id, (entry) => landAsked(entry, by, at)),
        join: (id, person, via, at) => amend(id, (entry) => joinedEntry(entry, person, via, at)),
        setNotify: (id, email, level, at) => amend(id, (entry) => notifiedEntry(entry, email, level, at)),
        setTellWhenDone: (id, email, on) => amend(id, (entry) => tellWhenDoneEntry(entry, email, on)),
        assign: (id, to, at) =>
            amend(id, (entry) => ({ ...entry, social: { ...entry.social, owner: { email: to.email, ...opt("name", to.name), since: at } } })),
        placeHere: (id) => amend(id, offRunner),
        askOffRunner: (id, asked) => amend(id, (entry) => leavingRunner(entry, asked)),
        setSeal: (id, seal) =>
            amend(id, ({ seal: _held, ...entry }) => (seal === undefined ? entry : { ...entry, seal })),
        amendLeftOpen: (id, change) => amend(id, (entry) => withLeftOpen(entry, change)),
        setLeftOpenStale: (id, stale) => {
            if (staleLeftOpen.has(id) === stale) {
                return;
            }
            if (stale) {
                staleLeftOpen.add(id);
            } else {
                staleLeftOpen.delete(id);
            }
            summaryCache.delete(id);
            if (archivedIds.has(id)) {
                filed.moved(id);
            }
            if (entryOf(id)?.leftOpen !== undefined) {
                broadcast();
            }
        },
        react: async (id, emoji, by, on, at) => {
            const entry = entryOf(id);
            if (entry === undefined) {
                return undefined;
            }
            const held = entry.social.reactions;
            const mine = (mark: { emoji: string; email: string }): boolean => mark.emoji === emoji && mark.email === by.email;
            // Already where the caller is asking for: no write, no broadcast, and the same answer the first press gave.
            if (held.some(mine) === on) {
                return cardOf(entry);
            }
            const reactions = on ? [...held, { emoji, email: by.email, ...opt("name", by.name), at }] : held.filter((mark) => !mine(mark));
            return amend(id, (current) => ({ ...current, social: { ...current.social, reactions } }));
        },
        recordLanded: async (id, outcome) => {
            const entry = entryOf(id);
            if (entry === undefined || !isIsolated(entry)) {
                return;
            }
            const { placement, landing } = entry;
            // Every land is a verdict, a `measure` included (land.ts measureRepo): its silence is what clears a report.
            const verdict = outcome.conflicts;
            // A land that ran to a verdict (through, or refused with its own report) retires the one that broke before
            // it; a measure that held the work on its branch says nothing of whether a land would now go through.
            const broke = outcome.landed || (outcome.conflicts?.length ?? 0) > 0 ? undefined : landing.failure;
            // The drafted message describes the claim at its landedTips; once one moves it describes the previous
            // landing, and left in place it would head the commit of work it never read.
            const moved = outcome.repos.some((row) => row.landedTip !== placement.repos.find((composed) => composed.repo === row.repo)?.landedTip);
            if (moved) {
                messageDrafts.delete(id);
                staleLeftOpen.delete(id);
            }
            // A land answers any pending ask too; letting it outlive the land would read as a second, phantom ask.
            const { landRequested: _answered, ...social } = entry.social;
            // Whose tree the tips now name: the land that moved them says, and one that moved nothing leaves it standing.
            const { landedInto: before, ...checkout } = placement;
            const landedInto = moved ? outcome.into : before;
            replace({
                ...markedOnLand(entry, outcome),
                placement: { ...checkout, repos: [...outcome.repos], ...opt("landedInto", landedInto) },
                landing: {
                    ...opt("message", moved ? undefined : landing.message),
                    ...opt("conflicts", verdict === undefined ? undefined : [...verdict]),
                    diff: outcome.diff,
                    ...opt("failure", broke),
                    ...opt("removedBy", landing.removedBy),
                    // A delivery speaks for the land it followed; one that moved the tips is a new land, whose own
                    // delivery (if its project is attached anywhere) is written after it.
                    ...opt("delivery", moved ? undefined : landing.delivery),
                    // New work landed since, so what was undone is history; a turn that changed nothing moves a tip too.
                    ...opt("undone", moved && outcome.changed ? undefined : landing.undone),
                },
                social,
            });
            await persist();
            // landedTips just moved, half of what every standing is measured against.
            await standAfterLand(entryOf(id), { standings, presences, reprobe, broadcast });
            await store.flushed();
        },
        recordLandFailure: async (id, failure) => {
            await amend(id, (entry) => withLandFailure(entry, failure));
        },
        clearCheckFailure: async (id) => {
            await amend(id, withoutCheckFailure);
        },
        recordDelivery: async (id, delivery) => {
            await amend(id, (entry) => (isIsolated(entry) ? { ...entry, landing: { ...entry.landing, delivery } } : undefined));
        },
        recordUndone: async (id, repos, undone) => {
            const entry = entryOf(id);
            if (entry === undefined || !isIsolated(entry)) {
                return;
            }
            // What its land did in the owner's folder is not what stands there now either; the undo's own delivery says that.
            const { undone: _before, removedBy: _by, delivery: _was, ...landing } = entry.landing;
            replace({ ...entry, placement: { ...entry.placement, repos: [...repos] }, landing: { ...landing, ...opt("undone", undone) } });
            await persist();
            await reprobe();
            broadcast();
            await store.flushed();
        },
        recordHomeCommit: async (id, commit) => {
            await amend(id, (entry) => ({ ...entry, commits: [...(entry.commits ?? []), commit].slice(-HOME_COMMITS_KEPT) }));
        },
        forgetStranded: async (id, dir) => {
            const reach = entryOf(id)?.reach;
            if (reach?.stranded?.some((clone) => clone.dir === dir) !== true) {
                return;
            }
            await amend(id, (entry) => {
                const { reach: _was, ...rest } = entry;
                return { ...rest, ...opt("reach", withoutStranded(reach, dir)) };
            });
        },
        setFreshPending: (id, why) =>
            amend(id, (entry) => {
                const { freshPending: _cleared, ...rest } = entry;
                return why === undefined ? rest : { ...rest, freshPending: why };
            }),
        amendLandMarks: landMarksAmender({ entryOf, replace, persist, flushed: store.flushed }),
        noteRemover: presences.note,
        markLandingAbsorbed: async (id, repo, landedHead, landedTip, size) => {
            const entry = entryOf(id);
            if (entry === undefined || !isIsolated(entry)) {
                return;
            }
            const { repos } = entry.placement;
            const row = repos.find((composed) => composed.repo === repo);
            // Only the exact landing the caller measured; a newer land's fresh shas, or an already-marked row, are left
            // alone.
            if (row === undefined || row.landedHead !== landedHead || row.landedTip !== landedTip || row.absorbed !== undefined) {
                return;
            }
            // Copy-on-write: the array is shared with readers already holding it, so the row is replaced, not mutated.
            replace({
                ...entry,
                placement: { ...entry.placement, repos: repos.map((composed) => (composed === row ? { ...row, absorbed: size } : composed)) },
            });
            await persist();
            await store.flushed();
        },
        setArchived: async (ids, now) => {
            const filing = [...new Set(ids)].flatMap((id) => {
                const candidate = entries.get(id);
                return candidate === undefined ? [] : [candidate];
            });
            // Probed while still on the board, the only place the probe looks, and after their checkouts were retired.
            if (filing.some((entry) => isIsolated(entry) && entry.archivedAt === undefined)) {
                await reprobe();
            }
            replaceMany(filing.map((entry) => filedAway(entry, now, standings)));
            await persist();
            // Excluding them from this broadcast's roster is how every connected surface learns the cards left the
            // board.
            broadcast();
            await store.flushed();
        },
        clearArchived: async (ids) => {
            // The stamp goes with the marker: back on the board, the live probe answers for it again.
            const restoring = [...new Set(ids)].flatMap((id) => {
                const candidate = entries.get(id);
                // One being deleted stays filed until it is gone: the door that asked says so (retire-hold.ts DELETING_WORDS).
                if (candidate === undefined || conversations.deleting(id)) {
                    return [];
                }
                const { archivedAt: _archived, archivedStanding: _stamped, ...live } = candidate;
                return [live];
            });
            replaceMany(restoring);
            await persist();
            broadcast();
            await store.flushed();
        },
        subscribe: sends.subscribe,
        onMoved: sends.onMoved,
        markTold: async (told) => {
            replaceMany(
                [...told].flatMap(([id, news]) => {
                    const entry = entryOf(id);
                    return entry === undefined ? [] : [toldEntry(entry, news)];
                }),
            );
            await persist();
            broadcast();
            await store.flushed();
        },
        revision: sends.revision,
    };
    return { agents, conversations };
};
