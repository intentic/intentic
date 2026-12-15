import type { Logger } from "pino";
import { anySignal, createBackoff, Latest, sleep } from "@intentic/base/async";
import { containerDrift } from "@intentic/sandbox-contract/protocol/container-requirements";
import { sandboxIdFromToken } from "@intentic/sandbox-contract/tunnel-ids";
import type { Config } from "../../env.config.js";
import type { BootTracker } from "../boot/boot.js";
import type { ReachPosture } from "./reach-posture.js";
import { type CgroupReading, readCgroup } from "../resources/cgroup.js";
import { reportToPlatform } from "../platform-client.js";
import { startedEnv } from "../../seams/sealed-env.js";

// Whether anybody can actually reach this sandbox, which announce next door does not answer: a daemon can boot and
// register while its public tunnel serves nobody. Nothing else can check this from outside, so the box probes its own
// public address and reports the verdict over its outbound channel, not through the tunnel that might be what's broken.

// The probe's own public name must answer with our sandboxId; matching it is what makes this a proof, not a ping.
interface HealthAnswer {
    readonly sandboxId?: unknown;
}

// This runs on a loop, so one hung probe (a tunnel with nothing bound behind it) must not stall the whole report.
const PROBE_TIMEOUT_MS = 10_000;
// Backoff floor and ceiling while unreachable; a cold box's share can take seconds to come up, so early misses are expected.
const MIN_BACKOFF_MS = 3_000;
const MAX_BACKOFF_MS = 30_000;
// How long the setup wizard waits before giving up; the two must agree, or the page waits on a report that stopped.
const REACH_GIVE_UP_MS = 5 * 60_000;

// Same shape as the announce block beside it (/health carries both), so doctor/postflight can name whichever link
// broke.
export interface ReachState {
    // off, nothing to probe
    // checking, no verdict yet
    // reachable, its own public address answered with our id
    // unreachable, it did not
    readonly state: "off" | "checking" | "reachable" | "unreachable";
    // Why, for "unreachable", already in the user's terms since the wizard renders it verbatim.
    readonly detail?: string;
    // False once the give-up window is spent; only a restart retries after that.
    readonly retrying?: boolean;
    readonly at?: number;
}

export interface ReachReporter {
    /* WHETHER THERE IS ANYTHING TO WAIT FOR is the posture's to say (reach-posture.ts), so it is asked for here rather than guessed at from config. */
    readonly start: (posture: ReachPosture) => void;
    readonly stop: () => void;
    readonly status: () => ReachState;
    /* NETD'S TUNNEL TO THE EDGE CAME UP, the one moment an unreachable verdict is known to be stale. Without it a fabric
       down longer than the give-up window (a dev ingress crash-looping, an edge redeploy) left the "does not answer at its
       public address" card standing after the address was answering again, until somebody restarted the sandbox. */
    readonly tunnelUp: () => void;
}

const wording = (publicUrl: string) => ({
    timedOut: `${publicUrl} accepted the connection but never answered: its tunnel is up with nothing behind it yet.`,
    unreachable: `${publicUrl} could not be reached from inside the sandbox, its tunnel has not come up.`,
    status: (code: number) => `${publicUrl} answered ${code} instead of this sandbox, its tunnel is not routing here yet.`,
});

// One round trip to our own public address, over plain fetch since this must verify TLS like a real browser would.
// Every failure is worded for the setup page it lands on, and for the lane this sandbox is actually on. `signal` is the
// caller's stop, which cuts the probe as its own timeout does.
export const probeSelf = async (
    publicUrl: string,
    expectedId: string | undefined,
    signal?: AbortSignal,
): Promise<{ ok: true } | { ok: false; detail: string }> => {
    const says = wording(publicUrl);
    let response: Response;
    try {
        response = await fetch(`${publicUrl}/health`, { signal: anySignal(AbortSignal.timeout(PROBE_TIMEOUT_MS), signal) });
    } catch (error) {
        const timedOut = error instanceof DOMException && error.name === "TimeoutError";
        return { ok: false, detail: timedOut ? says.timedOut : says.unreachable };
    }
    if (!response.ok) {
        return { ok: false, detail: says.status(response.status) };
    }
    const body = (await response.json().catch(() => undefined)) as HealthAnswer | undefined;
    // A 200 from something else is the worst failure to leave unnamed: traffic looks healthy and goes elsewhere.
    if (expectedId !== undefined && typeof body?.sandboxId === "string" && body.sandboxId !== expectedId) {
        return { ok: false, detail: `${publicUrl} is answering for a different sandbox, this address is not (or not yet) ours.` };
    }
    return { ok: true };
};

// Where boot stands, riding each report: absent until the tracker exists.
const bootSnapshot = (tracker: BootTracker | undefined): { ready: boolean; step?: string; done: number; total: number } | undefined => {
    const progress = tracker?.progress();
    if (progress === undefined) {
        return undefined;
    }
    const running = progress.steps.find((step) => step.state === "running");
    return {
        ready: progress.ready,
        ...(running === undefined ? {} : { step: running.label }),
        done: progress.steps.filter((step) => step.state === "done" || step.state === "failed").length,
        total: progress.steps.length,
    };
};

// `bootOf` is fetched at call time since the reporter and tracker are composed in the same literal (composition.ts); it
// rides boot progress and CPU throttling onto the report, both optional and absent from an older daemon.
export const createReachReporter = (
    config: Config,
    logger: Logger,
    bootOf: () => BootTracker | undefined = () => undefined,
    cgroup: () => Promise<CgroupReading> = () => readCgroup(),
): ReachReporter => {
    let status: ReachState = { state: "off" };
    // Whether start() began probing and stop() has not ended it: only then may a tunnel coming up probe again.
    let probing = false;
    let unsubscribeBoot: (() => void) | undefined;
    // From start() to stop(). A stop aborts the probe in flight and ends the wait between probes, and the loop reads it
    // after every step, so nothing is probed, reported or scheduled once it has happened.
    const watching = new Latest();
    const publicUrl = config.sandbox.publicUrl;
    const expectedId = sandboxIdFromToken(config.connectToken);

    // Best-effort by construction: a platform that can't be reached is the announce's problem to report, not this one's
    // to duplicate.
    // retrying is the caller's to state: the converged re-post sends an earlier verdict on purpose.
    const tell = async (reach: ReachState["state"], detail?: string, retrying?: boolean): Promise<void> => {
        if (reach === "off") {
            return;
        }
        const boot = bootSnapshot(bootOf());
        const cpu = (await cgroup()).cpuThrottle;
        // Sent on every report: this is the only channel that still works when the tunnel itself is broken.
        // Read from the env the container was STARTED with: boot seals the grant out of process.env, and reading what is
        // left reported every sandbox as missing it (sealed-env.ts, 2026-10-07).
        const drift = containerDrift(startedEnv());
        const answer = await reportToPlatform(config, "bootReport", {
            reach,
            ...(detail === undefined ? {} : { detail }),
            ...(retrying === undefined ? {} : { retrying }),
            ...(boot === undefined ? {} : { boot }),
            ...(cpu === undefined ? {} : { cpu }),
            ...(drift.length === 0 ? {} : { drift: drift.map((gap) => ({ ...gap, missing: [...gap.missing] })) }),
        });
        if ("error" in answer) {
            logger.debug({ err: answer.error }, "reachability report could not be delivered");
        }
    };

    // Reports again once the boot chain converges, since the reach verdict may have landed minutes earlier and a wait
    // on `boot.ready` would otherwise never learn it. One re-post, then the subscription is spent.
    const reportWhenConverged = (): void => {
        const tracker = bootOf();
        if (tracker === undefined || tracker.progress().ready) {
            return;
        }
        unsubscribeBoot = tracker.subscribe((progress) => {
            if (!progress.ready) {
                return;
            }
            unsubscribeBoot?.();
            unsubscribeBoot = undefined;
            void tell(status.state, status.detail, status.retrying);
        });
    };

    const watch = async (signal: AbortSignal): Promise<void> => {
        const deadline = Date.now() + REACH_GIVE_UP_MS;
        const backoff = createBackoff({ floorMs: MIN_BACKOFF_MS, capMs: MAX_BACKOFF_MS });
        // Says "checking" before the first probe resolves, so the page knows a daemon exists and is testing itself.
        await tell("checking", undefined, true);
        // allow(product-polling): retry backoff probing the public address until it answers or the give-up window is spent.
        while (!signal.aborted) {
            const verdict = await probeSelf(publicUrl, expectedId, signal);
            if (signal.aborted) {
                return; // a probe cut by the stop says nothing about the address
            }
            if (verdict.ok) {
                logger.info({ publicUrl }, "sandbox is reachable at its public address");
                status = { state: "reachable", at: Date.now() };
                await tell("reachable");
                return; // Proved: go quiet, like the announce does after its ack.
            }
            const spent = Date.now() >= deadline;
            logger.warn({ publicUrl, detail: verdict.detail }, "sandbox is not reachable at its public address yet");
            status = { state: "unreachable", detail: verdict.detail, retrying: !spent, at: Date.now() };
            // retrying stays true until spent: only the last post promotes a quiet wait into a standing card.
            await tell("unreachable", verdict.detail, !spent);
            if (spent) {
                return;
            }
            await sleep(backoff.next(), { signal });
        }
    };

    return {
        start: (posture) => {
            /* THE ONE VERDICT THAT IS SETTLED THE MOMENT IT IS ASKED, and getting it wrong cost somebody. */
            if (posture.by === "loopback") {
                const detail =
                    `nothing will answer at ${publicUrl}: this sandbox has no reachability — ${posture.reason} — so its daemon dials no edge. ` +
                    `Re-run its setup command from the setup screen, which carries the values it is missing; until then it answers on its own machine only.`;
                logger.warn({ publicUrl, detail }, "sandbox has a public address it cannot serve");
                status = { state: "unreachable", detail, retrying: false, at: Date.now() };
                // retrying: false because a posture refusal never enters the probe loop; there's nothing to retry.
                void tell("unreachable", detail, false);
                return;
            }
            status = { state: "checking", at: Date.now() };
            probing = true;
            reportWhenConverged();
            void watch(watching.next());
        },
        tunnelUp: () => {
            // "checking" has a probe on its way and "reachable" is proved; only a standing miss is worth probing again,
            // and at once, with a fresh give-up window, whether the loop is between probes or has already given up.
            if (!probing || status.state !== "unreachable") {
                return;
            }
            logger.info({ publicUrl }, "the tunnel is up again: probing the public address again");
            status = { state: "checking", at: Date.now() };
            void watch(watching.next());
        },
        stop: () => {
            probing = false;
            watching.abort();
            unsubscribeBoot?.();
            unsubscribeBoot = undefined;
        },
        status: () => status,
    };
};
