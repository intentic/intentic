import type { DevicePairing } from "@intentic/sandbox-contract/schemas/devices";
import type { StateCopyStatus } from "@intentic/sandbox-contract/sync/state-copy";
import { currentSettings } from "./daemon/account/preferences";
import { pushDomains } from "./daemon/machine/machineKit";
import { demoState } from "./states";

// THE COPY OF THE SANDBOX'S CONVERSATIONS AND SETTINGS on the computer that syncs its files (the contract's
// sync/state-copy.ts): off, as every sandbox starts, unless `?copy=` asks for one that stands somewhere. Turned on in the
// page it is made a moment later, as a sandbox with a quiet disk has it made.

const MINUTE = 60_000;
const MADE_AFTER_MS = 5_000;
const STARTS_AFTER_MS = 2_000;

const asked = demoState(`copy`);
let turnedOn: number | undefined;
let madeAt = asked === undefined ? undefined : Date.now() - { made: 4, copying: 14, waiting: 41, failed: 134, older: 4 }[asked] * MINUTE;

/** What the computer's report says of the copy; from an agent older than the choice, the session it keeps by itself. */
export const demoStateCopy = (now: number): Pick<DevicePairing, `stateCopy` | `backupStatus`> => {
    if (asked === `older`) {
        return { backupStatus: `watching` };
    }
    const made = madeAt === undefined ? {} : { run: madeAt, at: madeAt };
    if (!currentSettings().stateCopy) {
        turnedOn = undefined;
        return { stateCopy: { wanted: false, ...made } };
    }
    if (asked !== undefined) {
        return {
            stateCopy: {
                wanted: true,
                ...made,
                ...(asked === `copying` ? { copying: true } : {}),
                ...(asked === `failed` ? { failure: `unable to flush session: session is not currently able to synchronize` } : {}),
            },
        };
    }
    if (turnedOn === undefined) {
        turnedOn = now;
        for (const ms of [STARTS_AFTER_MS, MADE_AFTER_MS]) {
            setTimeout(() => pushDomains(`sync`), ms);
        }
    }
    const since = now - turnedOn;
    if (since >= MADE_AFTER_MS) {
        madeAt = turnedOn + MADE_AFTER_MS;
        return { stateCopy: { wanted: true, run: madeAt, at: madeAt } };
    }
    return { stateCopy: { wanted: true, ...made, ...(since >= STARTS_AFTER_MS ? { copying: true } : {}) } };
};

/** What the sandbox itself says: since when the next copy has been waiting for its disk. */
export const demoStateCopyStatus = (now: number): StateCopyStatus => (asked === `waiting` && currentSettings().stateCopy === true ? { waitingSince: now - 31 * MINUTE } : {});
