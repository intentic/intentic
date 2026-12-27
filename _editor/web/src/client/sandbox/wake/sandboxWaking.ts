import type { SandboxSummary } from "@intentic/api-contract";
import type { ConnectionState } from "../connection";
import { type SandboxSleepWord, sleepOfSandbox } from "./sandboxAnswer";
import { sleeperWakingFor, WAKE_FAST_RETRY_MS } from "./wakeWindow";

// When the list's rows were read, and when each sandbox last sent this page a frame: a row read before that says how the
// sandbox was before it answered, and one that slept then and serves now is not waking when it goes quiet. (2026-12-27)
let listReadAt = 0;
const answeredAt = new Map<string, number>();

export const noteListRead = (at: number): void => {
    listReadAt = at;
};

export const noteAnswered = (sandboxId: string, at: number): void => {
    answeredAt.set(sandboxId, at);
};

// What the platform's list says of its sleep, unless the sandbox has answered here since the list was read.
export const listedSleep = (box: SandboxSummary): SandboxSleepWord | undefined => {
    if (listReadAt < (answeredAt.get(box.id) ?? 0)) {
        return undefined;
    }
    // A machine of ours already on its way up, started by another window's wake.
    return box.hosted?.state === `starting` ? { wakeable: true } : sleepOfSandbox(box);
};

/**
 * Whether the sandbox is known to be on its way up from sleep: a wake this browser asked for found it asleep and is still
 * expected to bring it back (wakeWindow.ts), or the platform's list says it sleeps and opening it starts it, which holds
 * from the first paint of a page opened on it, before the first dial has failed and the wake been asked. A sandbox that
 * only stopped answering is not waking, though this browser asked for its wake as well. Neither once the platform refused
 * the wake (spent hours, a suspended lane), nor for one asleep on a computer that is off, nor past the wake's own patience:
 * those are the diagnosis's to name.
 */
export const sandboxWaking = (
    box: SandboxSummary | undefined,
    state: Pick<ConnectionState, "unavailableSince">,
    now: number,
    refused: boolean,
): boolean => {
    if (box === undefined || refused) {
        return false;
    }
    const sleep = listedSleep(box);
    if (sleep?.wakeable === false) {
        return false;
    }
    const young = state.unavailableSince === undefined || now - state.unavailableSince < WAKE_FAST_RETRY_MS;
    return sleeperWakingFor(box.id, now) || (sleep !== undefined && young);
};
