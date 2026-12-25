import { deviceDistro } from "@intentic/sandbox-contract/schemas/devices";
import { userDistrosOf } from "@intentic/sandbox-contract/schemas/hosts";
import { t } from "@intentic/ui/i18n";
import type { RouteLocationRaw } from "vue-router";
import { deviceDoors, hostEntry, osLabel } from "../../../models/sandbox/devices/deviceFacts";
import { capabilityRoute } from "../../../models/sandbox/devices/deviceLinks";
import type { DeviceRow, MachineRow } from "../../../models/sandbox/devices/deviceRows";

// One environment of a many-sided machine as its row states it: the door its tools are named after, the shell
// behind it, its home, and how this sandbox reaches it. Nothing here is a verdict; those come from deviceRows.

/** The names the sandbox knows a computer by: its connections, and its card. */
export const machineNames = (machine: MachineRow): Set<string> =>
    new Set(machine.environments.flatMap(({ device }) => [device.hostId, device.card].filter((name) => name !== undefined)));

/** The card a computer's permissions live on, by its id; undefined where it has none. */
export const machineCard = (machine: MachineRow): string | undefined =>
    machine.environments.find((environment) => environment.device.card !== undefined)?.device.card;

/** That card's form, where the permissions are switched; undefined where the computer has none. */
export const machineCardForm = (machine: MachineRow): string | undefined => {
    const device = machine.environments.find((environment) => environment.device.card !== undefined)?.device;
    const entry = hostEntry(device?.platform);
    return device?.card === undefined || entry === undefined ? undefined : capabilityRoute(entry, { edit: device.card });
};

export const environmentTitle = (row: DeviceRow): string => osLabel(row.device) ?? row.device.label;

// The ONE fact under the name: the door id, which is the string every tool and skill is named after and the one
// thing two environments of a machine never share. A row with no command door says so instead — an absent door
// is worth a word, a present one is the normal case and was four rows of "commands" saying nothing.
export const environmentIdentity = (row: DeviceRow): string | undefined =>
    row.device.hostId ?? (deviceDoors(row.device).length === 0 ? undefined : t(`sandbox.machineEnvironments.desktopSyncOnly`));

/** Whether that identity is a door id, which is set in mono; the fallback clause is prose. */
export const environmentAddressed = (row: DeviceRow): boolean => row.device.hostId !== undefined;

// A distro the Windows side lists that this sandbox holds NO door into: the ones it does hold are the rows above,
// and naming them twice is what made this block read as a second environment list. `connect` is the Linux card's
// add form, opened with the name that makes the two ids read as one PC on every screen.
export interface WslDistroRow {
    readonly name: string;
    readonly connect: RouteLocationRaw;
}

// Read through the door id as well as the facts: a sleeping distro describes itself with nothing else, and listing it
// as one this sandbox has no door into is offering to connect what is already connected.
const distroOf = (row: DeviceRow): string | undefined => deviceDistro(row.device);

// The Windows environment's distros, from its own listing, minus every one already standing as a row of its own.
// Empty on a machine with no Windows side, one whose agent is too old to list them, and one where every distro is
// already connected — which is the common case and now costs the page nothing.
export const wslDistroRows = (machine: MachineRow): WslDistroRow[] => {
    const windows = machine.environments.find((environment) => environment.device.facts?.wslDistros !== undefined);
    if (windows === undefined) {
        return [];
    }
    const stem = windows.device.hostId ?? machine.label;
    return userDistrosOf(windows.device.facts)
        .filter((name) => !machine.environments.some((environment) => distroOf(environment) === name))
        .map((name) => ({
            name,
            connect: capabilityRoute(`linux`, { device: `${stem}-wsl-${name.toLowerCase()}` }),
        }));
};
