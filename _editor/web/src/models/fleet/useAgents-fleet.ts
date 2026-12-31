import { sandboxValue } from "@intentic/extension-api";
import type { QueuedServing } from "@intentic/sandbox-contract/schemas/agent";
import type { AgentReaction, AgentSummary } from "@intentic/sandbox-contract/schemas/agents";
import { finishedNeedsReland, needsReader, underParent } from "@intentic/sandbox-contract/models/board/places";
import { useNow } from "@intentic/ui/async";
import { computed, effectScope, watch } from "vue";
import { type FleetLane, laneOf, NO_ATTENTION } from "../agent-status/agentStatus-lanes";
import {
    awaitingUser,
    blocked,
    type ClientAgentStatus,
    endingByHand,
    goesBySelf,
    heardByParent,
    turnInFlight,
    unregistered,
} from "../agent-status/agentStatus-standing";
import { unreadSince } from "../agent-status/answeredAt";
import { draftFacts, type DraftFacts, draftReactions, sandboxKeepsDrafts } from "../conversations/drafts/composerDrafts";
import { lineDraftId } from "../conversations/drafts/lineDraft";
import { type TabFacts, unasked } from "../conversations/tabs/tabFacts";
import { rememberedProviderFor } from "../conversations/run/turnDefaults";
import { useChat } from "../conversations/run/useChat";
import { chatStrip } from "../conversations/panel/useChat-strip";
import { sandboxRpc } from "../../client/sandbox/sandboxRpc";
import { asStarted, endedHere, overlaid } from "./useAgents-provisional";
import { parentOf } from "../agent-status/ownership";
import { boardReader } from "./boardReader";
import { newsUnder } from "./endingNews";
import { readInFront } from "./readInFront";
import { backlogsAsking } from "./batches/backlogsAsking";
import { archived, fingerprintOf, heldWakes, markSeen, registry, sameEntries } from "./useAgents-registry";
import { sandboxNow } from "../agent-status/sandboxClock";
import { activeLaneOrder } from "./board/activePhase";
import { asksStanding, findingsStanding } from "./board/asksStanding";

// Fleet view: registry (authoritative status/branch/cost) merged with open tabs by conversationId (live state),
// producing the lanes and counts the board draws. Derived only; the roster lives in useAgents-registry.

// Merge of the registry and open tabs by conversationId; an open, unregistered conversation is a draft card until
// its first turn registers it. `status` widens the wire enum with that client-only draft state.
export interface FleetAgent extends Omit<AgentSummary, "status"> {
    readonly status: AgentSummary["status"] | ClientAgentStatus;
    // Sandbox this card's agent is in; absent means the active one, set only for another box's roster entry.
    readonly sandboxId?: string;
    readonly open: boolean;
    readonly unread: boolean;
    // Unsent words for it: its draft (written in any window, on any device), or words this browser waits to send.
    // Says only THAT there are words. The words themselves are `chatPreviews`, looked up by id where they are
    // drawn: a field here would rebuild this whole list on every character typed anywhere.
    readonly unsent: boolean;
    // When the composer first held something unsent, so the mark can show how long it's been standing.
    readonly draftAt?: number;
    // What its last turn ran on, where the card names the pick for the next one instead (onNextPick): whose session
    // `sessionId` is, which a pick on another provider does not take along.
    readonly ran?: Pick<AgentSummary, "provider" | "harness" | "account">;
}

// How many finished entries show before the rest collapse behind one row; older ones remain reachable.
// Seven, now that a finished card is a row shorter (cost moved to the tile's hover): Finished is the only self-filling
// lane, so it decides how tall the board reads, and the fold below it is one press away. The number is small on
// purpose — the lane is a ledger you skim, not the work.
export const FINISHED_WINDOW = 7;

// Every finished card that still owes a press or has words at risk; such a card is never done with (doneWith), so
// the rail keeps its row without a press.
export const finishedNeedsAction = (agent: Pick<FleetAgent, "unsent" | "unfinished" | "status" | "landedPresence">): boolean =>
    agent.unsent || agent.unfinished !== undefined || agent.status === `ready` || agent.status === `landing` || finishedNeedsReland(agent);

// Nothing left for the reader to do with this chat: settled in Finished, owing no press, and already looked at.
// The rail is a working set, so this is what lets a tab leave it without a press (useChat-tabs.releaseDone); the
// board is the record and keeps its card either way.
// Unread is the grace, and it does most of the work: a chat that finished while the reader was elsewhere keeps its
// row until they have read it. A workflow step waives it, since a step is read through its run's row and never had
// a row of its own to be read in. An unregistered card is excluded outright: with no registry entry there is no
// account of whether the work is over, only this browser's guess.
export const doneWith = (agent: FleetAgent): boolean =>
    !unregistered(agent.status) && laneOf(agent) === `finished` && !finishedNeedsAction(agent) && (!agent.unread || agent.workflow !== undefined);

// The card's last event, agent's or reader's: when the turn ended (`updatedAt` on a settled card is finish/land time
// only, never the last observe frame), or when the composer took words, whichever is later. A chat closed with a draft
// in it has no finish time at all, so the draft's own instant is what places it.
const finishedRecency = (agent: FleetAgent): number => Math.max(agent.unfinished?.at ?? agent.updatedAt, agent.draftAt ?? 0);

// Caps browsing, not existence, and never order: the lane already decided that (finishedLaneOrder), and a window
// that re-sorted would hoist a stale press back over the finish that just happened. The cap is the lane's own head,
// FINISHED_WINDOW cards and no more — a card owing a press rides in by ranking there (pinnedRank), never by growing
// the window past what the board should read as. Shared by both Finished lanes.
export const windowFinished = <T>(
    finished: readonly T[],
    selectedId: string | undefined,
    idOf: (entry: T) => string,
): { shown: T[]; hidden: number } => {
    const kept = new Set(finished.slice(0, FINISHED_WINDOW).map(idOf));
    // A selection past the fold joins the window where the lane puts it, not at either end; an id no longer in the
    // lane matches nothing.
    if (selectedId !== undefined) {
        kept.add(selectedId);
    }
    const shown = finished.filter((entry) => kept.has(idOf(entry)));
    return { shown, hidden: finished.length - shown.length };
};

// The spend a message not sent yet is to go on, as a card names it: one reading for every draft card, whether drawn from
// an open tab or from the draft alone, so opening a closed draft never changes what its card says. Until 10-27 the two
// read different projections of the pick and an opened draft lost its account and effort.
const spendOf = (serves: QueuedServing | undefined): Pick<FleetAgent, "model" | "effort" | "account"> => ({
    ...(serves?.model === undefined ? {} : { model: serves.model }),
    ...(serves?.effort === undefined ? {} : { effort: serves.effort }),
    ...(serves?.account === undefined ? {} : { account: serves.account }),
});

// WHAT A REGISTERED CARD NAMES IS WHAT ITS NEXT TURN GOES ON: the roster's fields are the last turn's, so a pick made since
// stands over them, as the open composer has it or else as the sandbox holds it (`picked`), and the card says the same with
// its chat open or closed. The login goes with the model it pays for. Left the roster's until 2026-12-26, it was looked up
// among the wrong provider's accounts once a pick crossed providers: a scheduled chat moved from Codex to Claude named no
// account beside one that named the very same pick's. The sandbox's word on it outranks the composer's, which may stand on
// a default; and a running turn keeps the login that is paying for it.
const onNextPick = (agent: AgentSummary, serves: QueuedServing | undefined): AgentSummary & Pick<FleetAgent, "ran"> => {
    const { picked, provider, harness, account } = agent;
    const next = serves ?? picked;
    if (next === undefined) {
        return agent;
    }
    const stays = next.agent === provider;
    // What a pick leaves out stays the conversation's own on the provider it runs on (AgentPickSchema); a composer leaves
    // nothing out, so what it does not name is the model's default.
    const model = next.model ?? (serves === undefined && stays ? agent.model : undefined);
    const effort = next.effort ?? (serves === undefined && stays && model === agent.model ? agent.effort : undefined);
    const held = picked?.agent === next.agent && !turnInFlight(agent) ? picked.account : undefined;
    return { ...agent, provider: next.agent, harness: next.harness, model, effort, account: held ?? (stays ? account : next.account), ran: { provider, harness, account } };
};

// A card no turn has started wears the reader's own marks on it (composerDrafts `draftReactions`), as a registered card
// wears the registry's: `reactions` reads the same either way. None leaves the field absent, as the roster does.
const wearing = (card: FleetAgent, reactions: readonly AgentReaction[] | undefined): FleetAgent =>
    reactions === undefined || reactions.length === 0 ? card : { ...card, reactions: [...reactions] };

// Built from the draft alone, since no daemon row or open tab exists for it: a chat closed with only its unsent message,
// in any window or on another device. Carries its sandbox so actions address the right daemon, and who the message is
// for, so reopening it opens on that pick. `updatedAt` is 0, since a draft isn't activity.
const closedCard = (id: string, draft: DraftFacts): FleetAgent => {
    const card: FleetAgent = {
        id,
        status: `draft`,
        // Falls back the same as a fresh conversation, so a draft written before picking anything can still open.
        provider: draft.serves?.agent ?? rememberedProviderFor(),
        harness: draft.serves?.harness ?? `native`,
        updatedAt: 0,
        attention: NO_ATTENTION,
        // No tab anywhere for this card; its × discards the draft rather than closing a chat.
        open: false,
        unread: false,
        unsent: true,
        draftAt: draft.since,
        // The pick the message is to go on: work whose spend is already decided.
        ...spendOf(draft.serves),
        ...(draft.box === undefined ? {} : { sandboxId: draft.box }),
    };
    // A fresh session not sent yet hangs under the work it opens on, as an open one does (linkedDraft).
    const of = draft.freshOf;
    return of === undefined ? card : { ...card, startedBy: `agent:${of.conversationId}`, fresh: { of: of.conversationId, kind: of.kind, at: 0 } };
};

// That one composer holds something unsent, and when it first did; the instant is optional (a pre-stamp snapshot
// restore has none). The words are not here — see FleetAgent.unsent.
interface UnsentTab {
    readonly at?: number;
}

// A fresh session not sent yet hangs under the work it opens on, as the sandbox will file it (`startedBy` naming that
// conversation); `at` 0, since nothing has looked at the work yet.
const linkedDraft = (tab: TabFacts, card: FleetAgent): FleetAgent => {
    if (tab.freshOf === undefined) {
        // A branch start not sent yet already says which branch, as the sandbox's card will (`branches`).
        return tab.fromBranch === undefined ? card : { ...card, branches: [tab.fromBranch] };
    }
    const of = tab.freshOf.conversationId;
    return { ...card, startedBy: `agent:${of}`, fresh: { of, kind: tab.freshOf.kind, at: 0 } };
};

// One open tab the fleet has never registered (from the strip, tabFacts.ts), named only by its own unsent
// preview, never a title fallback. `turn` fields exist only on a `starting` card, until the registry lands it.
const draftCard = (tab: TabFacts, held: UnsentTab | undefined): FleetAgent => linkedDraft(tab, {
    id: tab.id,
    status: tab.standing,
    provider: tab.serves.agent,
    harness: tab.serves.harness,
    updatedAt: 0,
    attention: NO_ATTENTION,
    open: true,
    unread: false,
    unsent: held !== undefined,
    draftAt: held?.at,
    ...(tab.box === undefined ? {} : { sandboxId: tab.box }),
    ...(tab.title === undefined ? {} : { title: tab.title }),
    ...(tab.sessionId === undefined ? {} : { sessionId: tab.sessionId }),
    // The send's instant is this browser's; the card's clock counts on the sandbox's (sandboxClock.ts).
    // A sent turn's own effort (the one it resolved to) outranks the pick's.
    ...(tab.turn === undefined
        ? {}
        : { ...spendOf(tab.serves), ...tab.turn, startedAt: tab.turn.startedAt === undefined ? undefined : sandboxNow(tab.turn.startedAt) }),
    ...(tab.standing === `draft` && held !== undefined ? spendOf(tab.serves) : {}),
});

// A turn this browser sent that the roster cannot have answered for yet, returning the instant it went. The board's
// one client-side reading of a registered agent's status: a send is known here a whole round trip (POST → begin →
// persist → /events) before the frame that would move the card, and a card that stays in Finished after the press
// reads as a press that missed. Refusal needs no rollback — `standingOf` stops saying `starting` the moment the local
// turn ends, and the roster's own status is what the card falls back to. A board press claims its card before this.
// Bounded two ways: the daemon must believe the conversation settled (a parked card keeps its lane, whatever this
// window is streaming), and the turn must be newer than the roster's last word about it, so a strip left behind by a
// dead window can never hold a card in Active.
const sendingNow = (agent: AgentSummary, tab: TabFacts | undefined): number | undefined => {
    if (tab?.standing !== `starting` || turnInFlight(agent) || awaitingUser(agent)) {
        return undefined;
    }
    // Put on the sandbox's clock first: it is weighed against the sandbox's `updatedAt`, and drawn as the card's start.
    const startedAt = tab.turn?.startedAt === undefined ? undefined : sandboxNow(tab.turn.startedAt);
    return startedAt !== undefined && startedAt > agent.updatedAt ? startedAt : undefined;
};

// Sort weight: attention first, then in-flight turns and fresh drafts, then most recent activity.
const weight = (entry: FleetAgent): number =>
    blocked(entry) ? 0 : turnInFlight(entry) || entry.status === `awaiting` || entry.status === `draft` ? 1 : 2;

// Same stabilization as the roster: reuses the previous FleetAgent when its derived fields are unchanged, so Vue
// can skip re-rendering cards whose agent didn't move.
// Sandbox-scoped: its cached cards are one daemon's objects.
const fleetStable = sandboxValue(() => new Map<string, FleetAgent>());
const stableFleet = sandboxValue<FleetAgent[]>(() => []);

const stabilizeFleetEntry = (entry: FleetAgent): FleetAgent => {
    const cached = fleetStable.value.get(entry.id);
    if (cached !== undefined && fingerprintOf(cached) === fingerprintOf(entry)) {
        return cached;
    }
    fleetStable.value.set(entry.id, entry);
    return entry;
};

// Clears the memo tied to the connection's roster; a reconnect's snapshot is new objects.
export const forgetFleet = (): void => {
    fleetStable.value.clear();
    stableFleet.value = [];
};

// A conversation that never ran, leaving with the last message it waited to send, which this window has taken back into
// its composer: from the press its card is that composer's draft, where it stood (Active), and never the sandbox's row
// on its way out. That row goes idle with an empty queue first and is forgotten only once the conversation's records
// are gone, seconds later, and read alone it stood in Finished for them, then vanished, then came back as a draft.
// Also after the answer, for a row a roster frame still lists (TakeBack.takingBack). A conversation that has run, or
// that keeps anything else waiting, is more than the message, and its row is the card.
export const leavesWithItsMessage = (
    tab: Pick<TabFacts, "standing" | "takingBack">,
    row: Pick<AgentSummary, "turns" | "sessionId" | "queue"> | undefined,
): boolean =>
    tab.standing === `draft` &&
    tab.takingBack !== undefined &&
    (row === undefined ||
        ((row.turns ?? 0) === 0 && row.sessionId === undefined && (row.queue?.items ?? []).every((item) => item.id === tab.takingBack)));

// Unsent words: every draft (any window, any device), and a composer's words this browser still waits to send (its
// outbox). A draft's own instant wins, since it is the one every device reads.
const unsentTabs = computed<ReadonlyMap<string, UnsentTab>>(
    () =>
        new Map([
            ...chatStrip.value.tabs.filter((tab) => tab.unsent).map((tab): [string, UnsentTab] => [tab.id, { at: tab.draftAt }]),
            ...[...draftFacts.value].map(([id, draft]): [string, UnsentTab] => [id, { at: draft.since }]),
        ]),
);

export const fleet = computed<FleetAgent[]>(() => {
    // Single source for open tabs, titles and unsent state; never this window's own tab list.
    const strip = chatStrip.value;
    const unsent = unsentTabs.value;
    const marks = draftReactions.value;
    // Every open tab by conversation, for what only this browser knows about a registered agent: that a turn just went
    // (`sendingNow`), or that a person just ended one (`endedHere`).
    const live: ReadonlyMap<string, TabFacts> = new Map(strip.tabs.map((tab) => [tab.id, tab]));
    // Draft = unregistered tab; `rows` stops an id the registry already rendered from rendering twice, unless the
    // conversation is leaving with the message this tab took back (leavesWithItsMessage), when the tab's draft stands
    // for it instead of the row. Excludes an empty placeholder tab (`unasked`); it joins the board itself once anything
    // happens in it. So does the draft a phone board's own line is showing (lineDraft.ts).
    const rows = new Map(registry.value.map((agent) => [agent.id, agent] as const));
    const leaving = new Set(strip.tabs.filter((tab) => leavesWithItsMessage(tab, rows.get(tab.id))).map((tab) => tab.id));
    const drafts = strip.tabs
        .filter((tab) => (leaving.has(tab.id) || (!tab.registered && !rows.has(tab.id))) && !unasked(tab) && tab.id !== lineDraftId.value)
        .map((tab): FleetAgent => endedHere(wearing(draftCard(tab, unsent.get(tab.id)), marks.get(tab.id)), tab));
    // An archived agent stays off the board whatever its composer held; the words wait with it (withKeptWords).
    const archivedIds = new Set(archived.value.map((agent) => agent.id));
    // Drafts with nothing else to draw them: no roster row, archive entry, or open tab.
    const setAside = [...draftFacts.value]
        .filter(([id]) => !live.has(id) && !rows.has(id) && !archivedIds.has(id) && id !== lineDraftId.value)
        .map(([id, draft]): FleetAgent => wearing(closedCard(id, draft), marks.get(id)));
    const built = [
        ...registry.value.flatMap((agent): FleetAgent[] => {
            if (leaving.has(agent.id)) {
                return [];
            }
            const tab = unsent.get(agent.id);
            const open = live.get(agent.id);
            const card: FleetAgent = {
                ...onNextPick(agent, open?.serves),
                open: open !== undefined,
                unread: unreadSince(agent),
                unsent: tab !== undefined,
                draftAt: tab?.at,
            };
            // `running`, not the client-only `starting`: this agent IS registered, and `starting` would seed its next
            // tab as unregistered. The turn's own start rides with it, or the card's elapsed clock would count from
            // the previous turn.
            const startedAt = sendingNow(agent, open);
            const shown = overlaid(startedAt === undefined ? card : asStarted(card, startedAt), agent, undefined);
            return shown === undefined ? [] : [endedHere(shown, open)];
        }),
        ...drafts,
        ...setAside,
    ].toSorted((a, b) => weight(a) - weight(b) || b.updatedAt - a.updatedAt);
    const next = built.map(stabilizeFleetEntry);
    const nextIds = new Set(next.map((agent) => agent.id));
    for (const id of fleetStable.value.keys()) {
        if (!nextIds.has(id)) {
            fleetStable.value.delete(id);
        }
    }
    if (sameEntries(stableFleet.value, next)) {
        return stableFleet.value;
    }
    stableFleet.value = next;
    return next;
});

/** An archived card as the archive view draws it: marked when a draft still holds words for it. */
export const withKeptWords = (agent: FleetAgent): FleetAgent => {
    const draft = draftFacts.value.get(agent.id);
    return draft === undefined ? agent : { ...agent, unsent: true, draftAt: draft.since };
};

// The rail badge names the Attention lane as it waits on this reader (board/places.ts needsReader): unread updates in
// Active or Finished keep their card chip but do not claim the reader is needed.
// The one card a list's questions stand on counts once, as does the one card of findings, and each ask that is no chat's.
export const attention = computed(() => needsReader(fleet.value, heldWakes.value, boardReader.value) + backlogsAsking.value + asksStanding.value + Math.min(findingsStanding.value, 1));

// Marks the focused conversation seen the moment it updates, or something riding under its card ends (endingNews.ts), but
// only while the reader is at this window (readInFront.ts); otherwise it stays unread for the badge.
readInFront(() => {
    const watched = fleet.value.find((agent) => agent.id === useChat().active.value.conversationId);
    return watched !== undefined && (watched.unread || newsUnder(watched, fleet.value, boardReader.value)) ? watched.id : undefined;
}, markSeen);

// For a sandbox older than drafts of its own, which never hears the words: tells it which registered conversations this
// browser holds unsent words for, without which the unattended sweep archived a chat whose message was still waiting
// in a composer (archive.ts). Clears only what this browser watched go, so one device with an empty composer cannot
// unmark another device's words. A sandbox that holds the drafts derives this itself.
// Which conversations this browser has seen holding words: plain, not reactive, and as per-sandbox as the ids themselves.
const heldHere = new Set<string>();
// What was last asked of the daemon per conversation, so a roster frame landing before its answer does not ask again.
const asked = new Map<string, boolean>();
watch(
    [unsentTabs, registry, sandboxKeepsDrafts] as const,
    ([tabs, agents, kept]) => {
        if (kept) {
            return;
        }
        for (const agent of agents) {
            const tab = tabs.get(agent.id);
            const holds = tab !== undefined;
            if (holds) {
                heldHere.add(agent.id);
            }
            if (holds === (agent.unsentAt !== undefined)) {
                asked.delete(agent.id);
                if (!holds) {
                    heldHere.delete(agent.id);
                }
                continue;
            }
            if ((!holds && !heldHere.has(agent.id)) || asked.get(agent.id) === holds) {
                continue;
            }
            asked.set(agent.id, holds);
            // A guest cannot write it; forgetting the ask lets the next change try again.
            void sandboxRpc.agents.unsent({ id: agent.id, at: holds ? (tab.at ?? Date.now()) : null }).catch(() => asked.delete(agent.id));
        }
    },
    { immediate: true },
);

// A finished, read chat stays in the rail until it has sat untouched this long (ms); a pinned one stays regardless.
const TIDY_AFTER_MS = 12 * 60 * 60 * 1000;

// Minutes are the tidy's resolution: a twelve-hour rule gains nothing from a finer clock. It runs only while some chat is
// done with, the only kind the tidy can let go. Detached: the rail's tidy is the window's, not any one component's.
// `run()` returns undefined only for a stopped scope; this one is never stopped.
// The wall clock the rail's tidy reads, the same in every sandbox.
const tidyClock = effectScope(true).run(() => useNow(() => fleet.value.some(doneWith), 60_000))!;

// The reader's last contact with a chat: its finish, their last read of it, or focus leaving it.
const touchedAt = (agent: FleetAgent, leftAt: number | undefined): number => Math.max(agent.updatedAt, agent.seenAt ?? 0, leftAt ?? 0);

/** Whether the rail may let this chat go: done with (doneWith) and untouched for TIDY_AFTER_MS. */
export const tidyDue = (agent: FleetAgent, leftAt: number | undefined, now: number): boolean =>
    doneWith(agent) && now - touchedAt(agent, leftAt) >= TIDY_AFTER_MS;

// The whole verdict each frame, never a diff: only the tab store knows which chats were kept or pinned since.
watch(
    () => {
        const strip = chatStrip.value;
        const leftAt = new Map(strip.tabs.map((tab) => [tab.id, tab.leftAt] as const));
        return fleet.value
            .filter((agent) => agent.id !== strip.active && tidyDue(agent, leftAt.get(agent.id), tidyClock.value))
            .map((agent) => agent.id);
    },
    (ids) => useChat().releaseDone(new Set(ids)),
);

// Whether the board may archive this card; not the same as being Finished, which trapped an errored agent with
// nothing to land in Attention forever. True unless the agent has a live turn or is still awaiting the user:
// - running: no, it's the live turn's worktree
// - stopping/dismissing: yes, the turn a person already ended; the card leaves on the press and the sandbox files it
//   once the stop has wound down (archive-press.ts), since a runtime that ignores the stop holds it there for seconds
// - draft: no registry entry to archive
// - awaiting/plan/question/permission: would bury the question
// - a message booked for later: yes, and the sandbox cancels it with the archive (the card's hint says so), since
//   filed away the conversation is done with and the message would only be refused there at its time
// - error/conflict/stopped/landed/idle: yes
export const canArchive = (agent: Pick<FleetAgent, "status" | "attention" | "archivedAt">): boolean =>
    agent.archivedAt === undefined && !unregistered(agent.status) && (!turnInFlight(agent) || endingByHand(agent)) && !awaitingUser(agent);

// What a press that does not name the card itself may file away (the lane's Clear, the children going with a parent):
// what canArchive allows less a conversation something carries on by itself (`next`), a message scheduled in it above
// all, whose cancel only a press on that card says, and less a stop still unwinding, which only that card's press waits on.
export const clearable = (agent: Pick<FleetAgent, "status" | "attention" | "archivedAt" | "next">): boolean =>
    canArchive(agent) && !turnInFlight(agent) && !goesBySelf(agent);

// What Clear on the Finished lane files away: every card there the board may archive, less a child whose parent is still
// at work. That child rides in its parent's tray as the parent's history (models/fleet/board/childFold.ts), and filing it alone
// would strip the tray and leave the child loose in the archive; the family goes together once the parent is done.
// A child whose stop its parent has moved past (agentStatus.heardByParent) is settled with its family as a Finished
// child is, though its own standing reads Attention: it holds nothing live, and it goes when the family goes, or it
// would be left loose in Attention with nobody under it to have heard it. So is one only its refused land holds there,
// which was its parent's to settle (underParent).
//
// `keeps` is what the board is narrowed to (boardScope), a person's own or a project's: Clear under "Mine" filed away
// everybody's (2026-12-28). A family goes by the conversation at its head, since a child may be nobody's or in no project
// and is its parent's all the same. `grouped` is the whole fleet even then, or a family would not be told whole.
export const clearableOf = (grouped: Record<FleetLane, readonly FleetAgent[]>, keeps: (agent: FleetAgent) => boolean = () => true): FleetAgent[] => {
    const everyone = [...grouped.attention, ...grouped.active, ...grouped.finished];
    const byId = new Map(everyone.map((agent) => [agent.id, agent] as const));
    const heard = (agent: FleetAgent): boolean => {
        const parent = byId.get(parentOf(agent.startedBy) ?? ``);
        if (parent === undefined) {
            return false;
        }
        const child = underParent(agent, parent);
        return laneOf(child) === `finished` || heardByParent(child, parent.updatedAt);
    };
    // Nor anything in a family with something still live in it: the board draws that family's card in the live lane, not in
    // Finished (childFold deals a family to the lane its children need), a child rides its eldest ancestor's card, and
    // filing any of them would leave the live one loose or strip its card's tray. Families are told apart by the eldest
    // ancestor the records name, walked up every generation and stopping at an id already met, so a record naming its own
    // descendant ends the walk. The head is the eldest still here: a parent filed before its child is named, and no more.
    const lineOf = (agent: FleetAgent): { readonly eldest: string; readonly head: FleetAgent } => {
        const seen = new Set([agent.id]);
        let [eldest, head] = [agent.id, agent];
        for (let id = parentOf(agent.startedBy); id !== undefined && !seen.has(id); id = parentOf(byId.get(id)?.startedBy)) {
            seen.add(id);
            eldest = id;
            head = byId.get(id) ?? head;
        }
        return { eldest, head };
    };
    const live = new Set([...grouped.attention.filter((agent) => !heard(agent)), ...grouped.active].map((agent) => lineOf(agent).eldest));
    return [...grouped.finished, ...grouped.attention.filter(heard)].filter((agent) => {
        const { eldest, head } = lineOf(agent);
        return clearable(agent) && keeps(head) && !live.has(eldest);
    });
};

// Final tiebreaker for Attention's and Finished's sorts (Active's own is board/activePhase.ts): without one, cards with
// equal `updatedAt` (common after a batch resume) swap places every tick. The id itself is arbitrary, chosen only to
// stay the same next frame.
const byId = (a: FleetAgent, b: FleetAgent): number => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

// One ordering for every Finished lane: a timeline, newest first. What a card still owes — a Land, a press, a check
// left unfinished — is drawn on the card and never moves it, since ranking by state made a two-hour-old branch
// outrank the session that had just ended, and a lane whose order does not track time cannot be read as a lane.
// Unsent words are the one exception: they exist only in this browser, so a fold really does lose them.
export const finishedLaneOrder = (a: FleetAgent, b: FleetAgent): number =>
    Number(b.unsent) - Number(a.unsent) || finishedRecency(b) - finishedRecency(a) || byId(a, b);

// Newest news first.
export const attentionLaneOrder = (a: FleetAgent, b: FleetAgent): number => b.updatedAt - a.updatedAt || byId(a, b);

// Splits a flat list into the board's three lanes, factored out of `fleet` so a narrowed board (a project, an owner) can
// apply the same rule to its own list without duplicating the sort.
export const laneGroups = (agents: readonly FleetAgent[]): Record<FleetLane, FleetAgent[]> => {
    const grouped: Record<FleetLane, FleetAgent[]> = { attention: [], active: [], finished: [] };
    for (const agent of agents) {
        grouped[laneOf(agent)].push(agent);
    }
    grouped.active.sort(activeLaneOrder);
    grouped.attention.sort(attentionLaneOrder);
    grouped.finished.sort(finishedLaneOrder);
    return grouped;
};

export const lanes = computed<Record<FleetLane, FleetAgent[]>>(() => laneGroups(fleet.value));

// By id, made once per change of the fleet: a page of rows asks for one agent each, and searching the fleet for every
// one of them grew with the square of it. Live first, since a detail page addressed by id must still find an archived
// agent; the archive half only populates once loadArchived has run.
const agentsById = computed(() => {
    const known = new Map<string, FleetAgent>();
    for (const agent of [...fleet.value, ...archived.value]) {
        if (!known.has(agent.id)) {
            known.set(agent.id, agent);
        }
    }
    return known;
});

/** An agent by its id, on the live roster or in the archive. */
export const agentById = (id: string): FleetAgent | undefined => agentsById.value.get(id);
