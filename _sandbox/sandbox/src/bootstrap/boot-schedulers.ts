import { learnBurnRates } from "../agent/run/spend/burn-wiring.js";
import { answerGrownAllowances } from "../usage/drift/allowance-grew.js";
import { servedModelRoles } from "../capabilities/extension-inventory/declared-roles.js";
import { startRuntimeHealth } from "../agent/providers/adapter-health.js";
import { followConnectedDrawing } from "../agent/run/images/image-backends.js";
import { onChildSettled,childTurnResult,isWorker,resultWords } from "../agent/subagents/child-records.js";
import { onJobEnded } from "../agent/tools/jobs/job-ended.js";
import { noteLinkCardSettled, noteLinkTurnAwaiting } from "../links/link-tasks.js";
import { notePersonOpening } from "../account-routing/person-opening.js";
import { childLandingWords, reportChildLanded } from "../conversations/land/child-lands.js";
import { draftHeldWork } from "../conversations/land/message/draft-ahead.js";
import { afterLanded } from "../agent/subagents/starting/child-after.js";
import { capacityNoticer } from "../agent/subagents/capacity-reopened.js";
import { type ChildReportDeps, owedReports, reportChildTurn } from "../agent/subagents/child-report.js";
import { reportPeerMessageOutcome } from "../conversations/recall/fleet-message-outcome.js";
import { onAccountReopened } from "../usage/serviceability/state-log.js";
import { watchCapacity,nudgeCapacity } from "../usage/serviceability/capacity-watch.js";
import { provideCapacityPorts } from "../usage/serviceability/capacity-feed.js";
import { LOAD_AWARE_PLACEMENT } from "../agent/providers/accounts/placement.js";
import { placementAsked } from "../agent/run/placement/remembered-account.js";
import { providerDegraded } from "../usage/serviceability/provider-health.js";
import { adoptChildTurn, childKillNote, childMovingOn } from "../agent/subagents/children.js";
import { createProjectDelivery, type ProjectDeliveryDeps } from "../conversations/land/project-delivery.js";
import { followProjectArrival } from "../git/remote/project-arrival.js";
import { landHeldForWake } from "../conversations/land/wake-held-land.js";
import { restingLand } from "../conversations/land/land-by-hand.js";
import { carryOnSettled } from "../conversations/land/rest/carry-on.js";
import { conversationProfile, worktreeOf } from "../conversations/registry/agents-store.js";
import { childActor, supervisorOf } from "../auth/principal.js";
import { opt } from "../opt.js";
import { passwordWakeOf } from "../needs/password-wake.js";
import { startWatchers } from "../agent/verification/watchers.js";
import { isApprovalRun } from "@intentic/sandbox-contract/policy/approvals-execution";
import { approvalsExecutorFor } from "../approvals/approvals-executor.js";
import { createAutomationsScheduler } from "../automations/scheduler.js";
import { startAccountOutbox } from "../account-routing/account-outbox.js";
import { registerReportKind } from "../account-routing/messages/report-kind.js";
import { reportIntakeOf } from "../account-routing/messages/report-intake.js";
import { startIdentityDomainChecks } from "../s2s/identity/identity-slice.js";
import { listenerMessageOf } from "../s2s/heard.js";
import { startS2s } from "../s2s/s2s-slice.js";
import { startS2sDirectory } from "../s2s/directory/directory-slice.js";
import { startContactCalls } from "../links/contacts/contact-calls.js";
import { startSharedFiles } from "../s2s/files/shared-files.js";
import { startContactTasks } from "../links/contacts/contact-tasks.js";
import { dispatchListenerMessage } from "../automations/listeners.js";
import { startPoolSignalsFor } from "../agent/providers/accounts/pool-signals.js";
import { createCiPoller } from "../ci/poller.js";
import { onCiMappingChange } from "../ci/mapping-changes.js";
import { backupDestinationWiring } from "./backup-wiring.js";
import { oneMoreAfter } from "../seams/gates/while-holds.js";
import { createOriginFollow, type OriginFollowDeps } from "../git/remote/follow-origin.js";
import { onReposOrRemotesMoved } from "../git/remote/remote-moves.js";
import { onSettingsFileChange } from "../settings/settings-store.js";
import { versionMainTree } from "../conversations/land/version-landed.js";
import { type BackupHandover, startBackupHandover } from "../conversations/land/settle/backup-handover.js";
import { followKeepWarm, stopKeepWarm } from "../agent/run/turn/cache-keepwarm.js";
import { clearDriftCache } from "../environment/drift.js";
import { followLiveEnvironment } from "../environment/live/live-environment.js";
import type { TurnProfile } from "@intentic/sandbox-contract/schemas/agent";
import type { BootPhase } from "./boot-phase.js";
import { wakeConversation } from "../hosts/audio/listening-wake.js";
import { wakeConversation as wakeForChange } from "../hosts/camera/watching-wake.js";
import { startPeriodic } from "@intentic/base/async";
import { inBackground } from "../system/background-git.js";
import { moveOwnListsOntoRungs } from "../automations/automation-save.js";
import { moveRoleListsOntoSetups } from "../roles/role-setup.js";
import { publicAddressOf } from "../env.config.js";
import { reportedPairings } from "../hosts/device-reports.js";
import { deviceReports } from "../hosts/enrollment/file-access.js";
import { liveTurnConversations } from "../conversations/actor/conversation-holdings.js";
import { hostRoomSource } from "../hosts/host-memory.js";
import { startHostReclaim } from "../hosts/reclaim/host-reclaim.js";
import { whileHostsConnected } from "../hosts/connected/while-hosts.js";
import { readCgroup } from "../system/resources/cgroup.js";
import { CI_DISK_EVERY_MS } from "../hosts/ci-disk/ci-disk-watch.js";
import { startGpuWatch } from "../hosts/gpu/gpu-watch.js";
import { batchMatters, gitMatters } from "../workspace/watch/batch-relevance.js";
import { subscribeRepoChanges } from "../workspace/watch/repo-watch.js";
import { announceUnwatchedWrite, subscribeUnwatchedWrites, subscribeWorkspaceChanges } from "../workspace/watch/workspace-watch.js";
import { onMachineWoke } from "../seams/sleep/machine-woke.js";
import { onRuntimeChange } from "../seams/runtime-feed.js";
import { projectDirOf } from "../system/project-dir.js";
import { startMemoryKillFollower } from "../agent/tools/jobs/memory-kills.js";
import { countLandsForRuns } from "../hosts/runs/run-builds.js";
import { startLandedExtensions } from "../extensions/landed-extensions.js";
import { startUnaskedExtensions } from "../extensions/unasked-extensions.js";
import { continueAfterContextStops } from "../loops/context-continue.js";
import { recordWhatTurnsLeftOpen } from "./left-open-wiring.js";
import { startOwnerBack } from "../agent/away/owner-back.js";
import { startPhoneRules } from "../phones/rules/phone-rules-watch.js";

// What a child's report reads off the daemon: the doors a wake goes through, the child's and parent's entries, how a
// killed runtime reads, and where the child's work went.
const childReportDeps = (services: BootPhase["services"], logger: BootPhase["logger"]): ChildReportDeps => ({
    doors: { turns: services.turns },
    logger,
    conversations: services.conversations,
    // A review or test an agent opened on its subagent's work reports to that agent, its supervisor (agents-store.ts
    // supervisorOf); one a person opened reports to the conversation whose work it judges (child-report.ts reportsTo).
    entryOf: (conversationId) => {
        const entry = services.agents.entry(conversationId);
        if (entry === undefined) {
            return undefined;
        }
        const supervisor = supervisorOf(entry.identity);
        const fresh = entry.identity.fresh;
        return { ...opt("startedBy", supervisor === undefined ? undefined : childActor(supervisor)), title: entry.social.title?.text, ...opt("fresh", fresh === undefined || fresh.by !== undefined ? undefined : { of: fresh.of, kind: fresh.kind }) };
    },
    profileOf: (conversationId) => {
        const entry = services.agents.entry(conversationId);
        return entry === undefined ? undefined : conversationProfile(entry);
    },
    killNote: (childId, failure) => childKillNote(services, childId, failure),
    landingOf: (childId) => childLandingWords(services.agents, childId),
    machineOf: (childId) => worktreeOf(services.agents.entry(childId))?.runner,
    movingOn: (childId) => childMovingOn(services.conversations, childId),
    resultOf: (childId, closing, finished) => resultWords(childTurnResult(services.conversations, childId, closing, finished)),
    worker: (childId) => isWorker(services.conversations, childId),
});

// Each workspace repo keeps up with the remote branch it tracks, so another writer's push reaches main within minutes
// rather than at the owner's next pull (`followOrigin` off, nothing is fetched), and whatever is saved and not yet on its
// remote goes there (git/remote/backup/backup-status.ts): hands-off once a repository is quiet and at boot once warmed up,
// hands-on only at the back-up rule's moment. The backup engine stops with the git slice. While hands-off, a problem an
// agent can settle is handed to one, once (conversations/land/settle/backup-handover.ts).
const startRemoteKeeping = ({ role, services, logger, shutdown }: Pick<BootPhase, "role" | "services" | "logger" | "shutdown">): void => {
    const handover = role.container ? startBackupHandover(services) : undefined;
    if (handover !== undefined) {
        shutdown.push(handover.stop);
    }
    const originFollow = createOriginFollow(originFollowDeps(services, logger, handover));
    shutdown.push(originFollow.stop);
    // A pressed push the remote refuses for having newer commits brings them in and goes again (git/ops/push-run.ts).
    services.pushRuns.catchUpWith(originFollow.catchUp);
    if (role.container) {
        inBackground("follow-origin", () => originFollow.start());
        // Back up now saves the main tree first, as an isolated turn's start does (version-landed.ts).
        services.backup.start({
            save: (repos) => versionMainTree(services, repos),
            settingsChanges: (listener) => onSettingsFileChange(services.sandboxSettings, listener),
            ...backupDestinationWiring(services, logger),
        });
    }
};

// A wake disarmed before it fired: the land its conversation's last close skipped for it runs now, if still due.
const landWhenWakeGoes =
    (services: BootPhase["services"]) =>
    (conversationId: string): void =>
        void landHeldForWake(services, conversationId);

// What following the remote reads off the daemon (git/remote/follow-origin.ts): the switch, and whether a turn is
// working in the main tree, whose files must not move under it.
const originFollowDeps = (services: BootPhase["services"], logger: BootPhase["logger"], handover: BackupHandover | undefined): OriginFollowDeps => ({
    workspace: services.workspace,
    enabled: async () => (await services.sandboxSettings.get()).followOrigin,
    mainTreeBusy: () =>
        services.agents.ids().some((id) => services.conversations.running(id) && services.agents.entry(id)?.placement.kind !== "worktree"),
    agentWorktrees: services.agentWorktrees,
    history: services.history,
    logger,
    gitEnv: services.daemonGitEnv,
    onRound: (results) => {
        services.backup.followed(results);
        handover?.followed(results);
    },
    // What can change whether there is anything to follow: a repo or a remote, and the setting.
    changes: (listener) => {
        const stops = [onReposOrRemotesMoved(listener), onSettingsFileChange(services.sandboxSettings, listener)];
        return () => {
            for (const stop of stops) {
                stop();
            }
        };
    },
});

// What delivering landed work to the owner's folder reads off the daemon (land/project-delivery.ts): the machines and
// what each reports of its folders (hosts/), and the names this sandbox goes by on them.
const projectDeliveryDeps = (services: BootPhase["services"]): ProjectDeliveryDeps => ({
    agents: services.agents,
    agentWorktrees: services.agentWorktrees,
    events: services.events,
    hostHub: services.hostHub,
    logger: services.logger,
    deviceReports: () => deviceReports(services),
    historyRoot: services.config.historyRoot,
    publicUrl: services.config.sandbox.publicUrl,
    platformId: publicAddressOf(services.config).sandboxId,
    pairingsOf: async (host) => await reportedPairings(services, host),
    // A machine connecting or dropping (`hosts`), or a reading of one landing with news (`devices`): the folders it pairs
    // are read off its reading.
    hostsChanged: (listener) =>
        onRuntimeChange((domains) => {
            if (domains.includes("hosts") || domains.includes("devices")) {
                listener();
            }
        }),
});

// Work landing in a project sandbox's folder goes to the folder on the owner's computer as well
// (land/project-delivery.ts): only on a sandbox made for one folder (system/project-dir.ts), and only from the daemon
// that owns the container.
const startProjectDelivery = ({ role, services, shutdown }: Pick<BootPhase, "role" | "services" | "shutdown">): void => {
    const name = projectDirOf(services.config);
    if (role.container && name !== undefined) {
        shutdown.push(inBackground("project-delivery", () => createProjectDelivery(projectDeliveryDeps(services)).start()));
        // And the folder's first copy is committed as it lands, so a fresh sandbox's review does not open on every file
        // the copy delivered (git/remote/project-arrival.ts).
        shutdown.push(
            inBackground("project-arrival", () =>
                followProjectArrival({
                    workspaceRoot: services.workspace.root,
                    name,
                    withRepoLock: services.agentWorktrees.withRepoLock,
                    subscribe: subscribeWorkspaceChanges,
                    // The review left the folder out while it landed; open windows read it again now it stands committed.
                    landed: announceUnwatchedWrite,
                    logger: services.logger,
                }),
            ),
        );
    }
};

// A process killed for memory (netd's guard, or the kernel inside the workload leaf), told to the conversation whose job
// it was and marked on that job (agent/tools/jobs/memory-kills.ts). Only the container's daemon: netd and the cgroup
// detector write memory-kills.jsonl only there, and a kill is told once.
const startMemoryKills = ({ role, services, logger, shutdown }: Pick<BootPhase, "role" | "services" | "logger" | "shutdown">): void => {
    if (role.container) {
        const follower = startMemoryKillFollower({
            historyRoot: services.config.historyRoot,
            conversations: services.conversations,
            activity: services.activity,
            logger,
        });
        shutdown.push(() => follower.stop());
    }
};

// What follows the container's own files rather than a turn: its folder's deliveries, and the memory kills netd and the
// cgroup detector write down.
const startContainerFeeds = (phase: Pick<BootPhase, "role" | "services" | "logger" | "shutdown">): void => {
    startProjectDelivery(phase);
    startMemoryKills(phase);
};

// Work between sandboxes, both halves (links/): a task a contact handed here says when a card holds it or lets it go (its
// turns are heard by its own subscriptions, links/contacts/contact-tasks.ts), and the tasks this sandbox handed out are back
// on their parents' rosters after a restart, so each parent still hears how its own ended.
const startLinks = ({ role, services, logger, shutdown }: Pick<BootPhase, "role" | "services" | "logger" | "shutdown">): void => {
    shutdown.push(services.events.subscribe("turn.awaiting", noteLinkTurnAwaiting));
    shutdown.push(services.events.subscribe("card.settled", (settled) => noteLinkCardSettled(services.conversations, settled)));
    // The words a person opened a turn with, which a redirect card offers on to the sandbox they were meant for.
    shutdown.push(services.events.subscribe("run.started", (started) => notePersonOpening(services.conversations, started)));
    if (role.container) {
        void services.linkedChildren.resume().catch((error: Error) => logger.warn({ err: error }, "handed-over tasks: not back on the roster"));
    }
};

// The keyrings on the owner's computers (secrets/device/): each read when its computer connects and every minute after,
// the sync mailbox between them carried every five, and the needs waiting on each and the connections hub's entries
// looked at again after every read.
// Only the daemon that owns the roots reads them, since what they say is kept under the auth root it owns.
const startKeyrings = ({ role, services, shutdown }: Pick<BootPhase, "role" | "services" | "shutdown">): void => {
    if (role.roots) {
        shutdown.push(services.deviceSecrets.start());
        shutdown.push(services.keyringNeeds.start(passwordWakeOf(() => services, services.logger)));
        // The connections hub's entries shared here, made into connections after every read (hub/).
        shutdown.push(services.connectionHub.start());
    }
};

// The automations pass: on its interval, at each moment it knows is due, and at once when a turn settles (a held wake
// waits for no live turn) or an automation is saved (a moment may fall inside this window).
const startAutomations = ({ role, services, shutdown }: Pick<BootPhase, "role" | "services" | "shutdown">): void => {
    const scheduler = createAutomationsScheduler(services);
    shutdown.push(() => scheduler.stop());
    if (role.container) {
        inBackground("automations", () => scheduler.start());
        // (2026-12-20) What automations carried before they ran on rungs of the model ladder, moved there once; no fire
        // waits on it, since a record not moved yet runs on the list it still holds (automation-save.ts).
        void inBackground("automations", () => moveOwnListsOntoRungs(services)).catch((error: Error) =>
            services.logger.warn({ err: error }, "automations: their own models were not moved onto rungs this start"),
        );
        // (2026-12-23) And what role cards carried before roles ran on setups; no turn waits on it either (role-setup.ts).
        void inBackground("roles", () => moveRoleListsOntoSetups(services, () => servedModelRoles(services))).catch((error: Error) =>
            services.logger.warn({ err: error }, "roles: their own models were not moved onto model setups this start"),
        );
        shutdown.push(services.events.subscribe("run.settled", scheduler.nudge));
        shutdown.push(services.automations.onSaved(scheduler.nudge));
    }
};

// Work held for memory looks again the moment a turn, a background job or a spawned child lets memory go, rather than
// at its next interval: measured before, a held heavy command waited ~2.5 s past the room being there (2026-10-20).
// Wired here, above both the workload budget and the agent layer, which the budget may not import.
const wireRoomWakes = (services: BootPhase["services"], logger: BootPhase["logger"], shutdown: BootPhase["shutdown"]): void => {
    const { events, resources, answerToHost, answerToReclaim } = services;
    const roomFreed = (): void => resources.changed();
    for (const stop of [events.subscribe("run.settled", roomFreed), onJobEnded(roomFreed), onChildSettled(roomFreed)]) {
        shutdown.push(stop);
    }
    // Heavy work also waits for the machine this sandbox runs on while that machine is short (2026-11-02).
    const hostSource = hostRoomSource(() => services);
    answerToHost(hostSource);

    // (2026-11-26) Targeted reclaim from this sandbox's cgroup when the host is under its low line, so the machine
    // agent's blanket drop_caches becomes a fallback instead of the first resort (host-reclaim.ts).
    const reclaim = startHostReclaim(logger, {
        hostSource,
        readCgroup: async () => readCgroup(),
        activeTurns: () => liveTurnConversations(services.conversations).length,
    });
    // A person's "Free memory" (POST /system/memory/reclaim) presses the same reclaim, so the two never run at once.
    answerToReclaim(reclaim);
    // Only while a computer is connected: the host's memory is its heartbeats', and without one there is no host to be short.
    shutdown.push(
        whileHostsConnected(
            () => services.hostHub.connected(),
            () => {
                // allow(product-polling): the host's memory arrives with each host heartbeat, and the peer hub offers no per-beat hook; a tick reads memory only unless the host is short, and only while a computer is connected.
                const reclaimTimer = setInterval(() => reclaim.tick(), 10_000);
                reclaimTimer.unref();
                return () => clearInterval(reclaimTimer);
            },
        ),
    );
};

// A spawned child's settled turn is its parent's news, delivered like a wake unless a parked `wait` took it; its parent
// reads as woken from the settle itself, which shows the child's ending before the report can be said (owedReports).
const wireChildReports = (services: BootPhase["services"], logger: BootPhase["logger"], shutdown: BootPhase["shutdown"]): ChildReportDeps => {
    const childReports = childReportDeps(services, logger);
    const owed = owedReports(childReports);
    shutdown.push(services.conversations.observe(owed.observer));
    shutdown.push(services.events.subscribe("run.settled", (settled) => reportChildTurn({ ...childReports, owed }, settled)));
    // After the report above, whose turn lands what the child brought: only a parent no report is on its way to is left.
    shutdown.push(services.events.subscribe("run.settled", ({ conversationId }) => carryOnSettled(services, conversationId, restingLand(services))));
    return childReports;
};

// Main's CI: the hooks its runs report through, and the poller for repos whose CI hook could not be registered; its
// first pass is a silent seed. (2026-11-26) Main's one fix agent is the pipelines extension's, which hears CI on its own
// event stream and resumes itself when its backend starts. The hooks are reconciled again when an account, the repo
// set or a remote moves (ci/mapping-changes.ts), and the poller runs while a pass leaves a repo unwired.
// What the container has beyond its image: the drift sweep (idle-only, allowed to fail, unref'd), and a build applied
// without a restart, whose ENV every program started from now on gets (environment/live/live-environment.ts).
const startEnvironmentWatches = ({ role, services, shutdown }: Pick<BootPhase, "role" | "services" | "shutdown">): void => {
    shutdown.push(() => services.driftSweep.stop());
    if (role.container) {
        shutdown.push(followLiveEnvironment({ createdHash: services.config.sandbox.environmentHash, logger: services.logger, changed: clearDriftCache }).stop);
        inBackground("drift-sweep", () => services.driftSweep.start());
    }
};

const startCi = ({ role, services, shutdown }: Pick<BootPhase, "role" | "services" | "shutdown">): void => {
    if (role.container) {
        inBackground("ci-hooks", () => services.ciHooks.start());
        const notice = oneMoreAfter(() =>
            services.ciHooks.noticeChange().catch((error: Error) => services.logger.warn({ err: error }, "ci: hook reconcile failed")),
        );
        shutdown.push(onCiMappingChange(() => void notice()));
    }
    const ciPoller = createCiPoller(services);
    shutdown.push(() => ciPoller.stop());
    if (role.container) {
        inBackground("ci-poller", () => ciPoller.start());
    }
};

// What crosses to the owner's other sandboxes: reports one could not take yet, retried until they land
// (account-routing/account-outbox.ts), the run-outs they met on the accounts this one holds, heard every five minutes
// (agent/providers/accounts/pool-signals.ts), this sandbox's own domains, checked daily (s2s/identity/), and its messages
// to contacts, retried until they land, with every contact told when its key changes (s2s/s2s-slice.ts). A report a
// contact sends goes to the issues inbox as one through the account door does (account-routing/messages/report-kind.ts). What a
// contact sends is heard by automations, through the same listener door as CI, and by nothing else (s2s/heard.ts).
const startAcrossSandboxes = (services: BootPhase["services"], shutdown: BootPhase["shutdown"]): void => {
    // Tasks a contact hands this sandbox and this sandbox's tasks to contacts (links/contacts/), heard before the outbox drains.
    shutdown.push(startContactTasks(services));
    // What a contact's calls answer: records, operating and a task's live view (links/contacts/contact-calls.ts).
    shutdown.push(startContactCalls(services));
    // Files shared between contacts: their `files.*` calls here, a word to each when what it is shared moved, and the
    // mirror of what each contact shares with this sandbox (s2s/files/shared-files.ts).
    shutdown.push(startSharedFiles(services));
    shutdown.push(startAccountOutbox(services));
    shutdown.push(startPoolSignalsFor(services));
    shutdown.push(startIdentityDomainChecks(services));
    shutdown.push(startS2s(services));
    // This sandbox's listing in the platform's directory, when a person turned it on: its card renewed and announced (s2s/directory/).
    shutdown.push(startS2sDirectory(services));
    shutdown.push(registerReportKind(services.s2s, { intake: reportIntakeOf(services), logger: services.logger }));
    shutdown.push(
        services.s2s.onHeard(async (heard) => {
            await dispatchListenerMessage(services, listenerMessageOf(heard, await services.s2s.contacts.list()));
        }),
    );
};

// The owner's computers' sound (hosts/audio/, 2026-12-01): their sources as PulseAudio sources while one is granted, a
// heard `wakeOn` continuing its conversation on that conversation's own routing, and any listening session the last
// daemon left running marked stopped, since none is resumed across a restart.
const startAudio = (services: BootPhase["services"], shutdown: BootPhase["shutdown"]): void => {
    shutdown.push(inBackground("audio-pulse", () => services.audioPulse.start()));
    const profileOf = (conversationId: string): TurnProfile | undefined => {
        const entry = services.agents.entry(conversationId);
        return entry === undefined ? undefined : conversationProfile(entry);
    };
    services.listening.useWake((ask) => wakeConversation({ profileOf, turns: services.turns }, ask));
    void services.listening.recover().catch((error: Error) => services.logger.warn({ err: error }, "listening: sessions left running could not be marked stopped"));
    // Their cameras (hosts/camera/, 2026-12-02) the same way: a kept change waking its conversation, and any watching
    // session the last daemon left running marked stopped.
    services.watching.useWake((ask) => wakeForChange({ profileOf, turns: services.turns }, ask));
    void services.watching.recover().catch((error: Error) => services.logger.warn({ err: error }, "watching: sessions left running could not be marked stopped"));
};

// Armed, not polled: the deadline is the item's own scheduledAt on disk, so dropping the timer loses nothing.
const startApprovals = ({ role, services, logger, shutdown }: Pick<BootPhase, "role" | "services" | "logger" | "shutdown">): void => {
    const approvalsExecutor = approvalsExecutorFor(services);
    shutdown.push(() => approvalsExecutor.stop());
    if (role.container) {
        const arm = (): void =>
            void approvalsExecutor.arm().catch((error: unknown) => logger.warn({ err: error }, "approvals executor not armed"));
        inBackground("approvals", arm);
        // What waits behind the items a turn was carrying out goes once that turn ends.
        shutdown.push(services.events.subscribe("run.settled", ({ conversationId }) => (isApprovalRun(conversationId) ? arm() : undefined)));
        // Its deadline is a timer, which a machine that slept rings late: armed again from the wall clock as it wakes.
        shutdown.push(onMachineWoke(arm));
    }
};

// "I'm leaving", on the Agents board, ends as the owner is back at the editor (agent/away/owner-back.ts). Only the
// container's daemon: a dev daemon beside it sees nobody at its editor and would hear every connection as a return.
const startAwayWatch = ({ role, services, shutdown }: Pick<BootPhase, "role" | "services" | "shutdown">): void => {
    if (role.container) {
        shutdown.push(startOwnerBack(services));
    }
};

// The disks of the computers that host CI runners, judged by their last heartbeats (hosts/ci-disk/ci-disk-watch.ts).
const startCiDisks = (services: BootPhase["services"]): (() => void) => {
    const restored = services.ciDisks.restore();
    return whileHostsConnected(
        () => services.hostHub.connected(),
        () => {
            // allow(product-polling): the disk rides each host heartbeat (30 s), the peer hub offers no per-beat hook, and
            // half of what is judged is that nothing was reported; only while a computer is connected.
            const rounds = startPeriodic({
                warmupMs: CI_DISK_EVERY_MS,
                everyMs: CI_DISK_EVERY_MS,
                run: async () => {
                    await restored;
                    await services.ciDisks.round();
                },
                onError: (error) => services.logger.warn({ err: error }, "ci disk: the computers' CI disks could not be judged; the next round tries again"),
            });
            return () => rounds.dispose();
        },
    );
};

// What the sandbox follows of the owner's computers: their sound and cameras, the disks CI fills on them, and those that
// go away and stay away, told once and cleared on return (hosts/away/computer-away.ts).
const startComputers = (services: BootPhase["services"], shutdown: BootPhase["shutdown"]): void => {
    startAudio(services, shutdown);
    shutdown.push(startCiDisks(services));
    const stopAway = services.computersAway.start(services.hostHub.watch, services.hostHub.connected());
    shutdown.push(() => void stopAway.then((stop) => stop()));
};

// What owes the workspace history a sweep: a write git could see, a repo appearing or going, or a write the daemon made
// where no watcher looks. The daemon's own state is written every few seconds and no snapshot holds it: heard here, it owed
// a sweep every minute of the day (2026-12-22: 3,000 checkouts swept for 97 snapshots taken).
const historyChanges = (changed: () => void): (() => void) => {
    const files = (paths: readonly string[]): void => {
        if (batchMatters(paths, gitMatters)) {
            changed();
        }
    };
    const stops = [subscribeWorkspaceChanges(files), subscribeRepoChanges(changed), subscribeUnwatchedWrites(changed)];
    return () => {
        for (const stop of stops) {
            stop();
        }
    };
};

// Each scheduler registers its stop whether or not this role starts it, so every role unwinds cleanly.
export const startBootSchedulers = ({ role, services, logger, shutdown }: BootPhase): void => {
    startAutomations({ role, services, shutdown });
    wireRoomWakes(services, logger, shutdown);

    // Open needs outlive every turn and every restart: their cards are told what they wait
    // on, answers a restart interrupted are delivered, and the checks against the world start.
    // gpu-run's state, and the host's GPU resets and crashes, ride the same start (hosts/gpu/, 2026-11-03).
    if (role.container) {
        shutdown.push(inBackground("needs", () => services.needs.start()));
        shutdown.push(inBackground("gpu-watch", () => startGpuWatch(services, logger)));
        startComputers(services, shutdown);
        shutdown.push(inBackground("phone-rules", () => startPhoneRules(services)));
        startAcrossSandboxes(services, shutdown);
    }
    // Payments a restart left open (signed, their outcome unknown) are reconciled a minute in, and while any stays open;
    services.walletReconcile.kick();
    // card purchases too, their end read from the platform and a live card's details fetched again (card-reconcile.ts).
    services.cardReconcile.kick();

    // Stop clears timers only; the watch journal survives for the next boot to restore. What a turn left running is
    // judged and handed to a watch by the turn's own close (agent/run/placement/turn-close.ts), which needs this bound. A
    // wake stopped before it fired lets the land its close skipped run after all (wake-held-land.ts).
    shutdown.push(inBackground("watchers", () => startWatchers(services, landWhenWakeGoes(services))));

    const childReports = wireChildReports(services, logger, shutdown);
    // A turn a peer's `agents message` opened that failed or is held is news to the peer that sent it, once.
    shutdown.push(services.events.subscribe("run.settled", (settled) => reportPeerMessageOutcome(services, settled)));
    // A turn that stopped on a large context with work open carries on fresh, or says it could (loops/context-continue.ts).
    shutdown.push(continueAfterContextStops(services));
    // What a turn's closing asks and what it says it left undone stay on its card until a later turn, a person or a land
    // settles them (conversations/left-open/left-open.ts).
    shutdown.push(recordWhatTurnsLeftOpen(services));
    // An account coming back is news to a parent waiting with children failed or paused on it (capacity-reopened.ts).
    shutdown.push(
        onAccountReopened(
            capacityNoticer({ conversations: services.conversations, doors: childReports.doors, profileOf: childReports.profileOf, logger }),
        ),
    );
    // Which is judged at the reopen a judgement saw ahead and on each new reading, not only when somebody asks.
    // The two halves of a provider's capacity this layer knows (capacity-feed.ts ports): where an unnamed turn would run,
    // by the one placement every turn takes (narrowed to one asker's loop and accounts for usage.placement), and whether
    // the provider itself is failing turns.
    shutdown.push(
        provideCapacityPorts({ placementOf: placementAsked(services), degradedOf: providerDegraded }),
    );
    shutdown.push(inBackground("capacity-watch", () => watchCapacity(services)));
    // A turn starting or ending moves a load-aware placement: where the next unnamed turn would run is said again.
    const placementMoved = (): void => LOAD_AWARE_PLACEMENT.forEach(nudgeCapacity);
    shutdown.push(services.events.subscribe("run.started", placementMoved));
    shutdown.push(services.events.subscribe("run.settled", placementMoved));
    // So is its work reaching the main tree, while the parent still supervises (child-lands.ts), and a turn that starts on
    // it without the parent, which the parent supervises like its own (children.ts adoptChildTurn).
    shutdown.push(services.events.subscribe("workspace", (event) => reportChildLanded(services, event)));
    // Work a turn leaves on its branch has its commit message written while it waits (draft-ahead.ts).
    shutdown.push(services.events.subscribe("workspace", draftHeldWork(services)));
    // A land may be what a subagent waiting after that one was held for (child-after.ts).
    shutdown.push(services.events.subscribe("workspace", afterLanded));
    shutdown.push(countLandsForRuns(services));
    // A land is the owner's yes to the workspace extensions it carried (extensions/landed-extensions.ts).
    shutdown.push(startLandedExtensions(services));
    // And under the owner's guardrails, their yes to every extension waiting for one (extensions/unasked-extensions.ts).
    shutdown.push(startUnaskedExtensions(services, () => liveTurnConversations(services.conversations).map((run) => run.conversationId)));
    shutdown.push(services.events.subscribe("run.started", (started) => adoptChildTurn(services, started)));
    startContainerFeeds({ role, services, logger, shutdown });
    startLinks({ role, services, logger, shutdown });
    startKeyrings({ role, services, shutdown });
    startAwayWatch({ role, services, shutdown });

    // A settled turn a person asked for arms a hold on its prompt cache where the sandbox decides it pays, and a land of
    // the conversation's work ends it; each hold sets its own deadline, so there is nothing to start, only timers to clear.
    shutdown.push(() => stopKeepWarm(services));
    if (role.container) {
        shutdown.push(followKeepWarm(services));
    }

    startApprovals({ role, services, logger, shutdown });
    startCi({ role, services, shutdown });

    startEnvironmentWatches({ role, services, shutdown });
    startRemoteKeeping({ role, services, logger, shutdown });

    shutdown.push(inBackground("runtime-health", () => startRuntimeHealth(services)));
    shutdown.push(inBackground("connected-drawing", () => followConnectedDrawing(services, (listener) => onSettingsFileChange(services.sandboxSettings, listener))));
    // Idle backstop: headroom is otherwise re-read only on a turn, refusal or screen.
    shutdown.push(inBackground("headroom", () => services.headroom.start()));
    shutdown.push(inBackground("burn-rates", () => learnBurnRates(services)));
    // A reading showing an allowance grew ahead of its reset (a plan upgraded, a reset given) takes back the spent allowances it answers.
    shutdown.push(inBackground("allowance-grew", () => answerGrownAllowances(services)));
    inBackground("history", () => services.history.start(historyChanges));
};
