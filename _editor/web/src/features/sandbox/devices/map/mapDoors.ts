import type { IconName } from "@intentic/ui/icons";
import { t } from "@intentic/ui/i18n";
import { type BackupDoor, dailyOn } from "../../../../models/sandbox/devices/backups/deviceBackups";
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

// Someone hearing or seeing is said as it is; settings to change are counted, their consequence on the hover.
const portDoor = ({ kind, icon, label, lit, count }: MapPort): MapDoor => ({
    kind,
    icon,
    label,
    lit: lit || count !== undefined,
    state:
        count === undefined
            ? { text: onOff(lit) }
            : { text: kind === `remote` ? t(`sandbox.machineMap.toFix`, { count: count.value }, count.value) : count.label, tone: count.tone },
    hint: kind === `remote` && count !== undefined ? { title: label, note: count.label } : undefined,
});

/** What the computer has beside its systems and sandboxes, in the picture's order. */
export const mapDoors = (ports: readonly MapPort[], backups: BackupDoor | undefined): MapDoor[] => {
    const lent = ports.map(portDoor);
    if (backups === undefined) {
        return lent;
    }
    const daily = dailyOn(backups);
    const word = daily === undefined ? undefined : daily ? t(`sandbox.machineMap.daily`) : onOff(false);
    return [
        ...lent,
        { kind: `backups`, icon: `history`, label: t(`sandbox.deviceBackups.heading`), lit: daily !== false, state: word === undefined ? undefined : { text: word } },
    ];
};
