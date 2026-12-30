import type { AgentChanges } from "@intentic/sandbox-contract/schemas/git/git";
import { observeLandFailure } from "../agent-status/landFailureTelemetry";
import { turnFailureTelemetry } from "../agent-status/turnFailureTelemetry";
import { invalidatePushedQueries } from "../../lib/pushInvalidation";
import { archiveAfter } from "@intentic/sandbox-contract/models/archive-copy";
import type { AgentSummary } from "@intentic/sandbox-contract/schemas/agents";
import type { AutomationApproval } from "@intentic/sandbox-contract/schemas/automations";
import { sandboxRef, sandboxScopeGuard, sandboxShallowRef, sandboxValue } from "@intentic/extension-api";
import { messageOr } from "@intentic/ui/async";
import { t } from "@intentic/ui/i18n";
import { computed, watch } from "vue";
import { agentTranscriptKey } from "../conversations/transcript/agentTranscript";
import { useChat } from "../conversations/run/useChat";
import { reportClient } from "../../app/clientDiagnostics";
import { buildId } from "../../app/buildEpoch";
import { reloadOnHotUpdate } from "../../app/hotReload";
import { onScreen } from "../../workbench/window/onScreen";
import { AGENT_REVIEW, rpcKey, rpcKeyAt } from "../../lib/queryKeys";
import { queryClient, UNPERSISTED } from "../../lib/queryPersistence";
import { type ProcedureOutput, sandboxRpc } from "../../client/sandbox/sandboxRpc";
import { useSandbox } from "../../client/sandbox/useSandbox";
import { readStoredRoster, writeStoredRoster } from "./storedRoster";
import type { FleetAgent } from "./useAgents-fleet";
import { observeRoster } from "../agent-status/sandboxClock";
import { isSealed, sealedTitle } from "../agent-status/sealView";
import { readSealsWith } from "../conversations/run/sealedReads";

// Daemon's agent registry mirrored: the roster pushed by /events, the archived half pulled separately, ordered by
// a revision line. Bottom of the fleet store's module graph; nothing here reads a module above it. All of it belongs
// to the daemon it came from, so it is sandbox-scoped: another daemon's archive must never offer restores here.

const { activeSandboxId } = useSandbox();

// Whether `registry` opened on a stored roster. Declared before it, since a sandbox switch refills the scope's values in
// the order they were declared: this one goes back to false, then the registry's own refill below says otherwise.
const rosterRemembered = sandboxRef(() => false);

// Shallow: writes replace the array wholesale; a deep ref would re-proxy every summary each frame. Opens on the stored
// roster, if any (storedRoster.ts); the first snapshot the stream sends replaces it whole.
export const registry = sandboxShallowRef<AgentSummary[]>(() => {
    const stored = readStoredRoster(activeSandboxId.value, buildId());
    rosterRemembered.value = stored !== undefined;
    return stored ?? [];
});

// Archive half of the fleet as last read or moved here; shallow like `registry`, and unbounded in size unlike it.
const filed = sandboxShallowRef<FleetAgent[]>(() => []);

// The archive as everything reads it: never a card the roster holds. The daemon also brings a card back without a
// restore from here (a message sent to an archived chat, another device), and says so only by listing it in the roster;
// drawn in both, the board's motion took the archive's copy for a card on its way out and left its row blank. Derived
// rather than pruned on a frame, so an archive read answering after that frame cannot put the card back either.
export const archived = computed<FleetAgent[]>({
    get: (previous) => {
        const live = new Set(registry.value.map((agent) => agent.id));
        const away = filed.value.filter((agent) => !live.has(agent.id));
        // A roster frame arrives about once a second; the same archive stays the same array for its readers.
        return previous !== undefined && sameEntries(previous, away) ? previous : away;
    },
    set: (next) => {
        filed.value = next;
    },
});
export const archiveLoading = sandboxRef(() => false);
// Why the last archive read failed, cleared by the next one that lands.
export const archiveFailure = sandboxRef<string | undefined>(() => undefined);

// Daemon's approvals queue as last read; kept separate since the stream never carries holds.
const heldRead = sandboxShallowRef<AutomationApproval[]>(() => []);

// Whether this sandbox's roster, and its held wakes, have been read at all since it became the active one. An empty
// `registry` is both "nothing is running" and "nothing heard yet", and a reader that tells news from what was already
// there (the browser tab's chime) needs the two apart, or every question waiting at load would ring as new.
export const rosterHeard = sandboxRef(() => false);
export const heldHeard = sandboxRef(() => false);

// Whether the board can draw this sandbox's sessions: heard from the stream, or remembered from the last visit. Until
// then the board holds only what this browser has by itself (its drafts), which reads as every other session gone.
export const rosterKnown = computed(() => rosterHeard.value || rosterRemembered.value);

// Holds a press here released that a read may still list; each retires on the first read without it (releaseHeld).
const releasing = sandboxShallowRef<ReadonlySet<string>>(() => new Set());

// The approvals queue as the board draws it: what the daemon holds, less what a press here has already let go.
export const heldWakes = computed<AutomationApproval[]>(() =>
    releasing.value.size === 0 ? heldRead.value : heldRead.value.filter((wake) => !releasing.value.has(wake.id)),
);

// Roster snapshots come from three sources (the stream, refresh(), local archive/restore); a full-replace lets
// whichever lands last win regardless of truth. Each snapshot carries the revision it was read at:
// - a snapshot older than the one already applied is dropped
// - a local add/remove holds as a pending intent until a snapshot at or past its own revision arrives

// Highest applied revision; -1 until the first snapshot, so a fresh connection accepts revision 0.
const appliedRev = sandboxValue(() => -1);

// The roster as the daemon last answered it at `appliedRev`, before this browser's own pending moves are laid over it:
// what a frame carrying only the changed cards is applied onto (applyRosterChanges).
const served = sandboxValue<AgentSummary[]>(() => []);

// Tags which connection the revision counter belongs to; a reconnect bumps it so a stale late read can't reapply it.
let epoch = 0;

// Ids locally added/removed from the board, held until `untilRev` applies. `present` is the summary to restore; a
// removal carries none.
interface PendingMove {
    readonly untilRev: number;
    readonly present?: AgentSummary;
}
const pending = sandboxValue(() => new Map<string, PendingMove>());

// Applies still-pending local moves on top of a server snapshot.
const withPending = (agents: AgentSummary[]): AgentSummary[] => {
    if (pending.value.size === 0) {
        return agents;
    }
    const kept = agents.filter((agent) => !pending.value.has(agent.id));
    const restored = [...pending.value.values()].flatMap((move) => (move.present === undefined ? [] : [move.present]));
    return [...kept, ...restored];
};

// Latches `registered` from the server's own list (before pending projection), so a tab stops being a draft even
// after archiving or a dropped stream removes the roster entry. Never for a chat whose conversation went with the
// message it took back (TakeBack.takingBack, unlatched by `unopened`): a frame can still list the old row after the
// answer, and filing the chat back under it stood an empty card in Finished. The first frame without it ends that.
const latchRegistered = (agents: readonly AgentSummary[]): void => {
    const known = new Set(agents.map((agent) => agent.id));
    for (const conversation of useChat().conversations.value) {
        const leaving = conversation.turn.back.takingBack.value !== undefined && !conversation.registered.value;
        if (!known.has(conversation.conversationId)) {
            if (leaving) {
                conversation.turn.back.takingBack.value = undefined;
            }
        } else if (!leaving) {
            conversation.registered.value = true;
        }
    }
};

export const snapshotFingerprint = (value: unknown): string => JSON.stringify(value);

// Each entry's fingerprint, taken once per object: a roster frame carries the whole roster, so comparing every held
// entry against its incoming one stringified both, for every agent, on every frame. An entry markSeen stamps in place
// has its fingerprint dropped with the stamp (markSeen, markAllSeen), so the next frame reads the entry as it now is.
const fingerprints = new WeakMap<object, string>();
export const fingerprintOf = (entry: object): string => {
    const known = fingerprints.get(entry);
    if (known !== undefined) {
        return known;
    }
    const taken = snapshotFingerprint(entry);
    fingerprints.set(entry, taken);
    return taken;
};

const registryStable = sandboxValue(() => new Map<string, AgentSummary>());

const stabilizeRegistry = (incoming: readonly AgentSummary[]): AgentSummary[] => {
    const nextIds = new Set<string>();
    const stabilized = incoming.map((agent) => {
        nextIds.add(agent.id);
        const cached = registryStable.value.get(agent.id);
        if (cached !== undefined && fingerprintOf(cached) === fingerprintOf(agent)) {
            return cached;
        }
        registryStable.value.set(agent.id, agent);
        return agent;
    });
    for (const id of registryStable.value.keys()) {
        if (!nextIds.has(id)) {
            registryStable.value.delete(id);
        }
    }
    return stabilized;
};

// Element-wise identity: true when a stabilized array holds exactly the same objects as before, so the ref (and
// its readers) is left untouched. Generic since useAgents-fleet asks the same question of its card view-models.
export const sameEntries = <T>(left: readonly T[], right: readonly T[]): boolean =>
    left.length === right.length && left.every((entry, at) => entry === right[at]);

// Single writer for the held list, holding it to the rule `registry` keeps: a re-read carrying the same holds
// leaves the array alone, since identity is the only change signal its readers get.
const setHeldWakes = (held: AutomationApproval[]): void => {
    heldHeard.value = true;
    if (releasing.value.size > 0) {
        const listed = new Set(held.map((wake) => wake.id));
        const still = [...releasing.value].filter((id) => listed.has(id));
        if (still.length < releasing.value.size) {
            releasing.value = new Set(still);
        }
    }
    if (snapshotFingerprint(held) !== snapshotFingerprint(heldRead.value)) {
        heldRead.value = held;
    }
};

const unrelease = (id: string): void => {
    if (!releasing.value.has(id)) {
        return;
    }
    const rest = new Set(releasing.value);
    rest.delete(id);
    releasing.value = rest;
};

// Retires every intent the server has now absorbed, then re-projects what remains.
const applySnapshot = (agents: AgentSummary[], rev: number): void => {
    for (const [id, move] of pending.value) {
        if (rev >= move.untilRev) {
            pending.value.delete(id);
        }
    }
    // One event per server failure transition (a land's, a turn's, a way out's answer), independent of how many cards or
    // hovers are mounted.
    for (const agent of agents) {
        const review = queryClient.getQueryData<AgentChanges>(rpcKey(`agents.diff`, { id: agent.id }));
        observeLandFailure(agent, activeSandboxId.value, review?.conflicts);
        turnFailureTelemetry.observe(agent, activeSandboxId.value);
    }
    latchRegistered(agents);
    rosterHeard.value = true;
    const next = stabilizeRegistry(withPending(agents));
    if (sameEntries(registry.value, next)) {
        return;
    }
    registry.value = next;
};

// Records a local move and paints it immediately; held until a roster reaching `rev` (the daemon's own revision
// for the mutation) arrives, no timers or fixed windows.
export const holdPending = (moves: readonly { id: string; present?: AgentSummary }[], rev: number): void => {
    for (const move of moves) {
        pending.value.set(move.id, move.present === undefined ? { untilRev: rev } : { untilRev: rev, present: move.present });
    }
    registry.value = withPending(registry.value.filter((agent) => !pending.value.has(agent.id)));
};

// Moves cards off (no `present`) or onto the board before the daemon answers, held at +Infinity since there is no
// revision yet. The rollback undoes every move but the ids in `keep` (confirmed), and only while its own hold stands.
export const moveAhead = (moves: readonly { id: string; present?: AgentSummary }[]): ((keep?: ReadonlySet<string>) => void) => {
    const before = registry.value.filter((agent) => moves.some((move) => move.id === agent.id));
    holdPending(moves, Number.POSITIVE_INFINITY);
    const mine = new Map(moves.map((move) => [move.id, pending.value.get(move.id)]));
    return (keep) => {
        const undone = new Set(
            moves.filter((move) => keep?.has(move.id) !== true && pending.value.get(move.id) === mine.get(move.id)).map((move) => move.id),
        );
        for (const id of undone) {
            pending.value.delete(id);
        }
        if (undone.size > 0) {
            registry.value = withPending([
                ...registry.value.filter((agent) => !undone.has(agent.id)),
                ...before.filter((agent) => undone.has(agent.id)),
            ]);
        }
    };
};

// One agent's review (AGENT_REVIEW) in the box `at` names, undefined for the active one. `{ id }` partially matches every
// file diff's input; those are filed UNPERSISTED, and the mark sits before the box in the key, so it must be named.
export const agentReviewKeys = (id: string, at?: string): readonly unknown[][] =>
    AGENT_REVIEW.map((procedure) => {
        const marks = procedure === `agents.fileDiff` ? [UNPERSISTED] : [];
        return at === undefined ? rpcKey(procedure, { id }, ...marks) : rpcKeyAt(at, procedure, { id }, ...marks);
    });

// Invalidates the pull-only review on any status change, since that is the daemon settling something about the
// agent's work. An id never seen before also counts, in case its outcome landed while no stream was up.
const invalidateStaleWork = (agents: readonly AgentSummary[]): void => {
    const held = new Map(registry.value.map((agent) => [agent.id, agent.status]));
    for (const agent of agents) {
        if (held.get(agent.id) !== agent.status) {
            for (const queryKey of agentReviewKeys(agent.id)) {
                void invalidatePushedQueries(queryClient, { queryKey });
            }
            // Same signal invalidates the transcript too: the daemon writes a turn's record only once it settles.
            void invalidatePushedQueries(queryClient, { queryKey: agentTranscriptKey(agent.id) });
        }
    }
};

// Applies a roster snapshot from the stream or an explicit read; dropped if it predates what's already held,
// since an out-of-order answer is a regression, not news. `live`: a frame of the events stream, as it happened.
// The roster a frame carries, written into this box's `agents.list` read where one is already held: an extension's view
// that reads the fleet by its contract (the pipelines board's fix agents) then moves with the stream instead of waiting
// for its own poll (2026-10-20). Only an entry someone already read is touched, and only its roster: the held wakes it
// also carries are not in the frame.
const mirrorRosterRead = (agents: AgentSummary[], rev: number): void => {
    queryClient.setQueryData<ProcedureOutput<`agents.list`>>(rpcKey(`agents.list`), (held) =>
        held === undefined ? undefined : { ...held, agents, rev },
    );
};

export const setAgents = (agents: AgentSummary[], rev: number, live = false): void => {
    if (rev < appliedRev.value) {
        return;
    }
    // Only a frame of a stream already following the roster restamps as it happens. A connection's first snapshot, and a
    // read, are compared against a roster that stood still for as long as the stream was gone (a sleep), which would
    // read every restamp in between as that much clock skew.
    const asItHappened = live && appliedRev.value >= 0;
    invalidateStaleWork(agents);
    // Ids that left the roster by another hand than this browser's (daemon sweep, another device); local moves are
    // excluded via `pending`. Triggers an archive-list refresh and closes their chat tabs.
    const incoming = new Set(agents.map((agent) => agent.id));
    const gone = (id: string): boolean => !incoming.has(id) && !pending.value.has(id);
    const departed = new Set(registry.value.filter((agent) => gone(agent.id)).map((agent) => agent.id));
    if (departed.size > 0) {
        void loadArchived();
        useChat().closeRetired(departed);
    }
    // The first roster this window hears also answers for the tabs it opened on: a chat archived while the window was
    // shut or reloading left a roster it never held (the stored one is whichever window was hidden last), so no frame
    // departs it, and its tab came back with the standing its card had, often Attention. Only this box's, since only
    // this box's roster lists them. The archive is not re-read for these: nothing about it changed just now, and the
    // chat list reads it for any registered chat it cannot place.
    if (!rosterHeard.value) {
        const away = useChat()
            .conversations.value.filter(
                (conversation) =>
                    conversation.registered.value &&
                    conversation.box.value === undefined &&
                    !departed.has(conversation.conversationId) &&
                    gone(conversation.conversationId),
            )
            .map((conversation) => conversation.conversationId);
        if (away.length > 0) {
            useChat().closeRetired(new Set(away));
        }
    }
    appliedRev.value = rev;
    served.value = agents;
    // Every conversation this frame restamped is a reading of the sandbox's clock (sandboxClock.ts).
    if (asItHappened) {
        observeRoster(registry.value, agents);
    }
    applySnapshot(agents, rev);
    mirrorRosterRead(agents, rev);
    // Attaches a tab opened before its turn existed to the turn now running (workflow step, wake, another device).
    useChat().attachStarted(new Set(agents.filter((agent) => agent.status === `running`).map((agent) => agent.id)));
};

// The cards running turns moved since the daemon's roster at `since`, sent in place of the whole roster to a connection
// that asked for changes; each upserts its card by id, and a card leaving the board only ever comes as a whole roster.
// Applies onto any roster held from `since` on, since the cards are every one that moved after it: a read answering
// mid-burst (the hello's, a return to the window) moved the held revision past `since` without missing anything. One
// held from before `since` missed a frame in between, and is read back as a disagreeing beat is.
export const applyRosterChanges = (changed: readonly AgentSummary[], rev: number, since: number): void => {
    if (rev <= appliedRev.value) {
        return;
    }
    if (since > appliedRev.value) {
        auditRoster(rev);
        return;
    }
    const moved = new Map(changed.map((agent) => [agent.id, agent]));
    const roster = served.value.map((agent) => moved.get(agent.id) ?? agent);
    const held = new Set(roster.map((agent) => agent.id));
    setAgents([...roster, ...changed.filter((agent) => !held.has(agent.id))], rev, true);
};

// Drops per-connection state on a mere disconnect: the revision line and pending moves, keeping the painted roster
// until the reconnect's snapshot overwrites it. A sandbox switch drops everything here with the scope.
export const desyncRegistry = (): void => {
    pending.value.clear();
    registryStable.value.clear();
    appliedRev.value = -1;
    epoch += 1;
};

// Marks an agent seen: stamps `seenAt` on the daemon's own entry optimistically, then persists; a failed write
// only means the badge returns next frame.
export const markSeen = (id: string): void => {
    const entry = registry.value.find((agent) => agent.id === id);
    if (entry === undefined) {
        return;
    }
    entry.seenAt = Date.now();
    fingerprints.delete(entry);
    void sandboxRpc.agents.seen({ id }).catch((cause: unknown) => {
        console.warn("Could not mark the agent seen", cause);
        return undefined;
    });
};

// Clears every unread badge at once, instead of requiring a click through each card.
export const markAllSeen = (): void => {
    const now = Date.now();
    for (const agent of registry.value) {
        agent.seenAt = now;
        fingerprints.delete(agent);
    }
    void sandboxRpc.agents.seenAll().catch((cause: unknown) => {
        console.warn("Could not mark all agents seen", cause);
        return undefined;
    });
};

// An open tab adopts the registry's title unconditionally: the daemon never promotes a title that would overwrite
// a rename, and rename() moves the tab's own title on the press.
const appliedTitles = new Map<string, string | undefined>();

// Detects a title change via per-entry lookup, no per-frame allocation. A shrunk roster isn't caught by lookups
// alone, so a count mismatch forces a full rebuild of the memo (also correct for a reset to empty).
const titlesMoved = (entries: readonly AgentSummary[]): boolean => {
    let moved = false;
    for (const agent of entries) {
        if (!appliedTitles.has(agent.id) || appliedTitles.get(agent.id) !== agent.title) {
            appliedTitles.set(agent.id, agent.title);
            moved = true;
        }
    }
    if (appliedTitles.size === entries.length) {
        return moved;
    }
    appliedTitles.clear();
    for (const agent of entries) {
        appliedTitles.set(agent.id, agent.title);
    }
    return true;
};

// A conversation sealed from this reader is never read (its gate stands in its chat's place): the sessions ask the roster.
readSealsWith((conversationId) => isSealed(registry.value.find((agent) => agent.id === conversationId)));

watch(registry, (entries) => {
    if (!titlesMoved(entries)) {
        return;
    }
    const { conversations } = useChat();
    for (const agent of entries) {
        const conversation = conversations.value.find((candidate) => candidate.conversationId === agent.id);
        // A conversation sealed from this reader is called what it is, so a title the tab learned before the seal goes.
        const title = isSealed(agent) ? sealedTitle() : agent.title;
        // An entry with no title yet (turn not started) must not blank a tab that already named itself.
        if (title !== undefined && conversation !== undefined && conversation.title.value !== title) {
            conversation.title.value = title;
        }
    }
});

// A roster snapshot can be lost silently (revision guard, a dead consumer, a hot reload), freezing the board until
// reload. The heartbeat carries the daemon's last-sent revision; any mismatch triggers one refresh() and adopts
// the daemon's line. Free when they already agree; at most one audit runs at a time.
let auditing: Promise<void> | undefined;

export const auditRoster = (rev: number): void => {
    if (rev === appliedRev.value) {
        return;
    }
    // Logged once per occurrence (deduped) so a silent repair leaves a trace in logs/client.jsonl.
    reportClient(`fleet.roster-behind`, `the roster missed a snapshot and was read back`, {
        level: `warn`,
        fields: { held: appliedRev.value, beat: rev },
    });
    if (rev < appliedRev.value) {
        appliedRev.value = -1;
    }
    auditing ??= refresh().finally(() => {
        auditing = undefined;
    });
};

// Explicit registry pull for the hello (systemEvents, mainly to refill held wakes, which the stream never populates) and
// pull-to-refresh; steady state rides /events.
export const refresh = async (): Promise<void> => {
    const issuedAt = epoch;
    const current = sandboxScopeGuard();
    let body: ProcedureOutput<`agents.list`>;
    try {
        body = await sandboxRpc.agents.list();
        // allow(silent-catch): Keep the last roster during an outage; the event stream refreshes it on reconnect.
    } catch {
        // Leave the last roster; the events stream repaints on reconnect.
        return;
    }
    // Stale: issued to a connection since replaced (`epoch`) or to another sandbox; its revision can't be trusted as
    // a high-water mark.
    if (issuedAt !== epoch || !current()) {
        return;
    }
    // The answer of whoever reads the fleet by its contract too: the pipelines' badge starts by asking for this very list.
    queryClient.setQueryData<ProcedureOutput<`agents.list`>>(rpcKey(`agents.list`), body);
    // Goes through setAgents, not a raw assignment, so a slow read can't undo a newer frame from the stream.
    setAgents(body.agents, body.rev);
    setHeldWakes(body.held);
};

// Re-reads the roster when this window regains focus (onScreen) while the daemon is reachable: connection gaps at
// sleep or backgrounding otherwise sit unnoticed until the watchdog reconnects. One request per return;
// module-scoped like the unread watch, since the badge is a session-wide fact, not a per-route one.
const { reachable } = useSandbox();
watch([onScreen, reachable] as const, ([looking, live], [wasLooking]) => {
    if (looking && !wasLooking && live) {
        void refresh();
    }
});

// Approves or rejects a held wake through the automations routes' own verbs; the row leaves on the press and a refusal
// puts it back. The trailing refresh() is the read that retires the release, and repaints whatever else moved.
export const releaseHeld = async (id: string, verb: `approve` | `reject`): Promise<void> => {
    releasing.value = new Set(releasing.value).add(id);
    try {
        await sandboxRpc.automations[verb]({ id });
    } catch (error) {
        unrelease(id);
        throw error;
    }
    void refresh();
};

// Archived agents are absent from the live /events roster on purpose, keeping it scoped to in-flight work. Pulled
// instead, at points something could have changed it: board mount, opening the archive, the daemon reconnecting,
// or an id leaving the roster by another hand (setAgents).

// Concurrent callers (several mounted panes asking at once) share one in-flight request instead of each replacing
// the array. A caller arriving after it settles gets its own fresh request, and so does the first one after a switch:
// joining the outgoing sandbox's read would hand this one that daemon's archive.
const archiveInFlight = sandboxValue<Promise<void> | undefined>(() => undefined);

// The archive as the daemon last answered it, and the tag it named that copy by. The next read says which copy is held
// and is answered what changed in it, laid over these very cards, so one that did not change stays the same object to
// everything drawn from it. Kept apart from `filed`, which a press here moves before the daemon has answered.
const archiveCopy = sandboxValue<{ readonly tag?: string | undefined; readonly agents: readonly FleetAgent[] }>(() => ({ agents: [] }));

// Widened to FleetAgent here: nothing archived is unread; an open entry gets its live fields from `fleet` instead.
const asFiled = (agent: AgentSummary): FleetAgent => Object.assign(agent, { open: false, unread: false, unsent: false });

export const loadArchived = async (): Promise<void> => {
    const current = sandboxScopeGuard();
    archiveInFlight.value ??= (async () => {
        archiveLoading.value = true;
        const copy = archiveCopy.value;
        let answer: ProcedureOutput<`agents.archived`>;
        try {
            answer = await sandboxRpc.agents.archived(copy.tag === undefined ? undefined : { since: copy.tag });
        } catch (error) {
            // Leave whatever was listed last, and say why: an empty archive view would claim nothing was ever filed.
            if (current()) {
                archiveFailure.value = messageOr(error, t(`agents.useAgentsRegistry.couldntReadArchive`));
            }
            return;
        } finally {
            if (current()) {
                archiveLoading.value = false;
                archiveInFlight.value = undefined;
            }
        }
        if (!current()) {
            return;
        }
        archiveFailure.value = undefined;
        const agents = archiveAfter(copy.agents, { ...answer, agents: answer.agents.map(asFiled) });
        archiveCopy.value = { tag: answer.tag, agents };
        if (!sameEntries(filed.value, agents)) {
            archived.value = [...agents];
        }
    })();
    await archiveInFlight.value;
};

// One roster per window: a hot update re-executes this module while the stream keeps writing to the old instance,
// freezing the board. The revision audit can't fix this since the heartbeat reaches that same stale object; only a
// reload can.
// The roster as last heard, written on the way out (storedRoster.ts): when the page hides, and when the reader
// switches to another sandbox, which is the way out of this one. Called for a switch before the scope resets, while
// `registry` still holds the sandbox being left, so the id is the one being left too, not the active one.
export const saveRoster = (sandboxId = activeSandboxId.value): void => {
    if (sandboxId === undefined || !rosterHeard.value) {
        return;
    }
    writeStoredRoster(sandboxId, buildId(), registry.value);
};
if (`document` in globalThis) {
    document.addEventListener(`visibilitychange`, () => {
        if (document.visibilityState === `hidden`) {
            saveRoster();
        }
    });
    globalThis.window?.addEventListener(`pagehide`, () => saveRoster());
}

reloadOnHotUpdate(import.meta.hot);
