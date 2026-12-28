import { type Device, machinesOf } from "@intentic/sandbox-contract/schemas/devices";
import { DEVICE_FEATURE_FILE_BROWSE, deviceSupports } from "@intentic/sandbox-contract/schemas/hosts";
import { computed, type ComputedRef, type MaybeRefOrGetter, toValue } from "vue";
import { supportsRoute } from "../../client/sandbox/useDaemonRoutes";
import { useTier } from "../../client/sandbox/useTier";
import { osLabel } from "../sandbox/devices/deviceFacts";
import { useDevices } from "../sandbox/devices/useDevices";

// THE COMPUTERS WHOSE FILES A PERSON CAN LOOK THROUGH (contracts/computer-files.contract.ts). A computer is asked through
// one of its connections, and a Windows PC with distros on it has several, each with folders of its own, so every
// question names the connection and a computer lists the ones it has.

/** One side of a computer, with files of its own. */
export interface FileSide {
    /** Its own part of the computer's page. */
    readonly key: string;
    /** What the sandbox is asked with. */
    readonly connection: string;
    /** Which side it is, where the computer has several: "Windows 11", "Arch Linux (WSL)". */
    readonly title: string;
    /** `away` is not connected now, `old` runs an agent from before its files could be listed. */
    readonly state: `ready` | `away` | `old`;
}

export interface FileComputer {
    /** The computer as its own page is addressed. */
    readonly key: string;
    readonly label: string;
    readonly sides: readonly FileSide[];
}

const stateOf = (device: Device): FileSide[`state`] => {
    if (device.online !== true) {
        return `away`;
    }
    // Connected a moment ago and not described yet: asked, since the sandbox says it better if it cannot.
    return device.facts === undefined || deviceSupports(device.facts, DEVICE_FEATURE_FILE_BROWSE) ? `ready` : `old`;
};

export const fileSidesOf = (devices: readonly Device[]): FileSide[] =>
    devices.flatMap((device) =>
        device.hostId === undefined
            ? []
            : [{ key: device.key, connection: device.hostId, title: osLabel(device) ?? device.label, state: stateOf(device) }],
    );

/** Every computer the sandbox has a connection to, those that can answer now first. */
export const fileComputersOf = (devices: readonly Device[]): FileComputer[] =>
    machinesOf(devices)
        .flatMap(({ key, label, environments }): FileComputer[] => {
            const sides = fileSidesOf(environments);
            return sides.length === 0 ? [] : [{ key, label, sides }];
        })
        .toSorted((left, right) => Number(answers(right)) - Number(answers(left)) || left.label.localeCompare(right.label));

export const answers = (computer: FileComputer): boolean => computer.sides.some((side) => side.state === `ready`);

/** The side a computer opens on: the one asked for, else the first that can answer, else its first. */
export const openSide = (sides: readonly FileSide[], asked?: string): FileSide | undefined =>
    sides.find((side) => side.connection === asked) ?? sides.find((side) => side.state === `ready`) ?? sides[0];

/** Whether this person may look through a computer's files here at all: Full access, on a sandbox that serves it. */
export const useFilesOffered = () => {
    const { canShip } = useTier();
    return computed(() => canShip.value && supportsRoute(`computerFiles.list`));
};

/** Those computers, read while `wanted`. */
export const useFileComputers = (wanted: MaybeRefOrGetter<boolean> = true): ComputedRef<FileComputer[]> => {
    const offered = useFilesOffered();
    const { devices } = useDevices({ poll: false, wanted: () => offered.value && toValue(wanted) });
    return computed(() => (offered.value ? fileComputersOf(devices.value) : []));
};
