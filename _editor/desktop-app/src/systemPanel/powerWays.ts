import type { IntenticOsStatus } from "@intentic/sandbox-contract/schemas/intentic-os";
import type { IntenticOsPowerState } from "@intentic/sandbox-contract/schemas/intentic-os-power";
import type { IconName } from "@intentic/ui";
import type { OsRunEnd, OsVerb } from "../desktopOs";
import { endSaidOf, type OsRunProgress, type OsWaiting, waitingOf } from "../device/intenticOs/systemCard";

// THE WAYS THIS COMPUTER STOPS, under the power's sign (PowerPanel.vue): lightest first, as every desktop's power menu has
// them. Pure, so each machine is tested by value (powerWays.test.ts).

export type PowerWay = `rest` | `sleep` | `restart` | `shutdown`;

export const POWER_ICONS = { rest: `screen`, sleep: `moon`, restart: `refresh`, shutdown: `power` } as const satisfies Record<PowerWay, IconName>;

/** The screen off and asleep once ic has said its power (an older ic has neither), asleep only where it can; restarting and
 *  turning off on every machine, whatever else could be read. */
export const powerWaysOf = (power: IntenticOsPowerState | undefined): PowerWay[] => [
    ...(power === undefined ? [] : [`rest` as const]),
    ...(power?.canSleep === true ? [`sleep` as const] : []),
    `restart`,
    `shutdown`,
];

/** What a restart comes to: what ic says waits for the next boot, else what the bar says, an update staged. */
export const restartIntoOf = (system: IntenticOsStatus | undefined, updateStaged: boolean): OsWaiting | undefined =>
    system === undefined ? (updateStaged ? `update` : undefined) : waitingOf(system);

/** How a stop this window asked for stands: on its way, or ended in a way worth saying, with ic's reason. */
export type PowerStanding =
    { readonly kind: `going`; readonly key: string } | { readonly kind: `failed`; readonly key: string; readonly reason: string | undefined };

/** What is said while a change that takes this computer down runs (`apply`, system.ts): a restart into an update or the
 *  version before says which. */
const goingKey = (verb: OsVerb): string =>
    verb === `update` || verb === `rollback` ? `desktop.os.running.${verb}Apply` : `desktop.os.running.${verb}`;

/** The words of the panel while this computer goes down or after it did not, as message keys; nothing for a change that
 *  takes nothing down (a download, a switch of channel), whose lines and end are System settings' to say. Pure. */
export const powerStandingOf = (run: OsRunProgress | undefined, end: OsRunEnd | undefined, error: string | undefined): PowerStanding | undefined => {
    if (run !== undefined) {
        return run.apply ? { kind: `going`, key: goingKey(run.verb) } : undefined;
    }
    if (error !== undefined) {
        return { kind: `failed`, key: `desktop.os.didntStart`, reason: error };
    }
    if (end === undefined || !end.apply) {
        return undefined;
    }
    const reason = end.reason ?? undefined;
    switch (endSaidOf(end)) {
        case `restarting`:
            return { kind: `going`, key: `desktop.os.restarting` };
        case `shuttingDown`:
            return { kind: `going`, key: `desktop.os.running.shutdown` };
        case `failed`:
            return { kind: `failed`, key: `desktop.os.didntFinish.${end.verb}`, reason };
        case `timedOut`:
            return { kind: `failed`, key: `desktop.os.timedOut`, reason };
        case `notOs`:
        case `busy`:
            return { kind: `failed`, key: `desktop.os.${end.outcome}`, reason: undefined };
        default:
            return undefined;
    }
};
