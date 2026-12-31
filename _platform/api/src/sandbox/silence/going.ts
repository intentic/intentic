import type { GoingReason, HostGoingReason } from "@intentic/api-contract";
import { MINUTE_MS } from "../../durations.js";

/* THE LAST WORD OF WHAT GOES AWAY ON PURPOSE (2026-12-31): a sandbox's daemon as it is stopped (POST /sandbox/going), or
 * its computer as it is switched off or put to sleep (POST /host-report/going). Written on the row and never cleared; it
 * explains only a silence that began beside it. */

export const COMPUTER_GOING = { sleep: `computer-sleep`, shutdown: `computer-shutdown`, agent: `computer-agent` } as const satisfies Record<HostGoingReason, string>;
export type StoredGoing = GoingReason | (typeof COMPUTER_GOING)[HostGoingReason];

export interface Going {
    readonly at: Date;
    readonly why: StoredGoing;
}

const STORED: ReadonlySet<string> = new Set<StoredGoing>([`stop`, `restart`, `update`, `sleep`, ...Object.values(COMPUTER_GOING)]);

/** The row's word, or null for a row with none. A reason a later platform wrote reads as a stop. */
export const goingOf = (row: { readonly goingAt: Date | null; readonly goingWhy: string | null }): Going | null =>
    row.goingAt === null || row.goingWhy === null
        ? null
        : // SAFETY: the set holds exactly the names of the type.
          { at: row.goingAt, why: STORED.has(row.goingWhy) ? (row.goingWhy as StoredGoing) : `stop` };

// A stop takes half a minute after its word, an edge says what it holds once a minute and is looked at once a minute, so
// the last time a tunnel was seen can be this long after the word that it goes.
const BEFORE_MS = 4 * MINUTE_MS;
// The computer's agent ends for its own updates too, with its sandboxes left running, so its word counts only right beside
// the silence.
const AGENT_AFTER_MS = 3 * MINUTE_MS;

/** Whether the word is about the silence that began at `since`. */
export const goingExplains = (going: Going, since: Date): boolean => {
    const after = going.at.getTime() - since.getTime();
    return after >= -BEFORE_MS && (going.why !== COMPUTER_GOING.agent || after <= AGENT_AFTER_MS);
};

const COMPUTER_GOES: ReadonlySet<StoredGoing> = new Set([COMPUTER_GOING.sleep, COMPUTER_GOING.shutdown]);
const OF_THE_COMPUTER: ReadonlySet<StoredGoing> = new Set(Object.values(COMPUTER_GOING));

/** Whether `next` replaces the word a row holds. Beside each other, the computer going down says more than the sandbox on
 * it, which only knows it was asked to stop or restart, and the agent's own says least. */
export const replacesGoing = (held: Going | null, next: StoredGoing, now: Date): boolean => {
    if (held === null || now.getTime() - held.at.getTime() > BEFORE_MS) {
        return true;
    }
    return next === COMPUTER_GOING.agent ? held.why === COMPUTER_GOING.agent : OF_THE_COMPUTER.has(next) || !COMPUTER_GOES.has(held.why);
};
