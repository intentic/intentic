import { invalidatePushedQueries } from "../../../lib/pushInvalidation";
import { resetSandboxScope } from "@intentic/extension-api";
import { fileBoundQueryKeys, isUnversionedStatePath, staleQueryKeys } from "@intentic/sandbox-contract/state/workspace-state";
import { staleRuntimeQueryKeys } from "@intentic/sandbox-contract/state/runtime-state";
import { type RefsChanged, refusalsOf, type SystemEvent } from "@intentic/sandbox-contract/events/system-events";
import { type AccountUsage, AccountUsageWireSchema, type LegacyAccountUsage } from "@intentic/sandbox-contract/schemas/providers/plan-limits";
import { adoptProjectScope } from "../../../app/projectScope";
import { contributedFileBindings } from "../../../workbench/workspace-events/fileBindings";
import { emitFilesChanged } from "../../../workbench/workspace-events/fileEvents";
import { emitRefsChanged, emitReposChanged } from "../../../workbench/workspace-events/repoEvents";
import { dropEditBuffers } from "../../../models/workspace/files/useEditBuffers";
import { desyncAgents } from "../../../models/fleet/useAgents";
import { agentReviewKeys, auditRoster, refreshAgents, registry } from "../../../models/fleet/useAgents-registry";
import { parentOf } from "../../../models/agent-status/ownership";
import { capacityReconnected, setAccountUsage, setProviderCapacity, setProviderRefusals } from "../../../models/providers/providerAccounts";
import { placementsStale } from "../../../models/providers/capacity/daemonPlacement";
import { refreshCapacity } from "../../../models/conversations/accounts/useChat-accounts";
import { useChat } from "../../../models/conversations/run/useChat";
import { draftsMoved } from "../../../models/conversations/drafts/composerDrafts";
import { agentReviewPrefixes, pushedKeys, rpcPrefix } from "../../../lib/queryKeys";
import { queryClient } from "../../../lib/queryPersistence";
import { throttleTrailing } from "../../../lib/throttleTrailing";
import { setPresenceUsers } from "../../../workbench/presence/usePresence";
import { landingNow } from "../../../models/changes/landing";
import { applyTreeChanged, markCheckoutChanged, markDerivedChanged, markWorkspaceChanged, worktreeMovedRecently } from "../../../models/workspace/changes/useWorkspaceLive";
import { agentScope } from "../../../app/workspaceScope";
import { dropKeptRoster, rosterAfterBoot, rosterFrame } from "./bootRoster";
import { daemonRebuilt, dropSandboxLocalState, sandboxQueryPredicate, workspaceReplaced } from "./systemEventRouting";
import { daemonReady, setDaemonBoot } from "../../../client/sandbox/useDaemonBoot";
import { setDaemonRoutesFor, supportsRoute } from "../../../client/sandbox/useDaemonRoutes";
import { setUploadEncodings } from "../../../client/sandbox/daemon/uploadEncodings";
import { setVoiceCodecs } from "../../../client/sandbox/daemon/voiceCodecs";
import { setRecordsSwitches } from "../../../client/sandbox/daemon/recordedSwitches";
import { heardRuntimeDomains, setPushedDomains } from "../../../client/sandbox/daemon/runtimePushes";
import { setDaemonVersion } from "../../../client/sandbox/daemon/useDaemonVersion";
import { useSandbox } from "../../../client/sandbox/useSandbox";

// Routes a daemon `/events` frame to whatever it invalidates; connection liveness lives elsewhere (see
// useSandboxLiveness). The switch is exhaustive over the `SystemEvent` union, so an unhandled frame kind is a
// compile error.

// Throttle for review refetches; each one walks every repo and runs `git status` per repo.
export const CHANGES_REFRESH_MS = 1000;

// Which agents' reviews the next rescan reads again: all of them in every box, or only the conversations a ref move
// named, in the box that heard it. Gathered across the throttle's window, so its trailing run reads what every call
// in it asked for.
let reviewsDue: `every` | { readonly sandboxId: string; readonly ids: Set<string> } | undefined;

const rescan = throttleTrailing(() => {
    const due = reviewsDue;
    reviewsDue = undefined;
    // Nothing worth reading while a land is applying: the patch is half in the tree, and the scan would take the git
    // subprocesses the land is waiting on. useChanges refetches once the lease clears, every review included.
    if (landingNow.value) {
        return;
    }
    for (const key of pushedKeys([`git`, `changes`])) {
        void invalidatePushedQueries(queryClient, { queryKey: key });
    }
    const reviews = due === `every` ? agentReviewPrefixes : [...(due?.ids ?? [])].flatMap((id) => agentReviewKeys(id, due?.sandboxId));
    for (const queryKey of reviews) {
        void invalidatePushedQueries(queryClient, { queryKey });
    }
}, CHANGES_REFRESH_MS);

// A review compares the agent's branch against this tree, not just its own commits, so a tree change reads every one
// again, whole (`ids` undefined); a move of some conversations' own refs reads only theirs.
const refreshChanges = (scope?: { readonly sandboxId: string; readonly ids: ReadonlySet<string> }): void => {
    if (scope === undefined || reviewsDue === `every` || (reviewsDue !== undefined && reviewsDue.sandboxId !== scope.sandboxId)) {
        reviewsDue = `every`;
    } else {
        reviewsDue ??= { sandboxId: scope.sandboxId, ids: new Set() };
        for (const id of scope.ids) {
            reviewsDue.ids.add(id);
        }
    }
    rescan();
};

/* WHOSE REVIEWS A REF MOVE REACHES. Every agent's commit writes its own branch in the git dir every agent shares, and
   reading every review again for it re-read up to forty of them per commit, each a few git processes per repo
   (2026-11-06: 56,925 git processes in 13 hours on review reads). The daemon names the conversations when their own refs
   were all that moved: their reviews go stale, and those of the children that land into their checkout, which measure
   against it (the sandbox's land-target.ts). Anything else (the main line, a named branch, a fetch), or a daemon that does
   not say, reaches every review. */
const reviewsReachedBy = (event: RefsChanged): ReadonlySet<string> | undefined => {
    if (event.conversations === undefined) {
        return undefined;
    }
    const moved = new Set(event.conversations);
    const reached = new Set(moved);
    for (const agent of registry.value) {
        const parent = parentOf(agent.startedBy);
        if (parent !== undefined && moved.has(parent)) {
            reached.add(agent.id);
        }
    }
    return reached;
};

// Whether a replaced workspace is the one in view, whose scope starts over; the storage sweep runs for any sandbox.
const { activeSandboxId } = useSandbox();

// Every frame kind must decide whether a missed frame needs an announcement beyond query invalidation. Snapshot
// channels reconcile through the connection's snapshots and reads; these channels hold plain refs or extension-owned state.
const reconnectChannels = {
    hello: undefined,
    heartbeat: undefined,
    boot: undefined,
    presence: undefined,
    accountUsage: undefined,
    providerRefusal: undefined,
    // A restarted daemon numbers its capacities from one again, so what is held is replaced by the next one heard whatever
    // its number; the whole picture is read again too, which also drops a provider whose last account went meanwhile. A
    // daemon that no longer judges capacity (a rollback) leaves the door on the account lists, readings and refusals.
    capacity: () => {
        capacityReconnected(supportsRoute(`usage.capacity`));
        void refreshCapacity();
    },
    agents: undefined,
    agentsChanged: undefined,
    runtimeChanged: undefined,
    reposChanged: () => emitReposChanged([]),
    refsChanged: () => emitRefsChanged([]),
    derivedChanged: () => markDerivedChanged([]),
    workspaceChanged: () => emitFilesChanged([]),
    treeChanged: () => markWorkspaceChanged([]),
    // Names no file when missed, as the shared tree's batches don't; a viewer following one renews its watch and hears
    // the next write (useFollowCheckout).
    checkoutChanged: undefined,
} satisfies Record<SystemEvent["kind"], (() => void) | undefined>;

// A (re)connection, which is the one frame that reconciles rather than invalidates: everything pushed-only has to be
// refetched here, since frames that landed while this browser was away are simply gone.
const applyHello = (event: Extract<SystemEvent, { kind: `hello` }>, sandboxId: string): void => {
    // Workspace replaced (recreated under the same id) or daemon rebuilt into a differently-shaped one; either makes the
    // cached workspace state stale.
    const replaced = workspaceReplaced(sandboxId, event.workspaceId);
    const rebuilt = daemonRebuilt(sandboxId, event.build);
    // A replaced workspace is a new sandbox scope under the same id: its remembered tabs, folders and drafts are swept
    // first, so the scope reads nothing back from storage, and the rest of this hello fills it like any first connect.
    if (replaced) {
        dropSandboxLocalState(sandboxId);
        if (activeSandboxId.value === sandboxId) {
            resetSandboxScope();
        }
    }
    // A project sandbox opens on its own folder, unless a scope is already stored for it; after the sweep above, so a
    // replaced workspace starts on it again.
    if (event.projectDir !== undefined) {
        adoptProjectScope(sandboxId, event.projectDir);
    }
    // A new connection may restart the daemon's revision counter; reset here so a lower revision isn't dropped as stale.
    desyncAgents();
    // Wakes held for approval arrive only via GET /agents, never the stream, so refetch them explicitly on every hello.
    void refreshAgents();
    // Route surface gates features for the rest of this connection; shapes ride the same frame.
    setDaemonRoutesFor(sandboxId, event.routes, event.shapes, event.surface, { rawRoutes: event.rawRoutes, rawFingerprints: event.rawFingerprints, prints: event.prints });
    // Whether an upload may go gzipped: only to a daemon that names the coding.
    setUploadEncodings(event.uploadEncodings);
    // Whether the voice sockets may speak Opus: only to a daemon that names it.
    setVoiceCodecs(event.voiceCodecs);
    // Whether the record says which turn switched provider, account, loop or model, or the chat's own divider must.
    setRecordsSwitches(event.recordsSwitches);
    // Which runtime domains this daemon pushes: a read one reaches keeps no timer of its own (runtimePushes.ts).
    setPushedDomains(event.pushes);
    // Which release answers, held against the oldest this app supports: below it, one page says so (SandboxGate).
    setDaemonVersion(event.build, event.surface);
    // Daemon boot state, needed before other daemon queries are allowed to fire this tick.
    setDaemonBoot(event.boot);
    dropKeptRoster();
    // Drafts written on another device while this browser was away, and this browser's own written while it could not
    // reach the sandbox, meet here.
    draftsMoved();
    // Between events a cached read is taken as true (staleTime, queryPersistence), which makes a (re)connect the one
    // moment that has to distrust every one of them: frames that landed while this browser was away are gone, and a
    // cache hydrated from disk can be hours old. What is on screen refetches now; the rest is marked for its next
    // mount. This covers file- and runtime-bound keys too; the announcements below reconcile state outside this
    // cache. Ahead of the reset below, so a replaced workspace still gets the stronger treatment.
    void invalidatePushedQueries(queryClient, { refetchType: `active` });
    // A rebuild leaves the scope alone, since `/work` is unchanged; either way the cached reads go.
    if (replaced || rebuilt) {
        // Reset, not remove, so active observers refetch rather than render empty.
        void queryClient.resetQueries({ predicate: sandboxQueryPredicate(sandboxId) });
    }
    // An empty batch means "something changed, unspecified" through each channel's normal announcement path.
    for (const announce of Object.values(reconnectChannels)) {
        announce?.();
    }
    // A frame missed while away may have been the one a wait was waiting on (a run settling): each looks again.
    heardRuntimeDomains(event.pushes ?? []);
};

// Paths the daemon saw change on disk, or the unnamed batch that stands for "something moved and I cannot say what".
const applyWorkspaceChanged = (event: Extract<SystemEvent, { kind: `workspaceChanged` }>): void => {
    markWorkspaceChanged(event.paths);
    // Keys are core's table unioned with what activated extensions declare; an inactive extension contributes nothing.
    // An empty path list means the daemon truncated the batch, so it invalidates every file-bound key, not none.
    const stale = event.paths.length === 0 ? fileBoundQueryKeys(contributedFileBindings()) : staleQueryKeys(event.paths, contributedFileBindings());
    for (const key of stale.flatMap((name) => pushedKeys([name]))) {
        void invalidatePushedQueries(queryClient, { queryKey: key });
    }
    // Same frame, announced for rail badges with no mounted query; sent even for an empty batch, the largest change
    // there is.
    emitFilesChanged(event.paths);
    // Skipped during a streaming turn to avoid hammering `git status` on every write; useChanges covers it at
    // stream-end. An unnamed batch is exempt: it is the daemon saying it cannot name what moved (a truncated burst, a
    // reconnect, a check whose build rewrote tracked files under a dir the watcher prunes), and the review has no other
    // way to hear it — skipping one leaves whatever was read mid-write standing as the answer. A batch made only of
    // machine state git never tracks (the daemon's privacy ledger and usage records, rewritten every few seconds under
    // load) moves nothing a review reads, and each one used to rescan every repo.
    if (event.paths.length === 0 || (!useChat().streaming.value && event.paths.some((path) => !isUnversionedStatePath(path)))) {
        refreshChanges();
    }
};

// What a provider's accounts can serve, as frames carry it: the stores the verdict door reads (usageStatus.ts).
type ProviderFrame = Extract<SystemEvent, { kind: `accountUsage` | `providerRefusal` | `capacity` }>;
const PROVIDER_FRAMES: ReadonlySet<SystemEvent["kind"]> = new Set([`accountUsage`, `providerRefusal`, `capacity`]);
const isProviderFrame = (event: SystemEvent): event is ProviderFrame => PROVIDER_FRAMES.has(event.kind);

// Older daemons still emit flat `{ windows }` readings on `/events`, which `sandboxAnswerSchema` skips for streams.
const wireUsage = (usage: AccountUsage | LegacyAccountUsage | undefined): AccountUsage | undefined =>
    usage === undefined ? undefined : `groups` in usage ? usage : AccountUsageWireSchema.parse(usage);

const applyProviderFrame = (event: ProviderFrame): void => {
    switch (event.kind) {
        case `accountUsage`:
            // Newest reading wins into the shared usage map every account UI reads (providerAccounts.usageByAccount).
            setAccountUsage(event.provider, event.account, wireUsage(event.usage));
            return;
        case `providerRefusal`:
            // Every refusal the provider still has on file, replacing what this window held for it.
            setProviderRefusals(event.provider, refusalsOf(event), event.switchOffs);
            return;
        case `capacity`:
            // The provider's capacity as the daemon just judged it, the verdict door's source while held; where the daemon
            // would place an unnamed turn may have moved with it, so every placement asked of the provider is read again.
            setProviderCapacity({
                ...event.capacity,
                accounts: event.capacity.accounts.map((entry) =>
                    entry.usage === undefined ? entry : { ...entry, usage: wireUsage(entry.usage) },
                ),
            });
            placementsStale(event.capacity.provider);
            return;
    }
};

/** Routes one typed `/events` frame to whatever it makes stale. */
export const applySystemEvent = (event: SystemEvent, sandboxId: string): void => {
    if (isProviderFrame(event)) {
        applyProviderFrame(event);
        return;
    }
    switch (event.kind) {
        case `hello`:
            applyHello(event, sandboxId);
            return;
        case `heartbeat`:
            // A heartbeat means this connection has nothing queued, so the roster reconciles itself against this
            // revision
            // (auditRoster). A booting daemon's is not compared: its roster is being kept, not missed (bootRoster.ts).
            if (daemonReady.value) {
                auditRoster(event.rev);
            }
            return;
        case `boot`:
            // Boot frame is a full snapshot, not a diff, like the roster frames.
            setDaemonBoot({ ready: event.ready, startedAt: event.startedAt, steps: event.steps });
            rosterAfterBoot();
            return;
        case `presence`:
            setPresenceUsers(event.users);
            return;
        case `agents`:
        case `agentsChanged`:
            // Roster is versioned, not last-frame-wins: it races GET /agents and this browser's own optimistic
            // archive/restore (see useAgents.ts). Kept while the daemon boots (bootRoster.ts).
            rosterFrame(event);
            return;
        case `runtimeChanged`:
            // What waits on a domain rather than a cached read (a git run being followed) hears it here.
            heardRuntimeDomains(event.domains);
            // No roster in the frame: invalidation only reaches queries someone is observing, so an idle tab pays
            // nothing.
            for (const key of staleRuntimeQueryKeys(event.domains).flatMap(pushedKeys)) {
                // Drafts are no cached query: the store this browser keeps them in reads its own back (composerDrafts.ts),
                // unless every move the frame counts is one this window made.
                if (key.join(`/`) === `drafts`) {
                    draftsMoved(event.draftsGeneration);
                    continue;
                }
                void invalidatePushedQueries(queryClient, { queryKey: key });
            }
            return;
        case `reposChanged`:
            // Watcher never sees `.git` paths, so no workspaceChanged batch covers this; the daemon diffs its own repo
            // discovery.
            void invalidatePushedQueries(queryClient, { queryKey: rpcPrefix(`panels.list`) });
            void invalidatePushedQueries(queryClient, { queryKey: rpcPrefix(`git.remoteRepos`) });
            // Extensions own their own caches; this only announces the new set (see workbench/workspace-events/repoEvents).
            emitReposChanged(event.repos);
            return;
        case `refsChanged`: {
            // Refs moved (commit, checkout, branch, tag, rebase) outside this tab; three things go stale:
            // - the Changes review, since ahead/behind and staged files move with refs, and the agents' reviews it reaches
            // - the Checkpoints timeline
            // - open editor buffers, only if the worktree itself moved
            const reached = reviewsReachedBy(event);
            refreshChanges(reached === undefined ? undefined : { sandboxId, ids: reached });
            void invalidatePushedQueries(queryClient, { queryKey: rpcPrefix(`history.list`) });
            void invalidatePushedQueries(queryClient, { queryKey: rpcPrefix(`git.remoteRepos`) });
            // The starter site's one-commit log, which says whether somebody built on it (useUnbackedWork).
            void invalidatePushedQueries(queryClient, { queryKey: rpcPrefix(`git.log`) });
            if (worktreeMovedRecently()) {
                dropEditBuffers();
            }
            // Extensions own their own caches; this only announces that a ref moved (see workbench/workspace-events/repoEvents).
            emitRefsChanged(event.repos);
            return;
        }
        case `derivedChanged`:
            // Only the derived-text surfaces care, and they hold a ref rather than a query: a rendering is read by path
            // on demand, never cached per file, so there is no key to invalidate here.
            markDerivedChanged(event.paths);
            return;
        case `workspaceChanged`:
            applyWorkspaceChanged(event);
            return;
        case `treeChanged`:
            applyTreeChanged(event);
            return;
        case `checkoutChanged`:
            // A conversation's own copy, which the shared tree's frames never name: what a reader follows there
            // (useFollowCheckout) is read again in that copy.
            markCheckoutChanged(event.paths, agentScope(event.agent));
            return;
    }
};
