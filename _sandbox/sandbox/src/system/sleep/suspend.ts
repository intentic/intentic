import { setTimeout as delay } from "node:timers/promises";
import type { HostedSleepAnswer } from "@intentic/api-contract/ingress";
import type { Logger } from "pino";
import type { Config } from "../../env.config.js";
import { callIngress } from "../platform-client.js";

/* SLEEPING BY SUSPEND, AND NOTICING THE RESUME AT ONCE (2026-12-24). An idle hosted machine asks the platform to suspend
 * it before it would stop (api hosted/wake/hosted-suspend.ts): the provider keeps its memory, and the wake carries this
 * very process on from where it froze. Nothing tells a guest that it was frozen. Every socket it held is dead without a
 * word, and its wall clock still reads the moment it froze until the machine's own init sets it right, a few hundred
 * milliseconds in. So the daemon dozes: it looks at its clocks five times a second while it waits to be frozen, and the
 * wall clock running ahead of the monotonic one between two looks is the resume, heard within a fifth of a second.
 *
 * What else ends the doze:
 * - both clocks leaping together: a resume on a hypervisor that moves the monotonic clock too, or only a stalled loop, so
 *   the platform is asked whether anybody woke this machine;
 * - the platform saying so, which it is asked every few seconds: a sleep too short to show on a clock, or a clock nothing
 *   has set right yet;
 * - `stop`: suspending is off, or not for this machine, and it stops as it always did. So does one still running, and
 *   woken by nobody, once GIVE_UP_MS have passed.
 * Time is counted in looks, never by one long timer: a frozen machine takes none. */

const LOOK_MS = 200;
// The wall clock's lead over the monotonic one between two looks that only a sleep explains.
const SLEPT_LEAD_MS = 2_000;
// Both clocks this far on between two looks: a resume, or a loop that stood still.
const LEAP_MS = 3_000;
const ASK_AGAIN_MS = 5_000;
// The provider freezes a machine within seconds of taking the suspend.
export const GIVE_UP_MS = 45_000;

export type SleepAnswer = HostedSleepAnswer["sleep"];
export type SleepAsk = (ask: "suspend" | "woken") => Promise<SleepAnswer>;

export interface Clocks {
    readonly wall: () => number;
    readonly monotonic: () => number;
    readonly wait: (ms: number) => Promise<unknown>;
}

const CLOCKS: Clocks = {
    wall: () => Date.now(),
    monotonic: () => performance.now(),
    wait: (ms) => delay(ms),
};

/** Asks the platform the hosted machine sleeps with. A platform from before the question (404) is a `stop`. */
export const platformSleepAsk =
    (config: Config): SleepAsk =>
    async (ask) => {
        const answer = await callIngress(config, { route: "hostedSleep", input: { ask }, signal: AbortSignal.timeout(20_000) });
        if (answer.status === 200 && answer.data !== undefined) {
            return answer.data.sleep;
        }
        if (ask === "suspend" && answer.status < 500) {
            return "stop";
        }
        throw new Error(answer.refusal ?? `the platform answered HTTP ${answer.status}`);
    };

/** Whether the clocks between two looks say the machine slept: surely, or only perhaps. */
export const sleptBetween = (wallMs: number, monotonicMs: number): "yes" | "maybe" | "no" => {
    if (wallMs - monotonicMs >= SLEPT_LEAD_MS) {
        return "yes";
    }
    return wallMs >= LEAP_MS ? "maybe" : "no";
};

/**
 * Asks to be suspended and waits it out. True once the machine has slept and woken, or was woken before it slept: this
 * process carries on. False when it is to stop instead.
 */
export const sleepBySuspend = async (ask: SleepAsk, logger: Pick<Logger, "info" | "warn">, clocks: Clocks = CLOCKS): Promise<boolean> => {
    let word: SleepAnswer | undefined;
    // The freeze itself can cut the first question off, so a failure decides nothing by itself; only the next answer does.
    let suspendFailed = false;
    const put = (question: "suspend" | "woken"): void => {
        void ask(question).then(
            (answer) => {
                // Woken stands, whatever an older question still brings.
                if (word !== "woken") {
                    // Woken by nobody, and the ask to be suspended came to nothing: it stops.
                    word = question === "woken" && answer === "suspending" && suspendFailed ? "stop" : answer;
                }
            },
            (error: Error) => {
                suspendFailed ||= question === "suspend";
                logger.warn({ err: error, question }, "hosted sleep: the platform did not answer");
            },
        );
    };
    put("suspend");
    let wall = clocks.wall();
    let monotonic = clocks.monotonic();
    let sinceAsked = 0;
    // allow(product-polling): nothing tells a guest it was frozen: for the seconds between asking to be suspended and being so, only looking at the clocks shows the resume. Never longer than GIVE_UP_MS of running.
    for (let ran = 0; ran < GIVE_UP_MS; ran += LOOK_MS) {
        await clocks.wait(LOOK_MS);
        const [wallNow, monotonicNow] = [clocks.wall(), clocks.monotonic()];
        const slept = sleptBetween(wallNow - wall, monotonicNow - monotonic);
        if (slept === "yes") {
            logger.info({ sleptMs: Math.round(wallNow - wall) }, "hosted sleep: resumed from suspend");
            return true;
        }
        wall = wallNow;
        monotonic = monotonicNow;
        if (word === "woken") {
            logger.info("hosted sleep: woken, by the platform's word");
            return true;
        }
        if (word === "stop") {
            return false;
        }
        sinceAsked += LOOK_MS;
        if (slept === "maybe" || sinceAsked >= ASK_AGAIN_MS) {
            sinceAsked = 0;
            put("woken");
        }
    }
    logger.warn({ ranMs: GIVE_UP_MS }, "hosted sleep: this machine was never suspended; stopping it instead");
    return false;
};
