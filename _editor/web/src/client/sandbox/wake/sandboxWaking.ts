import type { SandboxSummary } from "@intentic/api-contract";
import type { ConnectionState } from "../connection";
import { sleepOfSandbox } from "./sandboxAnswer";
import { WAKE_FAST_RETRY_MS, wakePendingFor } from "./wakeWindow";

/**
 * Whether the sandbox is known to be on its way up: a wake this browser asked for was taken and is still expected
 * (wakeWindow.ts), or the platform's list says it sleeps and opening it starts it, which holds from the first paint
 * of a page opened on it, before the first dial has failed and the wake been asked. Neither once the platform refused the
 * wake (spent hours, a suspended lane), nor for one asleep on a computer that is off, nor past the wake's own patience:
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
    const sleep = sleepOfSandbox(box);
    if (sleep?.wakeable === false) {
        return false;
    }
    const young = state.unavailableSince === undefined || now - state.unavailableSince < WAKE_FAST_RETRY_MS;
    return wakePendingFor(box.id, now) || (sleep !== undefined && young);
};
