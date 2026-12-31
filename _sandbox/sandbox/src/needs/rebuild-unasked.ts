import { DEVICE_FEATURE_LIVE_APPLY, deviceSupports } from "@intentic/sandbox-contract/schemas/hosts";
import { liveApplyOf } from "../environment/live/live-apply.js";
import { knownRebuildWaiter } from "../environment/rebuild-waiter.js";
import type { Services } from "../composition.js";
import type { RebuildWhenIdle } from "../hosts/idle/rebuild-when-idle.js";
import { hostRunningSelf } from "../hosts/self-host.js";
import { onRuntimeChange } from "../seams/runtime-feed.js";
import { HOSTED_MACHINE, hostedSelfChangeable } from "../system/updates/hosted-self-change.js";
import { stagedUpdate } from "../system/updates/staged-update.js";

/* THE REBUILD A YES THE GUARDRAILS GAVE STARTS.

   Approving a tool only writes the overlay: it reaches the running container with a rebuild, which restarts this
   sandbox. After a person's Approve that rebuild is their Rebuild press. After the owner's guardrails approved an
   environment proposal without a card (`capabilities.proposals`), the restart is theirs to answer too
   (`sandbox.restart`): allowed, the rebuild is asked of the device running this sandbox through the same
   rebuild-when-idle wait the Environment card's button uses (environment/rebuild-waiter.ts), so it starts only at a
   quiet moment: no agent mid-turn (the asking turn included), and, since nobody pressed for it, nobody at the editor.
   The turns it cuts resume after it, and the card shows the wait and can call it off. Asked, or with no connected device known to run this sandbox, the rebuild waits for the owner's press,
   as before.

   (2026-12-09) Where the change only adds to what the container runs and its device can apply it live
   (environment/live/live-apply.ts, the `live-apply` feature), the same allowed yes applies it without a restart instead
   (`ic sandbox apply`): nothing is cut, so nothing is waited for. Still only under an allowed `sandbox.restart`:
   that answer is the owner's word on the environment reaching the running container unasked, restart or not. Not over a
   newer release already downloaded: the device refuses to apply onto an image that has moved on, and the rebuild builds
   on that release, so one restart at the quiet moment brings both.

   (2026-12-19) A HOSTED sandbox has no device: the same wait hands the rebuild to the platform at a quiet moment
   (system/updates/hosted-self-change.ts), which builds it on a machine of its own while the sandbox keeps working, then restarts
   it onto the result. Nothing there applies live. */

// What it waits for is seams/restart/quiet-holds.ts, said as an agent that plans around it needs it.
const atAQuietMoment = (then: string): string =>
    `The rebuild that puts it in this container starts by itself at the next quiet moment: no agent mid-turn (this turn included), nobody using the editor, no terminal busy in the last ten minutes and nothing scheduled in the next ten. The owner can start it sooner on the Environment card. ${then} This conversation is continued once the rebuilt container has it.`;

const IDLE_REBUILD = atAQuietMoment("It restarts the sandbox, and the turns it cuts resume after it.");

const HOSTED_IDLE_REBUILD = atAQuietMoment(
    "Intentic builds it on a machine of its own (a few minutes, while this sandbox keeps working), then restarts the sandbox onto it, and the turns that restart cuts resume after it.",
);

const LIVE_APPLY =
    "It goes into this sandbox now, without a restart, once the device has built it (usually a minute or two): what it installs is then there for every command. Environment variables it sets reach programs started afterwards (a new terminal, the next turn); this turn's shell keeps the ones it started with.";

// Whether this change can go in live on `host`: the device's agent and ic can, no newer release is downloaded there, and
// the overlays say it only adds.
const appliesLive = async (services: Services, host: string): Promise<boolean> =>
    deviceSupports(services.hostHub.state(host).facts, DEVICE_FEATURE_LIVE_APPLY) &&
    (await stagedUpdate(services.config.historyRoot)) === undefined &&
    (await liveApplyOf(services))?.eligible === true;

/**
 * Starts the rebuild of `hash` after the guardrails' yes, where their `sandbox.restart` answer allows it: what the agent
 * is told then, or undefined when the rebuild waits for the owner's press.
 */
export const rebuildUnasked = async (services: Services, hash: string | undefined): Promise<string | undefined> => {
    if (hash === undefined || services.guardrails.rule("sandbox.restart").rule !== "allow") {
        return undefined;
    }
    const waiter = knownRebuildWaiter(services);
    const hosted = hostedSelfChangeable(services.config);
    const host = waiter === undefined ? undefined : hosted ? HOSTED_MACHINE : await hostRunningSelf(services);
    if (waiter === undefined || host === undefined) {
        return undefined;
    }
    const live = !hosted && (await appliesLive(services, host));
    if ((await waiter.ask({ host, hash, live })) === "unnamed") {
        return undefined;
    }
    if (live) {
        services.logger.info({ host, hash }, "environment: the guardrails approved a tool; it is applied to the running sandbox without a restart");
        return LIVE_APPLY;
    }
    services.logger.info({ host, hash }, "environment: the guardrails approved a tool; the rebuild waits for a quiet moment");
    return hosted ? HOSTED_IDLE_REBUILD : IDLE_REBUILD;
};

/** Whether steps added to this sandbox's image now would go into the running container without a restart. */
export const addsWithoutRestart = async (services: Services): Promise<boolean> => {
    const { sandbox } = services.config;
    const host = sandbox.vm || sandbox.manager !== undefined || knownRebuildWaiter(services) === undefined ? undefined : await hostRunningSelf(services);
    return (
        host !== undefined &&
        deviceSupports(services.hostHub.state(host).facts, DEVICE_FEATURE_LIVE_APPLY) &&
        (await stagedUpdate(services.config.historyRoot)) === undefined &&
        // What waits already goes in with them, or keeps them out.
        (await liveApplyOf(services))?.eligible !== false
    );
};

/**
 * Asks for the restart onto the approved overlay `hash` for the person who pressed (`askedBy`, their email), at the next
 * quiet moment; false where nothing here can ask for one, and it is theirs to start.
 */
export const restartWhenQuiet = async (services: Services, hash: string, askedBy: string | undefined): Promise<boolean> => {
    const waiter = knownRebuildWaiter(services);
    const host = waiter === undefined ? undefined : hostedSelfChangeable(services.config) ? HOSTED_MACHINE : await hostRunningSelf(services);
    return waiter !== undefined && host !== undefined && (await waiter.ask({ host, hash, askedBy })) !== "unnamed";
};

// Past this the build is left to finish by itself: the Environment card goes on saying where it is.
const LIVE_WAIT_MS = 30 * 60_000;

// Every move of the wait is told on the feed. `until` ends only the waiting: the device is already at it.
const throughWithIt = async (waiter: RebuildWhenIdle, until: AbortSignal): Promise<void> => {
    const { promise, resolve } = Promise.withResolvers<void>();
    const look = (): void => {
        if (until.aborted || waiter.state()?.phase !== "rebuilding") {
            resolve();
        }
    };
    const unhear = onRuntimeChange((domains) => (domains.includes("environment") ? look() : undefined));
    until.addEventListener("abort", look);
    look();
    await promise;
    unhear();
    until.removeEventListener("abort", look);
};

/**
 * Puts the approved overlay `hash` into the running container for an owner who just asked for what is in it, where that
 * takes no restart, and resolves once the device is through with it, however it ended. Does nothing where only a rebuild
 * can: whether one is still needed is overlay.ts `overlayWaiting`'s to say afterwards.
 */
export const applyWithoutRestart = async (services: Services, hash: string, signal: AbortSignal): Promise<void> => {
    const waiter = knownRebuildWaiter(services);
    const host = waiter === undefined || hostedSelfChangeable(services.config) ? undefined : await hostRunningSelf(services);
    if (
        waiter === undefined ||
        host === undefined ||
        !(await appliesLive(services, host)) ||
        (await waiter.ask({ host, hash, live: true })) === "unnamed"
    ) {
        return;
    }
    services.logger.info({ host, hash }, "environment: the owner's copy brought tools; they are applied to the running sandbox without a restart");
    await throughWithIt(waiter, AbortSignal.any([signal, AbortSignal.timeout(LIVE_WAIT_MS)]));
};
