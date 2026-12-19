import { hostRunningSandbox } from "@intentic/sandbox-contract/schemas/devices";
import { builtFromCheckout } from "@intentic/sandbox-contract/state/sandbox-build";
import { ORIGIN_HOST } from "@intentic/sandbox-run";
import { fileRestartResume } from "../system/restart-resume.js";
import type { BootPhase } from "./boot-phase.js";
import { nextPromisedWake } from "./promised-wakes.js";
import { workingNames } from "./working-now.js";
import type { Services } from "../composition.js";
import { runningBuild } from "../environment/overlay.js";
import { devices, manageDeviceSandbox } from "../hosts/device-reports.js";
import { hostRunningSelf, ownSlug } from "../hosts/self-host.js";
import { publishRuntimeChange } from "../seams/runtime-feed.js";
import { isDevBuild } from "../version.js";
import { lastTerminalActivity } from "../system/sleep/idle-stop.js";
import { connectedCount, peopleAtEditor, subscribePresence } from "../system/presence.js";
import { type AutoUpdateActivity, type AutoUpdateOffer, createAutoUpdater, holdAutoUpdater } from "../system/updates/auto-update.js";
import { breakingNotes } from "../system/updates/release-notes.js";
import { preparingUpdate, stagedUpdate, updateOutcome, watchUpdateMarkers } from "../system/updates/staged-update.js";
import { fileUpdatePolicy } from "../system/updates/update-policy.js";
import { fileUpdateSkip } from "../system/updates/update-skip.js";
import { checkLatestNow, latestVersion } from "../system/updates/version-check.js";
import { HOSTED_MACHINE, hostedSelfChange, hostedSelfChangeable, platformSelfDoor } from "../system/updates/hosted-self-change.js";

// Where the automatic update (system/updates/auto-update.ts) meets the rest of the daemon: what it reads to judge the moment, and the
// one door it uses to ask the machine. Started where a machine's `ic` swaps this container, and (2026-12-19) on a hosted
// machine, whose door is the platform (system/updates/hosted-self-change.ts): never on a container Docker Compose runs
// (SANDBOX_MANAGER), a checkout-built base (an update would replace what the checkout built), a dev build, or a container
// no machine knows by name. Either way the owner's guardrails decide whether a restart may happen unasked at all
// (`sandbox.restart`): asked, every update waits for the press.

// The soonest moment the sandbox promised somebody (promised-wakes.ts): an automation's next run, a cron's too, unlike
// idle-stop (a restart landing on its minute would fire it late for nothing), a scheduled message, a held turn booked for
// its reset, an approved post and a held wake's countdown.
const soonestDue = async (services: Services): Promise<number> => (await nextPromisedWake(services, "restart")) ?? 0;

const activityOf = async (services: Services): Promise<AutoUpdateActivity> => {
    const [terminalAt, dueAt] = await Promise.all([lastTerminalActivity(), soonestDue(services)]);
    // Everything mid-flight that a restart would cut, by the name the board or the run shows it under, once each.
    const working = workingNames(services, "restart");
    return { working, people: peopleAtEditor(), connected: connectedCount(), terminalAt, dueAt };
};

const offerOf = async (services: Services): Promise<AutoUpdateOffer> => {
    const root = services.config.historyRoot;
    const [staged, preparing, skipped, outcome] = await Promise.all([
        stagedUpdate(root),
        preparingUpdate(root, Date.now()),
        fileUpdateSkip(root).skipped(),
        updateOutcome(root),
    ]);
    const version = services.info?.version;
    const givenUp = outcome !== undefined && (outcome.result === "restored" || outcome.result === "rolled-back") ? outcome.to : undefined;
    return { running: version, staged, preparing: preparing !== undefined, latest: latestVersion(), skipped, givenUp, breaking: breakingNotes(version).length > 0 };
};

// A hosted machine downloads nothing ahead: the platform pulls the image as it restarts, so the release on offer is the
// one ready to take. What the owner skipped still is not taken; one the owner went back from the platform refuses.
const hostedOfferOf = async (services: Services): Promise<AutoUpdateOffer> => {
    const latest = latestVersion();
    const version = services.info?.version;
    const skipped = await fileUpdateSkip(services.config.historyRoot).skipped();
    const staged = latest === undefined ? undefined : { version: latest, channel: "stable", at: 0 };
    return { running: version, staged, preparing: false, latest, skipped, givenUp: undefined, breaking: breakingNotes(version).length > 0 };
};

// The owner's guardrails ask before this sandbox restarts: every update waits for a person's press.
const restartAsks = (services: Services) => (): boolean => services.guardrails.rule("sandbox.restart").rule !== "allow";

// The hosted lane: the platform restarts this sandbox onto the image it offers (system/updates/hosted-self-change.ts).
const startHostedAutoUpdate = ({ config, services, logger, shutdown }: BootPhase): void => {
    const updater = createAutoUpdater({
        offer: () => hostedOfferOf(services),
        activity: () => activityOf(services),
        policy: fileUpdatePolicy(config.historyRoot),
        host: () => Promise.resolve(HOSTED_MACHINE),
        relay: () => hostedSelfChange(platformSelfDoor(config), { op: "update" }),
        restartResume: fileRestartResume(config.historyRoot),
        asks: restartAsks(services),
        slug: HOSTED_MACHINE,
        changed: () => publishRuntimeChange("update"),
        lookForRelease: () => void checkLatestNow(),
        logger,
        // Nothing to take changes only when a release is found, the owner skips one or flips the switch: each pokes it.
        markersWatched: true,
    });
    const release = holdAutoUpdater(updater);
    const unsubscribe = subscribePresence(() => updater.poke());
    shutdown.push(() => {
        unsubscribe();
        updater.stop();
        release();
    });
};

export const startAutoUpdate = (phase: BootPhase): void => {
    const { config, traits, role, services, logger, shutdown } = phase;
    if (traits.containerUpdates && role.container && !isDevBuild && hostedSelfChangeable(config)) {
        startHostedAutoUpdate(phase);
        return;
    }
    const slug = ownSlug(services);
    const swappedByIc =
        traits.containerUpdates &&
        role.container &&
        !config.sandbox.vm &&
        !isDevBuild &&
        config.sandbox.name !== ORIGIN_HOST &&
        // Compose owns the container: an `ic` swap would recreate it out from under Compose.
        config.sandbox.manager === undefined &&
        !builtFromCheckout(runningBuild(config.sandbox));
    if (!swappedByIc || slug === undefined) {
        return;
    }
    // What ic writes on /history (a download staged, running, given up on) is heard as it lands, so nothing is polled
    // while there is nothing to take; a directory that cannot be watched keeps the poll.
    let poke = (): void => undefined;
    const unwatch = watchUpdateMarkers(config.historyRoot, () => poke());
    const updater = createAutoUpdater({
        offer: () => offerOf(services),
        activity: () => activityOf(services),
        policy: fileUpdatePolicy(config.historyRoot),
        host: async (fresh) => (fresh ? hostRunningSandbox(await devices(services), slug) : await hostRunningSelf(services)),
        relay: (host, flow) => manageDeviceSandbox(services, host, flow),
        restartResume: fileRestartResume(config.historyRoot),
        asks: restartAsks(services),
        slug,
        changed: () => publishRuntimeChange("update"),
        lookForRelease: () => void checkLatestNow(),
        logger,
        markersWatched: unwatch !== undefined,
    });
    poke = () => updater.poke();
    const release = holdAutoUpdater(updater);
    // Somebody arriving at the editor, or leaving it, is the likeliest thing to start or stop a countdown.
    const unsubscribe = subscribePresence(() => updater.poke());
    shutdown.push(() => {
        unwatch?.();
        unsubscribe();
        updater.stop();
        release();
    });
};
