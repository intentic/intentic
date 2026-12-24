import { setTimeout as delay } from "node:timers/promises";
import type { Logger } from "pino";
import type { Config } from "../../../config.js";
import { FlyError, getMachine, isFlyCapacity, LIVE_STATES, startMachine, stopMachine, SUSPENDED_STATES } from "../fly/fly.js";

// How often a start is asked of a machine that is still being suspended, or whose snapshot was just thrown away, and the
// pause between: Fly writes a machine's memory out for up to some fifteen seconds.
const START_ATTEMPTS = 15;
const START_RETRY_MS = 1_000;
// How many refusals to resume a snapshot it takes to throw it away and boot cold.
const RESUME_REFUSALS = 2;

interface HostedMachineRef {
    readonly appName: string;
    readonly machineId: string;
}

interface StartRefusal {
    readonly error: unknown;
    // The state the refusal found the machine in, empty when Fly would not say.
    readonly state: string;
}

// Asks for one start: undefined once the machine is up or on its way there.
const askStart = async (token: string, { appName, machineId }: HostedMachineRef): Promise<StartRefusal | undefined> => {
    try {
        await startMachine(token, appName, machineId);
        return undefined;
    } catch (error) {
        // allow(silent-catch): a state that cannot be read leaves Fly's own refusal to stand
        const machine = await getMachine(token, appName, machineId).catch(() => undefined);
        const state = machine?.state ?? ``;
        return LIVE_STATES.has(state) ? undefined : { error, state };
    }
};

// Whether Fly answered that it will not resume a snapshot it holds, rather than not answering.
const refusedToResume = ({ error, state }: StartRefusal): boolean => state === `suspended` && error instanceof FlyError && error.status !== undefined;

/* Starts a stopped or suspended machine; Fly's refusal for one that's already live or mid-replace both read as success
 * here: the browser's own probe decides when the sandbox is truly back.
 * (2026-12-24) A suspended machine (wake/hosted-suspend.ts) resumes on the same start, and Fly boots it cold by itself
 * when the snapshot is gone. Two cases are left to this: one still being suspended, which is asked again until it takes
 * the start, and one Fly will not resume, whose snapshot is discarded by a stop so the next start boots it cold. A host
 * with no room, or a start that went unanswered, says nothing about the snapshot, which stays. */
export const startHosted = async (config: Config, hosted: HostedMachineRef, logger?: Logger): Promise<void> => {
    const { flyApiToken } = config.hosted;
    let refusals = 0;
    let discarded = false;
    // allow(product-polling): a refused start is retried, and Fly tells nobody when a machine has finished suspending; at most START_ATTEMPTS, only for a machine asleep by suspend.
    for (let attempt = 1; ; attempt += 1) {
        const refused = await askStart(flyApiToken, hosted);
        if (refused === undefined) {
            return;
        }
        if (attempt >= START_ATTEMPTS || isFlyCapacity(refused.error) || !(discarded || SUSPENDED_STATES.has(refused.state))) {
            throw refused.error;
        }
        refusals += refusedToResume(refused) ? 1 : 0;
        if (!discarded && refusals >= RESUME_REFUSALS) {
            logger?.warn({ err: refused.error, app: hosted.appName }, `hosted wake: the provider would not resume the suspended machine; its snapshot is discarded and it boots cold`);
            await stopMachine(flyApiToken, hosted.appName, hosted.machineId);
            discarded = true;
        }
        await delay(START_RETRY_MS);
    }
};
