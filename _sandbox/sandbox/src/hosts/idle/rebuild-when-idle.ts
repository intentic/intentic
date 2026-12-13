import type { DeviceFlowLine, DeviceSandboxFlow } from "@intentic/sandbox-contract/schemas/devices";
import type { EnvironmentRebuildWait } from "@intentic/sandbox-contract/schemas/environment";
import { askedRestart, type RestartResume } from "../../system/restart-resume.js";
import type { Services } from "../../composition.js";
import { errorMessage } from "@intentic/base/errors";
import { publishRuntimeChange } from "../../seams/runtime-feed.js";
import { failureForCard } from "./device-failure.js";

// "REBUILD WHEN THEY'RE IDLE". A rebuild restarts the container every turn here runs in, and the owner pressing Rebuild
// now while four agents were mid-turn cut all four. This holds the rebuild until nothing a restart would cut is in
// flight (a turn, a land, a running subagent, a workflow's step: bootstrap/working-now.ts), then hands it to
// the connected device exactly as the button would. The wait lives in the sandbox, not in the page that asked: that
// page may be a phone that locks, or a tab closed long before the last agent finishes, and a wait kept there would be
// lost with it. It is kept in memory only, since the sandbox restarting for any other reason is itself the interruption
// this was waiting to avoid; the card then offers the rebuild again. A turn that starts while the device builds (it
// builds for minutes before its restart) is cut at the restart, so the rebuild asks the next boot to resume what it cuts
// (restart-resume.ts).
//
// (2026-12-09) "APPLY NOW (NO RESTART)" is the same ask with `live`: the device puts the approved overlay's new layers
// into the running container (`ic sandbox apply`), which cuts nothing, so it is handed over at once rather than held for
// the agents, and nothing is asked of the next boot. Its stream ends in words either way (done, or how far it got).
// Either failure is said on the card by its reason, not by the build log ic printed before it (device-failure.ts).

// How often an idle sandbox is looked for: turns end at their own pace, and nothing is lost by a few seconds more.
const POLL_MS = 5_000;
// How long this process may outlive a device stream that stopped without a word before that stop is not the cutover.
const CUTOVER_GRACE_MS = 2 * 60_000;
const LOST = "Lost contact with that device before this sandbox restarted. It may still finish; if nothing happens, rebuild again.";
const LOST_LIVE =
    "Lost contact with that device during the apply. It may still have finished: the card shows the new environment once it has. If it does not, apply again or rebuild.";

export interface RebuildWhenIdleDeps {
    // What a restart would cut now, by the name the board or the run shows it under (workingNames, "restart").
    readonly working: () => readonly string[];
    // The swap relayed to the device, as the Rebuild button relays it (device-reports.ts manageDeviceSandbox).
    readonly relay: (host: string, flow: DeviceSandboxFlow) => AsyncIterable<DeviceFlowLine>;
    // Why the relay would refuse the rebuild whenever it ran (flows/nix-volume-gate.ts: that device's ic would start this
    // sandbox without its Nix volume), asked as it is asked for, so the card says so at once rather than after the wait.
    readonly refusal?: (host: string, flow: DeviceSandboxFlow) => Promise<string | undefined>;
    readonly restartResume: RestartResume;
    // This sandbox's own name on its device; undefined for one no device runs by name.
    readonly slug: () => string | undefined;
    readonly logger: Pick<Services["logger"], "info" | "warn">;
    readonly pollMs?: number;
    readonly cutoverGraceMs?: number;
    readonly now?: () => number;
}

export interface RebuildWhenIdle {
    // What the card shows, waiting-on names read fresh; undefined when nothing is asked.
    readonly state: () => EnvironmentRebuildWait | undefined;
    // Asks for the rebuild of `hash` on `host`, started at once when nothing is in flight now; `live`, applied to the
    // running sandbox at once instead (nothing restarts). "unnamed": this sandbox has no name a device could rebuild it by.
    readonly ask: (request: { readonly host: string; readonly hash: string; readonly live?: boolean | undefined }) => Promise<"unnamed" | undefined>;
    // Withdraws a waiting ask, or dismisses a failed one; one already with the device is the device's to finish.
    readonly cancel: () => "started" | undefined;
    // Stops the wait's timer, for shutdown and tests.
    readonly stop: () => void;
}

type Held = Omit<EnvironmentRebuildWait, "waitingOn">;

// Every move of a wait, and of what it names, is told to the pages showing it (/environment), which asked every five
// seconds while one was held.
const told = <T>(next: T): T => {
    publishRuntimeChange("environment");
    return next;
};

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

// The live apply's hand-over: nothing restarts, so nothing waits for the agents and no boot is asked to resume anything.
// Its stream ends in words either way; one that just stops is a lost device, said as such. What the wait becomes:
// nothing once applied, the failure in the device's words otherwise.
const applyLive = async (deps: RebuildWhenIdleDeps, request: Held, slug: string): Promise<Held | undefined> => {
    deps.logger.info({ host: request.host, hash: request.hash }, "apply now: the device puts the approved environment into this sandbox without a restart");
    const { answered, failure } = await followed(deps.relay(request.host, { op: "apply", slug, hash: request.hash }));
    const said = answered ? failure : LOST_LIVE;
    if (said === undefined) {
        return undefined;
    }
    deps.logger.warn({ host: request.host, failure: said }, "apply now: the device did not apply the environment to this sandbox");
    return { ...request, phase: "failed", message: failureForCard(said) };
};

// The wait an ask starts as: failed at once when the relay would refuse the rebuild whenever it ran (`refusal`), so the
// card says why instead of first waiting for the agents; waiting otherwise.
const firstHeld = async (deps: RebuildWhenIdleDeps, request: Omit<Held, "phase">, slug: string): Promise<Held> => {
    const message = await deps.refusal?.(request.host, { op: "rebuild", slug, hash: request.hash });
    return message === undefined ? { ...request, phase: "waiting" } : { ...request, phase: "failed", message };
};

export const createRebuildWhenIdle = (deps: RebuildWhenIdleDeps): RebuildWhenIdle => {
    const now = deps.now ?? Date.now;
    let held: Held | undefined;
    let timer: ReturnType<typeof setInterval> | undefined;
    let grace: ReturnType<typeof setTimeout> | undefined;

    const stopPolling = (): void => {
        clearInterval(timer);
        timer = undefined;
    };

    // Handed to the device, the next boot asked to resume what the restart cuts (askedRestart). The device answering in
    // words (a refusal, or nothing to do) ends it here, the ask withdrawn; a stream that just stops is the cutover,
    // unless this process is still here to say otherwise a while later.
    const start = async (request: Held, slug: string): Promise<void> => {
        stopPolling();
        held = told({ ...request, phase: "rebuilding" });
        deps.logger.info({ host: request.host, hash: request.hash }, "rebuild when idle: nothing is in flight, the device rebuilds this sandbox now");
        deps.restartResume.announce?.({ by: "daemon", host: request.host, action: "rebuild", reason: "environment rebuild the owner asked for, started once nothing was in flight" });
        const current = (): boolean => held?.phase === "rebuilding" && held.requestedAt === request.requestedAt;
        const { answered, failure } = await followed(askedRestart(deps.restartResume, now(), deps.relay(request.host, { op: "rebuild", slug, hash: request.hash })));
        if (!answered) {
            grace = setTimeout(() => {
                if (current()) {
                    held = told({ ...request, phase: "failed", message: LOST });
                }
            }, deps.cutoverGraceMs ?? CUTOVER_GRACE_MS);
            grace.unref?.();
            return;
        }
        if (!current()) {
            return;
        }
        if (failure === undefined) {
            held = told(undefined);
            return;
        }
        deps.logger.warn({ host: request.host, failure }, "rebuild when idle: the device did not rebuild this sandbox");
        held = told({ ...request, phase: "failed", message: failureForCard(failure) });
    };

    // A live apply, handed over at once (applyLive); a newer ask meanwhile is the one the card shows.
    const startLive = async (request: Held, slug: string): Promise<void> => {
        stopPolling();
        held = told(request);
        const next = await applyLive(deps, request, slug);
        held = held?.requestedAt === request.requestedAt ? told(next) : held;
    };

    // What the wait names (`waitingOn`) as this look last saw it, told when it moves.
    let named = "";
    const check = (): void => {
        const slug = deps.slug();
        const working = deps.working();
        named = held?.phase === "waiting" && working.join("\n") !== named ? told(working.join("\n")) : named;
        if (held?.phase !== "waiting" || slug === undefined || working.length > 0) {
            return;
        }
        void start(held, slug);
    };

    return {
        state: () => (held === undefined ? undefined : { ...held, waitingOn: held.phase === "waiting" ? [...deps.working()] : [] }),
        ask: async ({ host, hash, live }) => {
            const slug = deps.slug();
            if (slug === undefined) {
                return "unnamed";
            }
            // A second ask replaces the first (a newer approved overlay, or another device): one rebuild, of what was
            // asked last. One already with the device finishes; its restart is what this asked for anyway.
            if (held?.phase === "rebuilding") {
                return undefined;
            }
            if (live === true) {
                void startLive({ host, hash, requestedAt: now(), phase: "rebuilding", live: true }, slug);
                return undefined;
            }
            held = told(await firstHeld(deps, { host, hash, requestedAt: now() }, slug));
            stopPolling();
            // allow(product-polling): only while a rebuild waits: workflows and extension holds announce no end, and the check reads memory only.
            timer = held.phase === "waiting" ? setInterval(check, deps.pollMs ?? POLL_MS) : undefined;
            timer?.unref?.();
            check();
            return undefined;
        },
        cancel: () => {
            if (held?.phase === "rebuilding") {
                return "started";
            }
            held = told(undefined);
            stopPolling();
            return undefined;
        },
        stop: () => {
            stopPolling();
            clearTimeout(grace);
        },
    };
};
