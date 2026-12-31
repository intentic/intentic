import { backupTroubleOwed } from "@intentic/sandbox-contract/schemas/backup-trouble";
import type { IconName } from "@intentic/ui/icons";
import { t } from "@intentic/ui/i18n";
import { type BackupDoor, backupRows, dailyOn } from "../../../../models/sandbox/devices/backups/deviceBackups";
import type { MapPort } from "./useMachinePorts";

// WHAT THE PICTURE SAYS A COMPUTER HAS BESIDE ITS SYSTEMS AND SANDBOXES (MapDoors.vue): what it lends this sandbox
// (useMachinePorts.ts) and the backups it keeps, each with where it stands said in a word or two. Pure; words built when
// read.

/** One of them: its name, and where it stands. */
export interface MapDoor {
    readonly kind: MapPort[`kind`] | `backups`;
    readonly icon: IconName;
    readonly label: string;
    readonly lit: boolean;
    /** Absent where the computer's agent did not say. */
    readonly state?: { readonly text: string; readonly tone?: `warning` | `danger` } | undefined;
    /** What a short state is short for. */
    readonly hint?: { readonly title: string; readonly note: string } | undefined;
}

const onOff = (on: boolean): string => t(on ? `sandbox.deviceRows.onShort` : `sandbox.deviceRows.offShort`);

// Someone hearing or seeing is said as it is; settings to change are counted, their consequence on the hover. There is
// nothing to switch about its files, so nothing to say beside their name.
const portState = ({ kind, lit, count }: MapPort): MapDoor[`state`] => {
    if (kind === `files`) {
        return undefined;
    }
    if (count === undefined) {
        return { text: onOff(lit) };
    }
    return { text: kind === `remote` ? t(`sandbox.machineMap.toFix`, { count: count.value }, count.value) : count.label, tone: count.tone };
};

const portDoor = (port: MapPort): MapDoor => {
    const { kind, icon, label, lit, count } = port;
    return {
        kind,
        icon,
        label,
        lit: lit || count !== undefined,
        state: portState(port),
        hint: kind === `remote` && count !== undefined ? { title: label, note: count.label } : undefined,
    };
};

// The daily round, or how many of its sandboxes have backups somebody has to look at.
const backupState = (door: BackupDoor, daily: boolean | undefined, now: number): MapDoor[`state`] => {
    const count = backupRows(door, now).filter(({ trouble }) => trouble !== undefined && backupTroubleOwed(trouble)).length;
    if (count > 0) {
        return { text: t(`sandbox.machineMap.toFix`, { count }, count), tone: `warning` };
    }
    return daily === undefined ? undefined : { text: daily ? t(`sandbox.machineMap.daily`) : onOff(false) };
};

/** What the computer has beside its systems and sandboxes, in the picture's order; its backups judged as of `now`. */
export const mapDoors = (ports: readonly MapPort[], backups: BackupDoor | undefined, now: number): MapDoor[] => {
    const lent = ports.map(portDoor);
    if (backups === undefined) {
        return lent;
    }
    const daily = dailyOn(backups);
    return [
        ...lent,
        { kind: `backups`, icon: `history`, label: t(`sandbox.deviceBackups.heading`), lit: daily !== false, state: backupState(backups, daily, now) },
    ];
};
