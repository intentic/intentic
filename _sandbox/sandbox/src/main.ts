// First: zod reads it as each schema the imports below hold is built.
import "./bootstrap/interpreted-schemas.js";
import { stopOwnJob, stopOwnWatches } from "./conversations/card-stops.routes.js";
import { setRunnerEnv } from "@intentic/base/git";
import { DisposableStore } from "@intentic/base/lifecycle";
import { HISTORY_ROOT } from "@intentic/constants";
import { startRoomSocket } from "./workload/room-socket.js";
import { commandPeaks } from "./system/resources/queue/command-peaks.js";
import { startWorkSignal, type WorkSignal } from "./workload/work-signal.js";
import { onWorkHoldsChange } from "./seams/restart/work-holds.js";
import { startQuietWatch } from "./system/quiet-watch.js";
import { onSettingsFileChange } from "./settings/settings-store.js";
import { inBackground } from "./system/background-git.js";
import { startSleepSocket } from "./system/sleep/sleep-socket.js";
import { startMirrorDoor } from "./hosts/mirror/mirror-door.js";
import { startAppHomes } from "./app-state/homes/app-homes.js";
import { startProviderBoot } from "./agent/providers/provider-registry.js";
import { type BootChain, declareBootSteps } from "./bootstrap/boot-chain.js";
import { armSetupPairings, dropSupersededDeviceKeys } from "./bootstrap/boot-pairings.js";
import type { BootPhase } from "./bootstrap/boot-phase.js";
import { startBootRestores } from "./bootstrap/boot-restores.js";
import { startBootResumes } from "./bootstrap/boot-resumes.js";
import { startBootSchedulers } from "./bootstrap/boot-schedulers.js";
import { startBootSweeps } from "./bootstrap/boot-sweeps.js";
import { startChangeReactions } from "./bootstrap/change-reactions.js";
import { forgetDaemonOnlyEnv, keepCompiledCode, prepareDaemonProcess, requireAuthWhenReachable } from "./bootstrap/daemon-env.js";
import { paceDaemonWatches } from "./bootstrap/activity/daemon-activity.js";
import { startDaemonMetrics } from "./bootstrap/daemon-metrics.js";
import { requireNetdSockets, startNetdDoor } from "./bootstrap/netd-door.js";
import { startCredentialGateway } from "./capabilities/broker/broker-server.js";
import { runningTurnOf } from "./agent/run/turn/turn-pulse.js";
import { type PlatformSleep, quietProbes, startPlatformPresence, startPlatformSleep } from "./bootstrap/platform-presence.js";
import { commitStateAtBoot, convergeStateAtBoot } from "./bootstrap/state-boot.js";
import { startVersionWatches } from "./bootstrap/version-watches.js";
import { startWorkspaceApps } from "./bootstrap/workspace-apps.js";
import { workingNow } from "./bootstrap/working-now.js";
import { createServices, type Services, servicesTeardown } from "./composition.js";
import { stateDocuments, stateSteps } from "./bootstrap/state-registry.js";
import { logsRoot } from "./logs/log-files.js";
import { CONTAINER_SECRET_ENV, loadConfig } from "./env.config.js";
import { adoptLiveUpdate } from "./environment/live/live-update.js";
import { commitDocumentWrites } from "./seams/config-commits/config-write-commits.js";
import { sealConfigSecrets } from "./seams/sealed-env.js";
import { type BootAttempt, clearBootFailure, failBoot } from "./system/boot/boot-failure.js";
import { reportRolledBack } from "./system/boot/restarts/rolled-back.js";
import { offerSwitch, reportSwitchedBack, SWITCH_EXIT, switchesHere } from "./seams/restart/switch-in-place.js";
import { bootFacts } from "./system/boot/restarts/boot-history.js";
import { claimContainer, claimHolder } from "./system/boot/container-owner.js";
import { homeDir } from "./system/home-dir.js";
import { carryScratch, putScratchBack } from "./system/boot/restarts/carried-scratch.js";
import { announceStop, flushLast, type StopCause, tearDown } from "./system/boot/restarts/daemon-stop.js";
import { goingReasonOf, sayLastWord } from "./system/boot/restarts/last-word.js";
import { announceBodyOf } from "./system/boot/announce.js";
import { bootAsk, secondForBoot } from "./system/standby/second.js";
import { standbyForBoot } from "./system/standby/standby.js";
import { opt } from "./opt.js";
import { type BootFault, bootFault, CRASH_AFTER_READY_MS } from "./system/boot/fault.js";
import { listenHost, type ProfileTraits, profileTraits, requireLocalContract } from "./system/boot/profile.js";
import { requireProjectDir } from "./system/project-dir.js";
import { checks as containerChecks, owner as containerOwner } from "./system/invariant.js";
import { readCgroup } from "./system/resources/cgroup.js";
import { startBootProfile } from "./system/resources/loop/boot-profile.js";
import { type LoopWatchdog, startLoopWatchdog } from "./system/resources/loop/loop-watchdog.js";
import { startDaemonCgroupKeeper } from "./system/resources/daemon-cgroup.js";
import { bootsAsRunner, type RunnerModeEnv, runnerModeRequested, startRunnerMode } from "./runners/runner-mode.js";
import { buildId } from "./version.js";
import { join } from "node:path";
import { authRootOf, statePath } from "./state-paths.js";
import { agentDomainPolicyDocument, fileAgentDomainPolicy } from "./workload/domain/agent-domain-policy.js";
import { requireAgentDomainRollout } from "./workload/domain/agent-domain-rollout.js";

// Where the work signal is found by what starts before it (the quiet watch, in main below).
interface WorkSignalSlot {
    signal?: WorkSignal;
}

// Sandbox container's entrypoint; config comes from env injected at run time, never baked in. It settles the process,
// builds the services once, and then calls each phase of boot in the one order that is behavior: listeners come up
// immediately (`/health`, `/events`), data routes wait until the boot chain finishes (or, by area, until the steps they
// need are over: bootstrap/boot-chain.ts), and everything past the gate is background machinery no queued request
// depends on. Each phase owns its own subject and
// registers its own teardown, so nothing here enumerates what to stop.
// A boot that fails before the gate opens records why and exits (system/boot/boot-failure.ts), rather than lingering
// as a daemon that answers /health and never serves: netd restarts it with backoff, and the host reads the record.
// Shutdown runs every registered stop newest first, so the doors that admit work close before the services behind
// them, and waits for the asynchronous ones only as long as system/boot/daemon-stop.ts allows.

// What the rest of the boot needs once the gate has opened.
interface Ready {
    readonly phase: BootPhase;
    readonly runnerEnv: RunnerModeEnv | undefined;
    readonly prewarm: boolean;
    // The one deliberate stop, registered on SIGTERM and SIGINT as soon as there is anything to tear down.
    readonly stop: (exitCode?: number, cause?: StopCause) => void;
    // The hosted machine's idle-stop and alarm, running since before the boot chain; handed the alarm past the gate.
    readonly sleep: PlatformSleep | undefined;
    // Holds the work a restart cut, as an earlier process left it on file: recovered past the gate (boot-resumes.ts).
    readonly chain: BootChain;
    // What starts with its area rather than past the gate, resolved once all of it has; absent where every area opens there.
    readonly started: Promise<void> | undefined;
    // Running at full rate since before the services, paced by the daemon's activity past the gate.
    readonly loopWatchdog: LoopWatchdog;
}

// What must stand around the services before any of them writes. The document commits come first, where the main line they
// go on is this daemon's. Then what composing started on its own clock. Registered ahead of everything built on the
// services, so both stop last.
const superviseServices = (services: Services, traits: ProfileTraits, shutdown: DisposableStore, sessionsStay: () => boolean): void => {
    if (traits.ownsMainLines) {
        shutdown.push(commitDocumentWrites(services));
    }
    for (const teardown of servicesTeardown(services, sessionsStay)) {
        shutdown.push(teardown);
    }
};

// The ssh agent, its SSH half: the owner's socket, and every conversation socket a background job may still hold from
// before a restart (broker/ssh-agent-sockets.ts). A socket that cannot bind is logged, and ssh then signs nothing.
// Bound one after the other, so a sandbox with many conversations takes a while: it goes on beside the steps up to the
// door, and its end is a step of the boot chain, whose git and terminals are the first to dial it.
const startSshAgent = async (services: Services, shutdown: DisposableStore, logger: BootPhase["logger"]): Promise<void> => {
    shutdown.push(() => services.sshAgent.stop());
    try {
        await services.sshAgent.start();
    } catch (error) {
        logger.warn({ err: error }, "ssh agent: could not start; ssh keys are unusable until restart");
    }
};

// Everything up to and including the gate opening. Throws whatever stops the boot short of it.
const bootToGate = async (attempt: BootAttempt, fault: BootFault | undefined): Promise<Ready> => {
    // Before anything that can fail: a failure past this line is recorded as this build's, and the host answers one by going
    // back to the last version. On 2026-12-31 an agent ran this program in its own shell, the runner check below refused it, and
    // the keeper took a healthy sandbox back a version over the record it left.
    const netdSockets = requireNetdSockets();
    // Runner mode is validated before anything else builds: a misassembled runner (runner-mode.ts) crashes here with
    // the reason logged, rather than half-booting. A well-formed runner otherwise boots like any loopback sandbox.
    const runnerEnv = runnerModeRequested(process.env);
    const config = loadConfig();
    // Read, so out of the environment before anything is spawned: no child inherits a container secret (sealed-env.ts).
    sealConfigSecrets({ secretEnv: CONTAINER_SECRET_ENV, keys: config });
    attempt.historyRoot = config.historyRoot;
    // Before composing services or starting provider helpers: a persisted, unsupported domain never boots into root.
    attempt.stage = "Checking the agent execution domain";
    requireAgentDomainRollout(await fileAgentDomainPolicy(join(authRootOf(config), agentDomainPolicyDocument.path)).get());
    requireAuthWhenReachable(config);
    requireLocalContract(config);
    requireProjectDir(config);
    // Profile differences below read a named trait, never the profile value directly (system/boot/profile.ts).
    const traits = profileTraits(config, await bootsAsRunner(runnerEnv, config.historyRoot));
    const host = listenHost(config);
    const logger = await prepareDaemonProcess(config, traits);
    attempt.logger = logger;
    if (fault !== undefined) {
        logger.warn({ fault }, "boot: INTENTIC_FAULT is set, so this run fails on purpose for the update drill");
    }

    // Every subsystem registers its own teardown at creation; nothing here enumerates what to stop.
    const shutdown = new DisposableStore();
    attempt.shutdown = shutdown;
    // Once, however many signals arrive: a second SIGTERM while the first teardown runs changes nothing. Keeps going
    // past a stop that throws or hangs and names it; the exit happens whatever the teardown did.
    let stopping: Promise<void> | undefined;
    // Once the services are built: what its last writes are waited for by, once everything that writes has stopped.
    const opened: { database?: Services["conversationsDb"] } = {};
    // This process alone ends, for another program to take its place: what runs in the container goes on.
    let switching = false;
    const stop = (exitCode = 0, cause?: StopCause): void => {
        stopping ??= (async () => {
            // Says why (the signal, who asked, or what the daemon stops for), and notes it for the exit marker.
            const intent = announceStop(logger, config.historyRoot === "" ? undefined : logsRoot(config.historyRoot), exitCode, cause);
            const [unstopped] = await Promise.all([
                tearDown(shutdown),
                // The copy that runs the sandbox speaks for it, once it is known to be that one.
                attempt.speaks === true ? sayLastWord(config, goingReasonOf(intent), logger) : undefined,
                // Only the container's own daemon speaks for its /tmp.
                attempt.role?.container === true && !switching ? carryScratch(config.historyRoot, intent?.action, logger) : undefined,
            ]);
            if (unstopped !== undefined) {
                logger.error({ detail: unstopped }, "shutdown: one or more subsystems did not stop cleanly");
            }
            await flushLast(opened.database, logger);
            // Fires the exit hook in daemon-env.ts, stamping the marker exited so the next boot reads a deliberate stop.
        })().finally(() => process.exit(exitCode));
    };
    // Registered while boot is still under way, not once it is over: a stop that arrives mid-boot (the host's, the
    // netd closing its socket, idle-stop) would otherwise take Node's default exit, tearing nothing down and leaving
    // the marker unstamped, so the next boot would report a kill nobody made.
    // Wrapped: a signal listener is called with the signal's name, which is no exit code.
    process.on("SIGTERM", () => stop(0, { signal: "SIGTERM" }));
    process.on("SIGINT", () => stop(0, { signal: "SIGINT" }));
    // netd's, when it switches the program (seams/restart/switch-in-place.ts).
    if (switchesHere(config)) {
        process.on("SIGHUP", () => {
            switching = stopping === undefined;
            stop(SWITCH_EXIT, { signal: "SIGHUP" });
        });
    }
    // Stall detector: logs the lag and the machine's pressure numbers when the event loop freezes.
    const loopWatchdog = startLoopWatchdog(logger, config.historyRoot === "" ? undefined : join(logsRoot(config.historyRoot), "daemon.log"));
    shutdown.push(() => loopWatchdog.stop());
    // What most of those stalls were: the daemon's heap paged back in from swap, which its own cgroup leaf is meant to
    // forbid. Kept as the entrypoint meant it, and said when it was not (daemon-cgroup.ts).
    shutdown.push(startDaemonCgroupKeeper(logger, { container: traits.containerCapabilities }).stop);
    // Names the function behind a boot stall, which the watchdog can only time: kept under logs/ when one happened.
    // Started ahead of the state convergence below, so an update's first boot is profiled too, and only on the starts
    // with something to learn (boot-profile.ts).
    const bootProfile = startBootProfile(logger, logsRoot(config.historyRoot), { build: buildId() });
    shutdown.push(() => bootProfile.stop());
    // Claims container ownership before anything container-wide runs, since a container can hold more than one daemon
    // (container-owner.ts). LOCAL never claims: it owns nothing container-wide, and its role is pinned, not derived.
    // Ahead of the services, since the claim holder alone converges the stored files below.
    attempt.stage = "Claiming the container";
    // Nobody's until now: a container just made, whose home holds nothing but its image.
    const newContainer = claimHolder() === undefined;
    const role = traits.convergeHome
        ? await claimContainer({ workspaceRoot: config.workspaceRoot, historyRoot: config.historyRoot }, logger)
        : { container: false, roots: true };
    attempt.role = role;
    if (fault === "crash-at-boot") {
        throw new Error("INTENTIC_FAULT=crash-at-boot: this boot fails on purpose before it converges the stored files");
    }
    // Beside the work below, and waited for before anything is started that could write there.
    const homesPlaced =
        role.container && config.historyRoot !== ""
            ? startAppHomes({
                  historyRoot: config.historyRoot,
                  home: homeDir(),
                  keptInWorkspace: statePath(config.workspaceRoot, ".intentic/local/apps/"),
                  newContainer,
                  logger,
              })
            : undefined;
    // Brings every stored file to this build's shapes before a single store opens (store/evolution/state-convergence.ts), under a
    // journal a rolled-back build undoes; committed once the boot chain converges, below. A conversion that fails is
    // put back and logged there, never thrown here: boot goes on converting on read.
    attempt.stage = "Converging the stored files";
    await convergeStateAtBoot({ config, logger, traits, role, documents: stateDocuments(), steps: stateSteps(), fault });
    attempt.stage = "Building the services";
    const services = createServices(config, logger);
    attempt.services = services;
    opened.database = services.conversationsDb;
    // From here a stall line names the perf spans across it, which only the services track.
    loopWatchdog.attribute(services.perf);
    superviseServices(services, traits, shutdown, () => switching);
    // The budget's verdict for heavy commands and test fan-outs, on a socket of its own; one per container, so the
    // daemon that claimed the container serves it. It prices a heavy command by its recent peak, and measures each one.
    if (role.container) {
        // The daemon's own git signs through the owner's ssh agent socket (bound below): an alias names only the public half
        // of its key (ssh-hosts.ts), so a fetch or pull without SSH_AUTH_SOCK fails "Permission denied (publickey)". Handed
        // to the git runner, not set on process.env, which every other child (an extension backend, a turn bound no socket
        // of its own) would inherit. Only where the agent is the container's, as for the tmux server (boot-sweeps.ts).
        setRunnerEnv({ SSH_AUTH_SOCK: services.sshAgent.owner });
        const room = await startRoomSocket(services.socketResources, logger, { perf: services.perf, peaks: commandPeaks(config.historyRoot) });
        shutdown.push(() => room.close());
        // Since when nobody has needed the sandbox, for the host's keeper's sleep (quiet-watch.ts); a change is written at once
        // through this slot, as the work signal starts after the quiet watch it reads.
        const ticks: WorkSignalSlot = {};
        const quiet = startQuietWatch(quietProbes(services), { logger, onChange: () => void ticks.signal?.tick() });
        shutdown.push(() => quiet.stop());
        // The keeper's fresh answer just before it stops the container: work.json is a minute-old heartbeat.
        const sleepSocket = await startSleepSocket(quiet, () => workingNow(services, "idle-stop").length, logger);
        shutdown.push(() => sleepSocket.close());
        // Where sshd hands a port mirror's connection, in place of the shell a file sync's key opens (hosts/mirror/mirror-door.ts).
        const mirrorDoor = await startMirrorDoor(services);
        shutdown.push(() => mirrorDoor.close());
        // What a restart would cut, for the host's keeper (work-signal.ts), rewritten on every conversation's actor event.
        const signal = startWorkSignal({
            working: () => workingNow(services, "restart").length,
            events: services.events,
            changes: [(listener) => services.conversations.observe(() => listener()), onWorkHoldsChange],
            logger,
            boot: bootFacts,
            quiet: quiet.read,
        });
        ticks.signal = signal;
        shutdown.push(() => signal.stop());
    }
    // The credential gateway, on loopback beside netd rather than behind it, up before any turn can be handed one of its
    // addresses (broker/broker-server.ts).
    const credentialGateway = await startCredentialGateway(services, logger, runningTurnOf);
    shutdown.push(() => credentialGateway.stop());
    // The audit trail's checks (retention, an audit setting saved outside a route, the inbox), each on its own change.
    services.audit.start((changed) => onSettingsFileChange(services.sandboxSettings, changed));
    shutdown.push(services.audit.stop);
    const sshAgentUp = startSshAgent(services, shutdown, logger);
    // Beside the steps up to the gate, and waited for before it opens: a cut turn resumes past it, on the files it left.
    const scratchBack = role.container ? putScratchBack(config.historyRoot, logger) : undefined;
    // The speech and voice processes each hold a model's memory; they would exit with the daemon's IPC anyway, this just
    // says so first.
    shutdown.push(() => {
        services.speech.close();
        services.voice.close();
    });
    // Pool machine preparing its volume for a future owner (_platform/api's hosted-pool.ts): the ordinary boot with no
    // identity in its env, stopped at the very end. Container-only: a guest or local folder has no volume to prepare.
    const prewarm = config.sandbox.prewarm && role.container;
    if (prewarm) {
        logger.info({ image: config.sandbox.image }, "prewarm boot: preparing this volume, then stopping");
    }
    // Wired here, not in composition, since its subject (`role`) was just computed; everything downstream trusts it
    // forever, resting on a claim file a second daemon's boot can overwrite.
    services.invariants.register(
        containerOwner,
        containerChecks({ role }),
    );

    // What every phase below is handed; a phase reads its inputs from here instead of re-deriving them.
    // A copy the platform told is not the one that runs this sandbox boots on standby (system/standby/standby.ts).
    const standby =
        (await standbyForBoot(role.container ? config.historyRoot : "", logger)) ??
        // One that a second computer may have taken over asks before it starts (system/standby/second.ts).
        (role.container ? await secondForBoot({ historyRoot: config.historyRoot, ask: bootAsk(config, announceBodyOf(config)), logger }) : undefined);
    attempt.speaks = role.container && standby === undefined;
    const phase: BootPhase = { config, logger, traits, role, services, shutdown, stop, ...opt("standby", standby), ...opt("appHomes", await homesPlaced) };
    startDaemonMetrics(phase);

    // Every provider's boot task, declared by its own module, runs through one loop instead of a block per provider.
    // Each is fire-and-forget and best-effort: a provider that can't start is a log line, never a failed daemon.
    startProviderBoot(services, role, logger);
    armSetupPairings(phase);
    dropSupersededDeviceKeys(phase);

    // Declares the readiness gate data routes await (app.ts): an early request waits instead of reading half-built
    // state, and a browser is told which step is running. Before the listeners, or a request could slip past it.
    const chain = declareBootSteps(phase, { runnerEnv, sshAgentUp, scratchBack });
    attempt.stage = "Opening the netd door";
    const { reach, tunnel } = await startNetdDoor(phase, host, netdSockets);
    // The netd door has dialled its sockets: no child inherits them from here on (daemon-env.ts).
    forgetDaemonOnlyEnv();
    startPlatformPresence(phase, reach);
    const sleep = startPlatformSleep(phase, tunnel);
    attempt.stage = "Running the boot chain";
    const started = services.boot.byArea ? startInAreas({ phase, runnerEnv, sleep, chain }) : undefined;
    await chain.run();
    services.boot.finish();
    return { phase, runnerEnv, prewarm, stop, sleep, chain, started, loopWatchdog };
};

// Starts one phase past the gate, so a phase that throws is named in the log and the phases after it still start: none
// of them needs another to have started, and one failure must not silently leave restores, schedulers and watches off.
// Its loops' git is counted under the phase (`bg schedulers`) unless a loop inside is named more narrowly.
const startPhase = (logger: BootPhase["logger"], name: string, start: () => void): boolean => {
    try {
        inBackground(name, start);
        return true;
    } catch (error) {
        logger.error({ err: error, phase: name }, "boot: a phase past the gate failed to start; the phases after it still start");
        return false;
    }
};

// So the editor is live while the dev servers come up; still after the stale-session sweep, which must run before anything
// starts a session, and after the baseline, so a dev server's first build can't dirty it.
const startApps = (phase: BootPhase): Promise<void> =>
    startWorkspaceApps(phase).catch((error: unknown) =>
        phase.logger.error({ err: error, phase: "workspace apps" }, "boot: the workspace's apps could not be started; the phases after it still start"),
    );

// Parent link, for a runner (or one that ever was: an identity on /history outlives an env-stripping rebuild).
// Not before turns may run, since a parent's first act dispatches one. Never fatal: a failed enrollment just logs once.
// A person's stops on the parent's card of a conversation here reach the same functions a local card's do.
const startRunnerLink = ({ services, logger }: BootPhase, runnerEnv: RunnerModeEnv | undefined): void => {
    const cardStops = { stopJob: (id: string, jobId: string) => stopOwnJob(services, id, jobId), stopWatches: stopOwnWatches };
    void startRunnerMode(services, runnerEnv, () => workingNow(services, "restart").length, cardStops).catch((error: unknown) =>
        logger.error({ err: error }, "runner: could not come online"),
    );
};

// What runs turns by itself: the schedulers, which the resumes report to, then the turns a restart cut.
const startTurns = ({ phase, chain, sleep }: Pick<Ready, "phase" | "chain" | "sleep">): void => {
    const { logger } = phase;
    const schedulersStarted = startPhase(logger, "schedulers", () => startBootSchedulers(phase));
    const resumesStarted = startPhase(logger, "resumes", () => startBootResumes(phase, chain.left()));
    // Only once what keeps its promises runs: a boot whose schedulers failed leaves the last alarm standing for the
    // platform to try again, and keeps the whole idle window.
    if (schedulersStarted && resumesStarted && sleep !== undefined) {
        startPhase(logger, "sleep alarm", () => sleep.takeCharge());
    }
};

// Each start behind its own area, so one that stays closed holds only what needs it. A standby copy starts none of them.
const startInAreas = async ({ phase, runnerEnv, sleep, chain }: Pick<Ready, "phase" | "runnerEnv" | "sleep" | "chain">): Promise<void> => {
    if (phase.standby !== undefined) {
        return;
    }
    const { boot } = phase.services;
    const { logger } = phase;
    await Promise.all([
        boot.opened("extensions").then(() => startPhase(logger, "restores", () => startBootRestores(phase))),
        boot.opened("agents").then(async () => {
            await startApps(phase);
            startPhase(logger, "runner link", () => startRunnerLink(phase, runnerEnv));
            await boot.opened("automations");
            startTurns({ phase, chain, sleep });
        }),
    ]);
};

// Everything past the gate: none of it is a boot failure, and a throw here is only logged.
const pastGate = async ({ phase, runnerEnv, prewarm, stop, sleep, chain, started, loopWatchdog }: Ready, fault: BootFault | undefined): Promise<void> => {
    const { config, logger, role, services } = phase;
    // From here the loop watchdog, the thread pool's probe and the memory sampler run at full rate only while they can
    // matter (bootstrap/activity/daemon-activity.ts); through the boot they ran at full rate.
    paceDaemonWatches(phase, loopWatchdog);
    // This boot got all the way, so the last one's failure is no longer the news: the host reads the record's absence.
    if (role.container) {
        void clearBootFailure(config.historyRoot, logger);
        // Got here on the last build that booted, in place of one that kept failing (netd's fallback.blood): the owner is told.
        reportRolledBack(config.historyRoot, logger);
        reportSwitchedBack(logger);
        if (switchesHere(config) && phase.standby === undefined) {
            void offerSwitch().catch((error: unknown) =>
                logger.warn(
                    { err: error },
                    "updates: the machine could not be told that this program may be switched, so the next update makes a new container",
                ),
            );
        }
    }
    // The build booted all the way on the files it converted: nothing needs undoing, and the host's update gate reads
    // the committed journal off /health.
    void commitStateAtBoot(phase);
    if (fault === "crash-after-ready") {
        logger.warn({ inMs: CRASH_AFTER_READY_MS }, "boot: INTENTIC_FAULT=crash-after-ready, so this daemon exits soon after the gate opened");
        setTimeout(() => process.exit(1), CRASH_AFTER_READY_MS);
    }

    // A standby copy starts nothing that works on its own: its apps, restores, schedules and resumes are the active copy's.
    if (phase.standby !== undefined) {
        startPhase(logger, "sweeps", () => startBootSweeps(phase));
        return;
    }
    if (started === undefined) {
        await startApps(phase);
    }
    // Logs CPU throttle alongside boot time, since on a shared-CPU host a slow chain is usually the quota, not the
    // steps.
    const cpu = await readCgroup().then(
        (cgroup) => cgroup.cpuThrottle,
        () => undefined,
    );
    logger.info({ ms: Date.now() - services.boot.progress().startedAt, cpu }, "boot: chain converged");
    // What boot compiled, written now rather than only at exit, for the next start (daemon-env.ts).
    keepCompiledCode(logger);

    if (started === undefined) {
        startRunnerLink(phase, runnerEnv);
    }
    startPhase(logger, "sweeps", () => startBootSweeps(phase));
    if (started === undefined) {
        startPhase(logger, "restores", () => startBootRestores(phase));
        startTurns({ phase, chain, sleep });
    }
    startPhase(logger, "version watches", () => startVersionWatches(phase));
    startPhase(logger, "change reactions", () => startChangeReactions(phase));

    // A pool machine's boot ends here: the image is on its host and the volume holds a converged workspace, so it takes
    // the same exit SIGTERM would and waits to be claimed.
    if (prewarm) {
        await started;
        stop(0, { action: "stop", reason: "prewarm finished preparing this volume" });
    }
};

const main = async (): Promise<void> => {
    // Read once: the update drill's hook (system/boot/fault.ts), never set on a production image.
    const fault = bootFault();
    // A release put into this container without recreating it moved the rollback target and the base's digest, which a
    // container's own environment cannot take (environment/live/live-update.ts): before anything reads the config.
    await adoptLiveUpdate();
    const attempt: BootAttempt = { stage: "Reading the configuration", historyRoot: process.env["HISTORY_ROOT"] ?? HISTORY_ROOT };
    let ready: Ready;
    try {
        ready = await bootToGate(attempt, fault);
    } catch (thrown) {
        return failBoot(attempt, thrown instanceof Error ? thrown : new Error(String(thrown)));
    }
    await pastGate(ready, fault);
};

void main().catch((error: unknown) => {
    // Only past the gate, whose phases log their own failures: this is the backstop for one that escaped them.
    process.stderr.write(`daemon: the boot past the gate failed: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}\n`);
});
