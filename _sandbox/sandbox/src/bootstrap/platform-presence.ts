import type { ReachPosture } from "../system/listeners/reach-posture.js";
import { DEFAULT_PROBES, lastTerminalActivity, startIdleStop } from "../system/sleep/idle-stop.js";
import { connectedCount, editorActiveAt } from "../system/presence.js";
import type { QuietProbes } from "../system/quiet-watch.js";
import { appOnScreen } from "../desktop/on-screen-apps.js";
import { appInUse } from "../scaffold/app-rest.js";
import { fileRestartResume } from "../system/restart-resume.js";
import type { BootPhase } from "./boot-phase.js";
import type { ActiveHost,WakeDoor } from "@intentic/api-contract/ingress";
import { keepsAwake, looksEvery } from "@intentic/sandbox-contract/schemas/automations";
import type { OrgPolicy } from "@intentic/sandbox-contract/schemas/organisation";
import type { MemberTier } from "@intentic/sandbox-contract/schemas/shared";
import { announceBodyOf } from "../system/boot/announce.js";
import { awaitWord, bootAsk } from "../system/standby/second.js";
import { clearStandby, standbyNotice, standbyTurn, writeStandby } from "../system/standby/standby.js";
import { LINK_LOST_EXIT } from "../system/boot/restarts/daemon-stop.js";
import { opt } from "../opt.js";
import { hostedSuspend } from "./sleep/hosted-suspend.js";
import type { TunnelDoor } from "./netd-door.js";
import { nextPromisedWake } from "./promised-wakes.js";
import { workingNow } from "./working-now.js";
import { createHostedSleep } from "../system/sleep/hosted-sleep.js";
import { wakeDoorsOf } from "../system/sleep/wake-doors.js";
import { cachedEnabledExtensions } from "../capabilities/contributions.js";
import { listenerStatus } from "../capabilities/status/listener-status.js";
import { listenerOwnership } from "../extensions/listener/listener-state.js";
import { beforeHostedSleep, setSleepBootFacts } from "../extensions/runtime/extension-sleep.js";
import { handOverSleepWatches } from "../system/sleep/sleep-watches.js";
import { consentedSleepWatches } from "../extensions/runtime/sleep-watch-cards.js";
import { join } from "node:path";
import { fileMembersStore, fileOwnerStore, membersDocument, ownerDocument } from "../auth/auth.js";
import { followOrgAccess } from "../access/org-access.js";
import { endLive, revokeHeld } from "../auth/members/revoke-held.js";
import { followOwnership } from "../org/org-ownership.js";
import { reconcileOrgRoster } from "../org/org-roster.js";
import { closeTerminals } from "../org/org-terminals.js";
import { publishRuntimeChange } from "../seams/runtime-feed.js";
import { settingsDocument } from "../settings/settings-store.js";
import { subscribeWorkspaceChanges } from "../workspace/watch/workspace-watch.js";
import { runningJobsOf } from "../agent/tools/jobs/background-jobs.js";
import { firstMessageRecorder, firstTurnRecorder, watchFirstModel } from "../system/activation/first-turn.js";
import { providerReadiness } from "../agent/providers/provider-registry.js";
import { traitsOf } from "@intentic/sandbox-contract/policy/capabilities/capability-kinds";
import { startProblemReports } from "../problem-reports/problem-reports.js";
import { startUsageReports } from "../product-usage/usage-report.js";
import { startPushLoans } from "../push/push-loans.js";

// Webhooks have no durable ingress outside this daemon; gateway listeners need their live connection. A sandbox on
// somebody's own computer keeps receiving until the owner disables them (or they expire): staying up costs it only
// memory. One whose messages may wait (`maxDelayMinutes`) does not hold it: the sandbox wakes to look for them
// (promised-wakes.ts). A hosted machine does not (sleep/idle-stop.ts): it would spend its month's hours in days, and sleeps with its
// wake doors saved instead (sleep/wake-doors.ts), so a sender that retries is heard once a request has woken it.
export const continuousReception = async (services: Pick<BootPhase["services"], "automations">): Promise<boolean> =>
    (await services.automations.list()).some((automation) => keepsAwake(automation, Date.now()));

// How long a gateway may take to come up after a boot before the sandbox may sleep without it.
const GATEWAY_START_MS = 15 * 60_000;
// Whether a wake to look at a source has not looked yet: the alarm's grace is five minutes of quiet, which a gateway slow to
// start on a loaded computer could sleep through, leaving the message for the next wake, and the next. Its first status
// says it is up, and the quiet counts from there. One that never comes up holds nothing for long.
const lookPending = async (services: Pick<BootPhase["services"], "automations">, upMs: number): Promise<boolean> => {
    const now = Date.now();
    return (
        upMs < GATEWAY_START_MS &&
        (await services.automations.list()).some((automation) => {
            const look = looksEvery(automation, now);
            return look !== undefined && listenerStatus(look.provider, now) === undefined;
        })
    );
};

// The wake doors a hosted machine sleeps with now (system/sleep/wake-doors.ts), from its automations, its enabled
// extensions (each `wakes` route counted only for the provider its listener owns) and its door file.
const wakeDoorsFor = async (services: BootPhase["services"]): Promise<WakeDoor[]> => {
    const [automations, extensions, ownership, s2s] = await Promise.all([
        services.automations.list(),
        cachedEnabledExtensions(services),
        listenerOwnership(services),
        services.s2s.wakeSecret(),
    ]);
    return wakeDoorsOf({
        automations,
        extensions: extensions.map((extension) => {
            const provider = extension.manifest.contributes?.listener?.provider;
            return {
                id: extension.id,
                provider: provider !== undefined && ownership.owners.get(provider) === extension.id ? provider : undefined,
                routes: extension.manifest.contributes?.publicRoutes ?? [],
            };
        }),
        fireToken: (id) => services.doorTokens.peek("automation", id),
        wakeSecret: (path) => services.doorTokens.ensure("wake", path),
        s2s,
        now: Date.now(),
    });
};

// The soonest moment this sandbox promised somebody that a stop for idleness must not sleep through, 0 for none: one list
// (promised-wakes.ts), shared with the automatic update's.
export const nextPromisedWakeAt = async (services: BootPhase["services"]): Promise<number> => (await nextPromisedWake(services, "idle-stop")) ?? 0;

// What the quiet watch asks for the host's keeper that puts an unneeded sandbox to sleep (system/quiet-watch.ts): the
// same questions idle-stop asks, plus whether a workspace app is in use and whether the owner switched sleep off for this
// sandbox (settings `sleepWhenUnused`). Its promised wakes are the sleep's, crons among them: the keeper sets an alarm
// for the soonest and starts the sandbox ahead of it.
/* A RUNNER IS NEVER QUIET (2026-11-09). Nobody opens a runner (runners/runner-mode.ts): it waits for its parent to
   dispatch, so between turns it read as unused, and omen's keeper put runner-omen to sleep after 30 idle minutes
   (machine.log 2026-10-31T09:36:34, the parent's "peer disconnected" the same second). A wake comes only from somebody
   opening a sandbox's page or from its own alarm, and a runner has neither, so it stayed down until it was removed.
   Kept awake here, which every ic reads the same way (no `quietSince`), whatever its version. */
/* AN APP ON THE COMPUTER'S OWN SCREEN IS IN USE FOR AS LONG AS IT IS OPEN (2026-12-29). It is no editor and no served port,
   so Steam and Discord, open in front of whoever sat at the PC, read as nobody, and the sandbox slept under them fifteen
   minutes later (jurek, 2026-12-29 03:29). Both sleeps are held, the one for memory too: a stop closes the app with
   whatever was not saved in it, which an editor left open never loses. */
export const quietProbes = (
    services: BootPhase["services"],
    upMs: () => number = () => process.uptime() * 1000,
    onScreen: () => Promise<boolean> = appOnScreen,
): QuietProbes => ({
    connected: connectedCount,
    working: () => workingNow(services, "idle-stop").length,
    terminalActivityAt: lastTerminalActivity,
    appsInUse: async () => (await onScreen()) || (await appInUse(services.panelUpstreamOf)(...services.processes.serverKeys())),
    editorActiveAt,
    nextWakeAt: async () => (await nextPromisedWake(services, "sleep")) ?? 0,
    keepAwake: async () =>
        services.runnerParent.current !== undefined ||
        !(await services.sandboxSettings.get()).sleepWhenUnused ||
        (await continuousReception(services)) ||
        (await lookPending(services, upMs())),
});

// What the daemon does when the organisation policy or a file it pins moves, started at boot beside the policy's own
// fetch loop (below). Both are no-ops for a personal sandbox: no policy, nothing to reconcile or pin.
const startOrgReactions = ({ config, logger, services, shutdown }: Pick<BootPhase, "config" | "logger" | "services" | "shutdown">): void => {
    // Every policy in force, the one boot read included, takes the people it no longer admits off the roster file. The
    // file's own handle, not services.members: that one is fenced, and no longer lists them.
    const rosterFile = fileMembersStore(join(config.historyRoot, membersDocument.path));
    // What ends with it is nobody's to be told here: the organisation made the change, and the trail says so.
    const revoke = (email: string, was?: MemberTier): void =>
        void revokeHeld(services, email, was).catch((error: Error) => logger.warn({ err: error }, "org policy: what a person held here could not be ended"));
    const { record } = services.audit;
    // The owner first: who runs the sandbox is settled before who else is on it.
    const ownership = followOwnership({
        joined: services.orgJoined,
        ownerFile: fileOwnerStore(join(config.historyRoot, ownerDocument.path)),
        hosted: config.sandbox.vm,
        account: config.owner.email === "" ? undefined : config.owner.email,
        revoke,
        record,
        logger,
    });
    // In this order on every change. What agents asked its admins for is near the end, since those answers come with the
    // policy (needs/org-asks.ts), and the open pages hear last, once everything they read has moved.
    const follow = [
        ownership,
        async (policy: OrgPolicy | undefined) => void (await reconcileOrgRoster({ members: rosterFile, revoke, record, logger }, policy)),
        followOrgAccess(services),
        closeTerminals(() => endLive(services)),
        (policy: OrgPolicy | undefined) => services.needs.orgAnswered(policy),
        () => publishRuntimeChange("org-policy"),
    ];
    for (const listener of follow) {
        shutdown.push(services.orgPolicy.onChange(listener));
    }
    // settings.json edited outside the routes (by hand, or an agent's own write) is read once on the change, which writes
    // the organisation's pinned values back when the edit loosened one (settings-store.ts), so a program that reads the
    // file itself sees them within the watcher's latency rather than at the daemon's next read.
    shutdown.push(
        subscribeWorkspaceChanges((paths) => {
            if (paths.includes(settingsDocument.path)) {
                void services.sandboxSettings.get().catch((error: Error) => logger.warn({ err: error }, "org pins: reading settings after a change failed"));
            }
        }),
    );
};

/* WHICH COPY RUNS THIS SANDBOX (system/standby/standby.ts). The platform's answer to an announce says whether this copy is
 * the one; a change either way is written to /history/.ic/standby.json (or cleared) and the daemon restarts into it,
 * netd starting it again, since the boot is what decides what starts. An answer that says nothing changes nothing. */
const followStanding = async (
    { config, logger, stop, standby }: Pick<BootPhase, "config" | "logger" | "stop"> & { readonly standby: BootPhase["standby"] | undefined },
    standing: { active: boolean; activeHost?: ActiveHost; activeEpoch?: number },
): Promise<void> => {
    const turn = standbyTurn(standing.active, standby !== undefined);
    if (turn === undefined) {
        return;
    }
    if (turn === "enter") {
        await writeStandby(config.historyRoot, { v: 1, since: Date.now(), ...opt("activeHost", standing.activeHost), ...opt("activeEpoch", standing.activeEpoch) });
    } else {
        await clearStandby(config.historyRoot);
    }
    const reason =
        turn === "enter"
            ? `${standbyNotice(standing.activeHost)}: this copy restarts on standby`
            : "the platform holds this copy to be the one that runs the sandbox again: it restarts to take it up";
    logger.warn({ activeHost: standing.activeHost, activeEpoch: standing.activeEpoch }, reason);
    // EX_TEMPFAIL, so netd starts the daemon again rather than ending the container (daemon-stop.ts).
    stop(LINK_LOST_EXIT, { action: "restart", reason });
};

// Whether a turn has anything to run on: a provider that is signed in, or an endpoint the owner connected.
const modelConnected = async (services: BootPhase["services"]): Promise<boolean> =>
    Object.values(await providerReadiness(services)).some(Boolean) || (await services.capabilities.list()).some((entry) => traitsOf(entry.kind)?.provider === "endpoint");

// Container role only: a guest daemon or a local folder speaks for nobody.
export const startPlatformPresence = ({ config, logger, role, services, shutdown, stop, standby }: BootPhase, reach: ReachPosture): void => {
    // Started with the listeners so it can't queue behind the sweeps it reports through.
    const speaks = config.platform.url !== "" && config.sandbox.publicUrl !== "" && config.connectToken !== "" && role.container;
    if (speaks && standby?.waitingFor !== undefined) {
        // It asks for itself until there is an answer, and the daemon restarts into that (standby/second.ts).
        const waiting = new AbortController();
        shutdown.push(() => waiting.abort());
        const settled = (reason: string): void => {
            logger.warn(reason);
            stop(LINK_LOST_EXIT, { action: "restart", reason });
        };
        void awaitWord({ historyRoot: config.historyRoot, ask: bootAsk(config, announceBodyOf(config)), logger }, settled, waiting.signal).catch((error: Error) =>
            logger.error({ err: error }, "standby: the platform's word could not be settled"),
        );
    } else if (speaks) {
        services.announcer.onStanding((standing) => void followStanding({ config, logger, stop, standby }, standing));
        services.announcer.start();
        // A standby copy reports no reach: its boot report would overwrite the active copy's with an address it never dials.
        // Nor the day's usage, which is the active copy's to tell (product-usage/usage-report.ts); that one sends nothing
        // while the owner has product analytics off.
        if (standby === undefined) {
            services.reach.start(reach);
            shutdown.push(startUsageReports(services));
            // What goes wrong here, told as it happens. A runner's turns are its parent's, which hears how each ended.
            if (services.runnerParent.current === undefined) {
                shutdown.push(startProblemReports(services));
            }
            shutdown.push(startPushLoans(services));
        }
    }
    // The first turn a person gets done here, recorded once on the history volume and announced at once rather than at
    // the next heartbeat: the platform's activation moment (system/activation/first-turn.ts). Recorded with no platform
    // configured too, so a sandbox connected later still says it.
    if (role.container) {
        const steps = { historyRoot: config.historyRoot, logger, recorded: () => services.announcer.nudge() };
        shutdown.push(services.events.subscribe("run.settled", firstTurnRecorder(steps)));
        // (2027-01-01) And the two steps before it, which most people who leave never take.
        shutdown.push(services.events.subscribe("run.started", firstMessageRecorder(steps)));
        shutdown.push(watchFirstModel({ ...steps, connected: () => modelConnected(services) }));
    }
    // The organisation policy, from the same platform over the same token; a personal sandbox is answered null each time.
    // Its reactions start whether or not the platform is configured: a held policy is enforced either way.
    startOrgReactions({ config, logger, services, shutdown });
    if (config.platform.url !== "" && config.connectToken !== "") {
        services.orgPolicy.start();
    }
};

// The hosted machine's sleep: idle-stop and the platform alarm it saves before stopping (sleep/hosted-sleep.ts).
// Started with the platform presence, before the boot chain, so a boot that stalls still stops for idleness
// (2026-10-18: started past the gate, a stalled chain billed until the month's hours ran out). The alarm the last sleep
// left stands until `takeCharge`, once the schedulers and resumers that keep its promises have started. Every sleep saves
// its wake doors with the alarm (2026-11-27), and its last word before the stop notes the sleep and runs every
// extension's before-sleep hook (extensions/runtime/extension-sleep.ts).
export interface PlatformSleep {
    readonly takeCharge: () => void;
}

export const startPlatformSleep = ({ config, logger, role, services, shutdown }: BootPhase, tunnel?: TunnelDoor): PlatformSleep | undefined => {
    // A hosted machine retracts its last alarm even when idle-stop has since been switched off; 0 means always-on.
    if (!role.container || (config.idleStopMinutes === 0 && !config.sandbox.vm)) {
        return undefined;
    }
    const alarm = createHostedSleep(config, logger, undefined, () => wakeDoorsFor(services));
    setSleepBootFacts({ afterSleep: alarm.afterSleep(), requestWake: false }, alarm.bootFacts);
    // (2026-12-24) Only a hosted machine reached down a tunnel sleeps by suspend, and only once its boot took charge: one that
    // stalled before then is stopped, so its next start is a fresh one.
    const suspend = config.sandbox.vm && tunnel !== undefined ? hostedSuspend({ phase: { config, logger, services }, tunnel, alarm }) : undefined;
    let inCharge = false;
    if (config.idleStopMinutes > 0) {
        shutdown.push(
            startIdleStop(
                { minutes: config.idleStopMinutes, logger },
                {
                    ...DEFAULT_PROBES,
                    working: () => workingNow(services, "idle-stop").length,
                    nextPromisedWakeAt: () => nextPromisedWakeAt(services),
                    leftRunning: () => services.agents.list().filter((agent) => runningJobsOf(services.conversations, agent.id).length > 0).length,
                    alarmBoot: () => alarm.alarmBoot() || alarm.requestBoot(),
                    prepareSleep: alarm.prepare,
                    cancelSleep: alarm.cancel,
                    beforeStop: async () => {
                        await alarm.sleeping();
                        // (2026-11-27) The connections their owners let the platform hold while it sleeps, beside the hooks.
                        const handedOver = consentedSleepWatches(services, config.sandbox.vm)
                            .then((watches) => handOverSleepWatches(config, logger, watches))
                            .catch((error: Error) => logger.warn({ err: error }, "idle-stop: the connections to hold while asleep could not be read"));
                        const [{ told, answered }] = await Promise.all([beforeHostedSleep(), handedOver]);
                        if (answered < told) {
                            logger.warn({ told, answered }, "idle-stop: not every extension finished its before-sleep hook in time; stopping anyway");
                        }
                    },
                    suspend: async () => inCharge && suspend !== undefined && (await suspend()),
                },
                // Named as the initiator before the SIGTERM main.ts answers, so the stop and the next boot say why.
                async () => {
                    await fileRestartResume(config.historyRoot).announce?.({
                        by: "daemon",
                        action: "stop",
                        reason: `idle-stop: nobody connected and nothing running for ${String(config.idleStopMinutes)} minutes`,
                    });
                    process.kill(process.pid, "SIGTERM");
                },
            ),
        );
    }
    return {
        takeCharge: () => {
            inCharge = true;
            void alarm.retractAtBoot();
        },
    };
};
