import type { DeviceFlowLine, DeviceSandboxFlow } from "@intentic/sandbox-contract/schemas/devices";
import type { EnvironmentRebuildWait } from "@intentic/sandbox-contract/schemas/environment";
import { askedRestart, type RestartResume } from "../../system/restart-resume.js";
import { errorMessage } from "@intentic/base/errors";
import { failureForCard } from "./device-failure.js";
import { createQuietWait, type QuietWaitDeps } from "./quiet-wait.js";

// "REBUILD WHEN THEY'RE IDLE". A rebuild restarts the container every turn here runs in, and the owner pressing Rebuild
// now while four agents were mid-turn cut all four. This holds the rebuild until a quiet moment (quiet-wait.ts), then
// hands it to the connected device exactly as the button would. A turn that starts while the device builds (it builds for
// minutes before its restart) is cut at the restart, so the rebuild asks the next boot to resume what it cuts
// (restart-resume.ts). A restart for any other reason ends the wait; the card then offers the rebuild again.
//
// (2026-12-09) "APPLY NOW (NO RESTART)" is the same ask with `live`: the device puts the approved overlay's new layers
// into the running container (`ic sandbox apply`), which cuts nothing, so it is handed over at once rather than held for
// anything, and nothing is asked of the next boot. Its stream ends in words either way (done, or how far it got).
// Either failure is said on the card by its reason, not by the build log ic printed before it (device-failure.ts).

// How long this process may outlive a device stream that stopped without a word before that stop is not the cutover.
const CUTOVER_GRACE_MS = 2 * 60_000;
const LOST = "Lost contact with that device before this sandbox restarted. It may still finish; if nothing happens, rebuild again.";
const LOST_LIVE =
    "Lost contact with that device during the apply. It may still have finished: the card shows the new environment once it has. If it does not, apply again or rebuild.";

export interface RebuildWhenIdleDeps extends QuietWaitDeps {
    // The swap relayed to the device, as the Rebuild button relays it (device-reports.ts manageDeviceSandbox).
    readonly relay: (host: string, flow: DeviceSandboxFlow) => AsyncIterable<DeviceFlowLine>;
    // Why the relay would refuse the rebuild whenever it ran (flows/nix-volume-gate.ts: that device's ic would start this
    // sandbox without its Nix volume), asked as it is asked for, so the card says so at once rather than after the wait.
    readonly refusal?: (host: string, flow: DeviceSandboxFlow) => Promise<string | undefined>;
    readonly restartResume: RestartResume;
    // This sandbox's own name on its device; undefined for one no device runs by name.
    readonly slug: () => string | undefined;
    readonly cutoverGraceMs?: number;
    readonly now?: () => number;
}

export interface RebuildWhenIdle {
    // What the card shows; undefined when nothing is asked.
    readonly state: () => EnvironmentRebuildWait | undefined;
    // Asks for the rebuild of `hash` on `host`, started at once at a quiet moment; `live`, applied to the running sandbox
    // at once instead (nothing restarts). `askedBy`: who pressed for it (their email), whom it does not wait for at the
    // editor; absent for a rebuild nobody pressed for. "unnamed": this sandbox has no name a device could rebuild it by.
    readonly ask: (request: {
        readonly host: string;
        readonly hash: string;
        readonly live?: boolean | undefined;
        readonly askedBy?: string | undefined;
    }) => Promise<"unnamed" | undefined>;
    // Withdraws a waiting ask, or dismisses a failed one; one already with the device is the device's to finish.
    readonly cancel: () => "started" | undefined;
    // Stops the wait's timers, for shutdown and tests.
    readonly stop: () => void;
}

type Held = Omit<EnvironmentRebuildWait, "waitingOn" | "holds">;

// A device's flow read to its end: whether it ended in words (a result or a refusal) rather than just stopping, and the
// refusal's own words when it was one.
const followed = async (lines: AsyncIterable<DeviceFlowLine>): Promise<{ readonly answered: boolean; readonly failure?: string | undefined }> => {
    let answered = false;
    let failure: string | undefined;
    try {
        for await (const line of lines) {
            answered ||= line.kind !== "line";
            failure = line.kind === "error" ? line.message : failure;
        }
    } catch (error) {
        return { answered: true, failure: errorMessage(error) };
    }
    return { answered, failure };
};

export const createRebuildWhenIdle = (deps: RebuildWhenIdleDeps): RebuildWhenIdle => {
    const now = deps.now ?? Date.now;
    let grace: ReturnType<typeof setTimeout> | undefined;

    // The device's answer, in words, ends the wait: done, or why not.
    const settle = (request: Held, failure: string | undefined): void => {
        if (failure !== undefined) {
            deps.logger.warn({ host: request.host, live: request.live, failure }, "rebuild when idle: the device did not change this sandbox");
        }
        wait.move(request, failure === undefined ? undefined : { ...request, phase: "failed", message: failureForCard(failure) });
    };

    // The live apply's hand-over: nothing restarts, so no boot is asked to resume anything, and a stream that just stops
    // is a lost device, said as such.
    const applyLive = async (request: Held, slug: string): Promise<void> => {
        deps.logger.info({ host: request.host, hash: request.hash }, "apply now: the device puts the approved environment into this sandbox without a restart");
        const { answered, failure } = await followed(deps.relay(request.host, { op: "apply", slug, hash: request.hash }));
        settle(request, answered ? failure : LOST_LIVE);
    };

    // Handed to the device, the next boot asked to resume what the restart cuts (askedRestart). The device answering in
    // words (a refusal, or nothing to do) ends it here, the ask withdrawn; a stream that just stops is the cutover,
    // unless this process is still here to say otherwise a while later.
    const rebuild = async (request: Held): Promise<void> => {
        const slug = deps.slug();
        if (slug === undefined) {
            return;
        }
        wait.move(request, { ...request, phase: "rebuilding" });
        deps.logger.info({ host: request.host, hash: request.hash }, "rebuild when idle: nothing is in the way, the device rebuilds this sandbox now");
        await deps.restartResume.announce?.({ by: "daemon", host: request.host, action: "rebuild", reason: "environment rebuild the owner asked for, started once nothing was in flight" });
        const { answered, failure } = await followed(askedRestart(deps.restartResume, now(), deps.relay(request.host, { op: "rebuild", slug, hash: request.hash })));
        if (answered) {
            settle(request, failure);
            return;
        }
        grace = setTimeout(() => settle(request, LOST), deps.cutoverGraceMs ?? CUTOVER_GRACE_MS);
        grace.unref?.();
    };
    const wait = createQuietWait<Held>(deps, () => false, rebuild);

    return {
        state: wait.state,
        ask: async ({ host, hash, live, askedBy }) => {
            const slug = deps.slug();
            if (slug === undefined) {
                return "unnamed";
            }
            // A second ask replaces the first (a newer approved overlay, or another device): one rebuild, of what was
            // asked last. One already with the device finishes; its restart is what this asked for anyway.
            if (wait.state()?.phase === "rebuilding") {
                return undefined;
            }
            if (live === true) {
                const request: Held = { host, hash, requestedAt: now(), phase: "rebuilding", live: true };
                wait.put(request);
                void applyLive(request, slug);
                return undefined;
            }
            const request: Held = { host, hash, requestedAt: now(), phase: "waiting" };
            await wait.begin(request, askedBy, async () => {
                const message = await deps.refusal?.(host, { op: "rebuild", slug, hash });
                return message === undefined ? undefined : { ...request, phase: "failed", message };
            });
            return undefined;
        },
        cancel: () => {
            if (wait.state()?.phase === "rebuilding") {
                return "started";
            }
            wait.put(undefined);
            return undefined;
        },
        stop: () => {
            wait.stop();
            clearTimeout(grace);
        },
    };
};
