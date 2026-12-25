import { join } from "node:path";
import { missingRunnerCapabilities } from "@intentic/sandbox-contract/protocol/doors/runner-protocol";
import { RUNNER_RECLAIM_HOURS } from "@intentic/sandbox-contract/schemas/offload";
import { panelKeyOf } from "@intentic/sandbox-contract/session-names";
import { dockerPruneChore, pruneRunnerDocker } from "../capabilities/handlers/docker-prune.js";
import { createDockerStorage } from "../capabilities/handlers/docker-storage.js";
import { parkedRefRetentionChore } from "../conversations/land/parked-ref-retention.js";
import { sweepAgedAgents, sweepHeldCheckouts, sweepQuietCheckouts } from "../conversations/registry/archive.js";
import { runnerCheckoutByAge, sweepCheckoutsOverCap } from "../conversations/registry/quiet-checkouts/quiet-checkouts.js";
import { cargoWarmRoot, retireAllWarmSnapshots } from "../conversations/worktrees/cargo-warm.js";
import { overlaysRoot } from "../conversations/worktrees/isolation.js";
import { type BuildOutputReaper, createBuildOutputReaper } from "../conversations/registry/build-output-sweep/build-output-reaper.js";
import { reapTmpCargoTargets } from "../conversations/worktrees/build-outputs/tmp-cargo-targets.js";
import { runningJobsOf } from "../agent/tools/jobs/background-jobs.js";
import { browserOutputDir } from "../browser/cast/browser-artifacts.js";
import { pruneTurnRecordings } from "../browser/media/recordings.js";
import { deleteAgedConversations } from "../conversations/registry/transcript-retention.js";
import { cacheDirsOf, rawOutputDirsOf, removeAgedCaptures, RETENTION_KINDS, type RetentionDeps, type RetentionPass, runRetentionSweep } from "../retention/retention-sweep.js";
import { unopenedNotesChore } from "../notes/unopened-notes.js";
import { orphanCheckoutsChore } from "../conversations/worktrees/orphan-checkouts.js";
import { branchCheckoutsChore } from "../conversations/worktrees/branches/branch-checkouts.js";
import { liveBranchStarts } from "../conversations/land/branch/branch-repos.js";
import { gitGcChore } from "../git/ops/git-gc.js";
import { gitMaintenanceChore } from "../git/ops/maintenance.js";
import { clearStaleGitLocks, staleGitLocksChore } from "../git/ops/stale-git-locks.js";
import { logsRoot, pruneLogFiles } from "../logs/log-files.js";
import { type Chore, DAY_MS, HOUR_MS, startChoreClock } from "../system/chore-clock.js";
import { trashSweepChore } from "../system/resources/storage/trash-sweep.js";
import { packageStoresChore } from "../system/resources/storage/package-stores-chore.js";
import { nixCleanChore } from "../environment/nix/nix-clean-chore.js";
import { referenceClonesChore, referenceClonesRelief } from "../system/resources/storage/reference-shelf/reference-clones.js";
import { busySessions, coldSessionsChore, type ColdSessionsDeps, sweepColdSessions } from "../sessions/cold-sessions.js";
import { sharedClaudeStore } from "../sessions/session-store.js";
import { listedSessionIds } from "../sessions/sessions.js";
import { readHistorySpace } from "../system/resources/storage/checkout-admission.js";
import { hostRejection } from "../system/resources/storage/disk-room/disk-room.js";
import { type PressureRelief, startDiskPressureWatch } from "../system/resources/storage/disk-pressure.js";
import { reapBelowByShare } from "../system/resources/storage/disk-room/disk-share.js";
import { activeDiskStorage, readLastStorageScan, resolveStorageRoots } from "../system/resources/storage/disk-storage.js";
import { storageScanChore } from "../system/resources/storage/weekly-scan/storage-scan-chore.js";
import { expireLeftovers, leftoversRelief } from "../system/resources/storage/pressure-reliefs.js";
import { handedBack, runnerReclaimChore } from "../runners/reclaim/runner-reclaim.js";
import { CHILD_CHECKOUT_IDLE_GRACE_MS, idleChildCheckoutsRelief, retireIdleChildCheckouts } from "../agent/subagents/checkouts/child-checkout-retirement.js";
import { mainIncrementalRelief } from "../conversations/worktrees/build-outputs/main-incremental.js";
import { mainStaleOutputRelief } from "../conversations/worktrees/build-outputs/main-stale-output.js";
import { orphanedOutputsChore } from "../conversations/worktrees/build-outputs/orphaned-outputs.js";
import { baseCheckoutsOf } from "../conversations/worktrees/bases/base-checkouts.js";
import { publishRuntimeChange } from "../seams/runtime-feed.js";
import { diskLow, unlandedWork } from "../push/notifications.js";
import { unlandedWorkChore } from "../conversations/recall/fleet-left-off.js";
import { type ReapPolicy, reapFinishedSessions } from "../terminal/terminal-session.js";
import { pruneStore } from "../workspace/watch/state-janitor.js";
import type { BootPhase } from "./boot-phase.js";
import { OPERATORS } from "../push/push-audience.js";
import { worktreeOf } from "../conversations/registry/agents-store.js";
import { manageDeviceSandbox } from "../hosts/device-reports.js";
import { dropUnusedInstalls } from "../hosts/enrollment/file-access.js";
import { runnerUpdatesChore } from "../system/updates/runner-updates.js";
import { drainRunner } from "../runners/fleet/runner-drain.js";
import { version } from "../version.js";

// Persist housekeeping cadence in chore-clock.ts across restarts: git maintenance, storage/trash, dockerd and retention sweeps.
// Log results; git upkeep waits for no running turn, build output is swept per checkout (archive.ts) and dockerd cleanup never starts an idle engine.
// Retention runs hourly (restore points daily) and after settings changes; all-zero settings disable data retention.
// Scratch belongs to boot-sweeps, agent-* sessions to the reaper; keep unfinished queued jobs even if all panes are dead.
const reapPolicyOf = ({ services }: BootPhase): ReapPolicy => ({
    keep: (session: string): boolean => services.terminalRun.running(session),
    finishedRunAt: (session: string): number | undefined => {
        const key = panelKeyOf(session);
        return key === undefined ? undefined : services.processes.runOf(key)?.finishedAt;
    },
});

const BUILD_OUTPUT_SWEEP_MS = 15 * 60_000;

// The tick interval: how soon a changed retention setting takes effect.
const RETENTION_SETTINGS_EVERY_MS = 5 * 60_000;

const retentionDepsOf = ({ config, logger, services }: BootPhase): RetentionDeps => ({
    settings: async () => (await services.sandboxSettings.get()).retention,
    now: Date.now,
    logger,
    transcripts: (now, maxAgeMs) => deleteAgedConversations(services, now, maxAgeMs),
    history: services.history,
    vault: services.privacyShield.vault,
    images: services.privacyShield.images,
    cacheDirs: async () => cacheDirsOf(services.workspace.root),
    rawOutputDirs: () => rawOutputDirsOf(config.historyRoot),
    listening: (what, before) => services.listening.expire(what, before),
    cameraFrames: async (before) => [...(await services.watching.expire(before)), ...(await services.cameraSnapshots.expire(before))],
    browserRecordings: (before) => pruneTurnRecordings(browserOutputDir(services.workspace.root), { before }),
    screenshots: (before) => removeAgedCaptures(services.workspace.root, before, services.namedArtifacts.all),
    activity: (before) => services.activity.expire(before),
    // Every pass that deleted something, or tried and failed, goes on the audit trail: what kind, how far back, how many
    // went, and the deleted conversations' ids (never anything they said), so an office can show what retention erased and
    // when. A pass that found nothing is no deletion, and the hourly ones would write twenty-four of them a day.
    record: (pass) => {
        if (pass.deleted === 0 && pass.failed === undefined) {
            return;
        }
        services.audit.record({
            actor: { kind: "system", reason: "retention sweep" },
            action: "retention.delete",
            target: pass.kind,
            details: retentionAuditDetails(pass),
        });
    },
});

// What a retention pass leaves on the audit trail: the window, the count, and the ids of deleted conversations. A type
// alias rather than an interface, since the record's details take any plain object.
type RetentionAuditDetails = { days: number; before: number; deleted: number; failed?: number; ids?: string[] };

const retentionAuditDetails = (pass: RetentionPass): RetentionAuditDetails => {
    const details: RetentionAuditDetails = { days: pass.days, before: pass.before, deleted: pass.deleted };
    if (pass.failed !== undefined) {
        details.failed = pass.failed;
    }
    if (pass.ids !== undefined && pass.ids.length > 0) {
        details.ids = [...pass.ids];
    }
    return details;
};

const dataRetentionChores = (phase: BootPhase): Chore[] => {
    const deps = retentionDepsOf(phase);
    const hourly = RETENTION_KINDS.filter((kind) => kind !== "restorePoints");
    // What the settings read last time; the first look only notes them, since the hourly and daily runs cover a boot.
    let seen: string | undefined;
    return [
        { name: "data-retention", everyMs: HOUR_MS, run: async () => void (await runRetentionSweep(deps, hourly)) },
        { name: "data-retention-restore-points", everyMs: DAY_MS, run: async () => void (await runRetentionSweep(deps, ["restorePoints"])) },
        {
            name: "data-retention-settings",
            everyMs: RETENTION_SETTINGS_EVERY_MS,
            run: async () => {
                const now = JSON.stringify(await deps.settings());
                const changed = seen !== undefined && seen !== now;
                seen = now;
                if (changed) {
                    await runRetentionSweep(deps);
                }
            },
        },
    ];
};

// One reaper per daemon, so the sweep and the disk-pressure watch share its memory of what is already emptied.
let reaper: BuildOutputReaper | undefined;
const reaperOf = ({ config, services }: BootPhase): BuildOutputReaper =>
    (reaper ??= createBuildOutputReaper({
        archive: services,
        worktreesRoot: join(config.historyRoot, "worktrees"),
        overlaysRoot: overlaysRoot(config.historyRoot),
        runningJobs: (id) => runningJobsOf(services.conversations, id).length,
    }));

// A pass that freed checkouts' shared-Cargo layers unpinned the snapshots they read; the unused ones go now rather than
// at the next turn's setup (cargo-warm.ts retireAllWarmSnapshots). Nothing to do where no snapshot was ever made.
const retireUnpinned = async ({ config, logger }: BootPhase, swept: number): Promise<void> => {
    if (swept === 0) {
        return;
    }
    const retired = await retireAllWarmSnapshots({ store: cargoWarmRoot(config.historyRoot), overlays: overlaysRoot(config.historyRoot), now: Date.now() });
    if (retired.length > 0) {
        logger.info({ retired: retired.length }, "storage: retired shared Cargo snapshots no checkout reads any more");
    }
};

export const retentionChores = (phase: BootPhase): Chore[] => {
    const { config, logger, role, services } = phase;
    return [
        ...(role.roots ? dataRetentionChores(phase) : []),
        // Notes no conversation opened in a long while (notes/note-life.ts); a runner keeps none of its own.
        ...(role.roots ? [unopenedNotesChore(services)] : []),
        // What arrived from outside, let go once no agent could still flag it (blocks/).
        ...(role.roots ? [{ name: "blocks-inputs", everyMs: DAY_MS, run: () => services.blocks.expire() }] : []),
        ...(role.roots
            ? [
                  {
                      name: "agents-aged-archive",
                      everyMs: HOUR_MS,
                      // agentRetentionDays 0 disables.
                      run: async (): Promise<void> => {
                          const { agentRetentionDays, heldCheckoutDays } = await services.sandboxSettings.get();
                          await sweepAgedAgents(services, Date.now(), agentRetentionDays * DAY_MS);
                          const runningJobs = (id: string): number => runningJobsOf(services.conversations, id).length;
                          await sweepHeldCheckouts(services, Date.now(), heldCheckoutDays * DAY_MS, runningJobs);
                          // Zero is the owner saying no checkout is taken back while its conversation stands: not for their number either.
                          if (heldCheckoutDays > 0) {
                              await sweepCheckoutsOverCap(services, Date.now(), runningJobs);
                          }
                      },
                  },
                  {
                      name: "agents-build-outputs",
                      // Often enough that a landed checkout's output goes about an hour after the land.
                      everyMs: BUILD_OUTPUT_SWEEP_MS,
                      // No sandbox-wide quiet moment: each checkout is judged by its own conversation (archive.ts).
                      run: async (): Promise<void> => retireUnpinned(phase, (await reaperOf(phase).sweep(Date.now())).length),
                  },
                  {
                      name: "settled-child-checkouts",
                      everyMs: BUILD_OUTPUT_SWEEP_MS,
                      // Children keep a short warm window for follow-up sends; then their work stays on parked branch refs.
                      run: async (): Promise<void> => {
                          const retired = await retireIdleChildCheckouts(services, { now: Date.now(), graceMs: CHILD_CHECKOUT_IDLE_GRACE_MS });
                          if (retired > 0) {
                              logger.info({ retired }, "subagents: retired idle child checkouts; work remains on their branches");
                          }
                      },
                  },
                  // Base checkouts no live conversation asked for in a day (conversations/worktrees/bases/base-checkouts.ts).
                  { name: "base-checkouts", everyMs: HOUR_MS, run: async (): Promise<void> => void (await baseCheckoutsOf(services).sweep(Date.now())) },
                  { name: "state-aged", everyMs: HOUR_MS, run: () => services.files.trash.sweep(Date.now()) },
                  // Root-scoped: a guest sharing the history root prunes nothing.
                  { name: "log-retention", everyMs: HOUR_MS, run: () => pruneLogFiles(logsRoot(config.historyRoot)) },
              ]
            : []),
        ...(role.container
            ? [
                  { name: "finished-terminal-sessions", everyMs: HOUR_MS, run: () => reapFinishedSessions(reapPolicyOf(phase)) },
                  // A crashed turn's /tmp scratch (system/boot/reaping/scratch-sweep.ts); the reaper's minute pass carried it before.
                  { name: "tmp-scratch", everyMs: HOUR_MS, run: () => services.reaper.sweepScratch() },
                  // Cargo targets agents pointed into the container's /tmp, which no checkout sweep sees.
                  { name: "tmp-cargo-targets", everyMs: HOUR_MS, run: async () => void (await reapTmpCargoTargets({ root: "/tmp", now: Date.now(), logger })) },
              ]
            : []),
        // The apps' state between turns as well, so the owner's own changes get the hourly and daily points retention
        // keeps, and a boot finds a snapshot for the first turn to link to. Only where this daemon owns both the
        // container's home and the history store the snapshots go to (app-state/app-state.ts).
        ...(role.roots && role.container
            ? [
                  { name: "app-state-snapshot", everyMs: HOUR_MS, run: async () => void (await services.appState.take("schedule")) },
                  // The same two: the records are on /history, and authorized_keys, derived from them, in the home. Not in a
                  // start's first hour, before a sandbox that was itself off has heard from them (hosts/enrollment/file-access.ts).
                  { name: "unused-computers", everyMs: DAY_MS, when: () => process.uptime() * 1000 > HOUR_MS, run: (sinceMs?: number) => dropUnusedInstalls(services, sinceMs) },
              ]
            : []),
    ];
};

const choresOf = (phase: BootPhase): Chore[] => {
    const { config, logger, role, services, traits } = phase;
    return [
        ...retentionChores(phase),
        ...(role.roots
            ? [
                  gitMaintenanceChore({ workspace: services.workspace, logger }),
                  staleGitLocksChore({ historyRoot: config.historyRoot, logger, conversations: services.conversations }),
                  gitGcChore({ workspace: services.workspace, logger, conversations: services.conversations }),
                  parkedRefRetentionChore({
                      workspace: services.workspace,
                      agents: services.agents,
                      agentWorktrees: services.agentWorktrees,
                      conversations: services.conversations,
                      logger,
                  }),
                  trashSweepChore({ historyRoot: config.historyRoot, units: services.conversationUnits, transcripts: services.transcripts, logger }),
                  // Every pnpm store the Storage card lists, through its own clean: never while an install runs.
                  packageStoresChore({
                      roots: () => resolveStorageRoots(services.workspace.root, config.historyRoot),
                      prune: (storeDir) => pruneStore(storeDir, logger),
                      logger,
                  }),
                  // What the disk holds, measured weekly for the pressure warning and the Storage card.
                  storageScanChore({ storage: activeDiskStorage }),
                  // The Nix profile down to its current generation, and the store to what something uses.
                  nixCleanChore({ workspaceRoot: services.workspace.root, logger }),
                  // Full clones on the reference shelf turned blobless, as the skill asks them to be cloned.
                  referenceClonesChore({ roots: () => resolveStorageRoots(services.workspace.root, config.historyRoot), logger }),
                  // Claude sessions nobody touched in a week, compressed in place; every reader thaws one first.
                  coldSessionsChore(coldSessionsDepsOf(phase)),
                  orphanCheckoutsChore({
                      historyRoot: config.historyRoot,
                      worktreesRoot: join(config.historyRoot, "worktrees"),
                      registry: services.agents,
                      owners: services.conversationUnits.owners,
                      logger,
                  }),
                  branchCheckoutsChore({ branchCheckouts: services.branchCheckouts, targeted: () => liveBranchStarts(services.agents), logger }),
                  // Installs and builds of packages gone from the main checkout, which nothing else removes and which unfenced
                  // checkouts were once given as ghost mounts.
                  orphanedOutputsChore({ main: services.workspace.root, worktreesRoot: join(config.historyRoot, "worktrees"), logger }),
                  // Its `when` holds it on any sandbox that is no runner.
                  runnerReclaimChoreOf(phase),
              ]
            : []),
        ...(role.container ? [dockerPruneChore({ processes: services.processes, conversations: services.conversations, logger })] : []),
        // Work stopped and never landed for a day, told to the operators once a day (recall/fleet-left-off.ts).
        ...(traits.ownsMainLines
            ? [
                  unlandedWorkChore({
                      agents: services.agents,
                      conversations: services.conversations,
                      logger,
                      tell: async (count, hours) => {
                          await services.pushSender.notifyIfAway(unlandedWork(count, hours), OPERATORS);
                      },
                  }),
              ]
            : []),
        ...(role.roots ? [runnerReleaseChore(phase)] : []),
    ];
};

const coldSessionsDepsOf = ({ logger, services }: BootPhase): ColdSessionsDeps => ({
    store: sharedClaudeStore(services.workspace.root),
    busy: () => busySessions({ agents: services.agents, conversations: services.conversations }),
    listed: () => listedSessionIds(services.workspace.root),
    logger,
});

// While this daemon is a runner its parent has stopped using, or whose host wants its disk back, its own disk given back
// (runners/reclaim/runner-reclaim.ts).
const runnerReclaimChoreOf = (phase: BootPhase): Chore => {
    const { config, logger, services } = phase;
    const runningJobs = (id: string): number => runningJobsOf(services.conversations, id).length;
    const parentHolds = { held: (id: string) => services.remoteTurns.held(id), worktreeDir: (id: string, repo: string) => services.agentWorktrees.worktreeDir(id, repo) };
    return runnerReclaimChore({
        isRunner: () => services.runnerParent.current !== undefined,
        working: () => services.remoteTurns.live().length > 0 || services.conversations.liveSessionIds().length > 0,
        lastConversationAt: () => Math.max(0, ...services.agents.list().map((agent) => agent.updatedAt)),
        idleHours: async () => RUNNER_RECLAIM_HOURS,
        trees: services.offloadTrees,
        // The rust-cache pack's SCCACHE_DIR (image-packs/rust-cache.Dockerfile).
        sccacheDir: join(config.historyRoot, "cache", "sccache"),
        checkouts: (now, quietMs) =>
            sweepQuietCheckouts(
                services,
                { due: (agent) => runnerCheckoutByAge(agent, now, quietMs), confirm: (entry) => handedBack(parentHolds, entry.id, entry.placement.repos) },
                runningJobs,
            ),
        leftovers: (keepMs) =>
            expireLeftovers({ roots: () => resolveStorageRoots(services.workspace.root, config.historyRoot), now: Date.now }, keepMs, async () => false),
        sessions: async (coldMs) => void (await sweepColdSessions({ ...coldSessionsDepsOf(phase), coldMs }, Date.now())),
        docker: () => pruneRunnerDocker({ processes: services.processes, conversations: services.conversations, logger }),
        rejected: () => hostRejection(),
        // What the pressure watch would free on the drive's behalf, which on such a runner it no longer watches (below).
        reliefs: [buildOutputRelief(phase), ...regenerableReliefs(phase)],
        logger,
    });
};

// This sandbox's runners, brought up to its own release while nothing of it runs on them (runner-updates.ts).
const runnerReleaseChore = ({ logger, services }: BootPhase): Chore =>
    runnerUpdatesChore({
        own: version,
        runners: async () =>
            (await services.runners.list()).map((runner) => {
                const state = services.runnerHub.state(runner.id);
                const refused = state.announced !== undefined && missingRunnerCapabilities(state.announced.capabilities).length > 0;
                return { id: runner.id, host: runner.host, online: state.online, version: state.announced?.version, refused };
            }),
        hostConnected: (host) => services.hostHub.client(host) !== undefined,
        busy: (runnerId) => services.agents.ids().some((id) => worktreeOf(services.agents.entry(id))?.runner === runnerId && services.conversations.running(id)),
        update: (host, slug) => manageDeviceSandbox(services, host, { op: "update", slug }),
        drain: (runnerId) => drainRunner(runnerId),
        // The socket it holds as the update is asked; it is back once it holds another (runners/fleet/runner-drain.ts).
        watchRestart: (runnerId) => {
            const before = services.runnerHub.client(runnerId);
            return async (timeoutMs) => (await services.runnerHub.reconnected(runnerId, before, timeoutMs)) !== undefined;
        },
        logger,
        now: Date.now,
    });

// Settled checkouts' build output, the disk-pressure watch's first relief: landed first, then the longest idle.
const buildOutputRelief = (phase: BootPhase): PressureRelief => ({
    name: "settled checkouts' build output",
    free: async (enough) => {
        const swept = (await reaperOf(phase).reapUnderPressure(Date.now(), enough)).length;
        await retireUnpinned(phase, swept);
        return swept;
    },
});

// One per daemon, as the reaper is: it remembers when it last found nothing to take.
let staleOutput: PressureRelief | undefined;

// What a short disk gives up besides settled checkouts' build output and child checkouts and leftovers, which the runner
// reclaim has steps of its own for: the main checkout's Cargo incremental caches, its build profiles nobody used for a
// week, and unused bases, made again by the next `base` that asks for one, warm where a build already ran. Shared by the
// pressure watch and a runner's host trigger.
const regenerableReliefs = ({ config, services }: BootPhase): PressureRelief[] => [
    mainIncrementalRelief({ workspaceRoot: services.workspace.root, historyRoot: config.historyRoot }),
    (staleOutput ??= mainStaleOutputRelief({ workspaceRoot: services.workspace.root, historyRoot: config.historyRoot, now: Date.now })),
    { name: "base checkouts", free: (enough) => baseCheckoutsOf(services).relieve(enough) },
];

// The history volume looked at once a minute; short of room, settled checkouts' build output goes and the owner is told
// (system/resources/storage/disk-pressure.ts). The volume as readHistorySpace reads it: on a runner whose host keeps a
// reserve, without the Windows drive's cap, since that drive is the host's to keep (disk-room.ts driveKeptByHost).
const startDiskPressure = (phase: BootPhase): (() => void) => {
    const { config, logger, role, services } = phase;
    const roots = () => resolveStorageRoots(services.workspace.root, config.historyRoot);
    const read = () => readHistorySpace(config.historyRoot);
    return startDiskPressureWatch({
        read,
        reapBelow: () => reapBelowByShare(),
        reap: buildOutputRelief(phase).free,
        reliefs: [
            // A settled child's checkout is safe on its branch and can be restored; return this space before deleting
            // regenerable build caches or old artifacts, starting with the child that has been idle longest.
            idleChildCheckoutsRelief(services),
            ...regenerableReliefs(phase),
            // What git and docker make again by themselves, before any file an agent left is deleted.
            referenceClonesRelief({ roots, logger }),
            ...(role.container ? [createDockerStorage({ processes: services.processes, logger }).relief(config.historyRoot)] : []),
            leftoversRelief({ roots, historyRoot: config.historyRoot, named: services.namedArtifacts.all, now: Date.now }),
        ],
        lastScan: () => readLastStorageScan(config.historyRoot),
        tell: async (level, state) => {
            const notice = diskLow(level, state);
            // The sandbox's own news, for the people who can make room: its owner and maintainers.
            await (level === "critical" ? services.pushSender.notify(notice, OPERATORS) : services.pushSender.notifyIfAway(notice, OPERATORS));
        },
        changed: () => publishRuntimeChange("disk"),
        logger,
        now: Date.now,
    });
};

export const startHousekeeping = (phase: BootPhase): void => {
    const { config, logger, role, shutdown } = phase;
    // A lock a killed git left blocks every later git, maintenance included, so it goes before the first chore runs;
    // only with no git process running (git/ops/stale-git-locks.ts).
    if (role.roots) {
        void clearStaleGitLocks(config.historyRoot, logger);
    }
    if (role.roots && config.historyRoot !== "") {
        shutdown.push(startDiskPressure(phase));
    }
    const chores = choresOf(phase);
    if (chores.length === 0 || config.historyRoot === "") {
        return;
    }
    // allow(product-polling): the housekeeping clock (chore-clock.ts): hourly and daily chores on the wall clock.
    const clock = startChoreClock({ historyRoot: config.historyRoot, logger }, chores);
    shutdown.push(clock.stop);
};
