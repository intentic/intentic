import type { IconName } from "@intentic/ui/icons";
import { t } from "@intentic/ui/i18n";
import { isWslDevice } from "@intentic/sandbox-contract/schemas/devices";
import { computed, type ComputedRef } from "vue";
import { useCapabilities } from "../../../../models/capabilities/useCapabilities";
import type { MachineRow } from "../../../../models/sandbox/devices/deviceRows";
import { cardAllows, type MapPort } from "../map/useMachinePorts";

// WHAT A PHONE OPENS A COMPUTER FOR, one press each: its screen, a terminal on it, its files, what it hears and what it sees. On the
// desktop's picture the first two share one door, Remote access; from the other side of town they are two different
// errands, and two presses each was one too many. Only what can be opened now is drawn: a computer that is away offers
// none, and one whose card forbids it is asked for that under About, where the permission is (AboutComputer.vue).

export interface ComputerDoor {
    readonly kind: `screen` | `terminal` | `files` | `sound` | `camera`;
    readonly icon: IconName;
    readonly label: string;
    /** Somebody hearing or seeing through it this minute. */
    readonly count?: MapPort[`count`];
}

/** The side that owns the computer's screen; a distro has none of its own. */
export const screenSide = (machine: MachineRow): MachineRow[`environments`][number] | undefined =>
    machine.environments.find((side) => side.device.hostId !== undefined && !isWslDevice(side.device));

export const useComputerDoors = (machine: () => MachineRow, ports: () => readonly MapPort[]): ComputedRef<ComputerDoor[]> => {
    const { capabilities } = useCapabilities();
    return computed(() => {
        const now = machine();
        const up = now.environments.filter((side) => side.device.hostId !== undefined && side.device.online === true);
        if (up.length === 0) {
            return [];
        }
        const allows = (key: string): boolean => cardAllows(now, capabilities.value, [key]);
        const lent = ports().flatMap((port): ComputerDoor[] =>
            port.kind === `remote` || (!port.lit && port.count === undefined) ? [] : [{ kind: port.kind, icon: port.icon, label: port.label, count: port.count }],
        );
        return [
            ...(allows(`remoteView`) && screenSide(now)?.device.online === true
                ? [{ kind: `screen`, icon: `screen`, label: t(`sandbox.deviceRemote.screen`) } as const]
                : []),
            ...(allows(`remoteTerminal`) ? [{ kind: `terminal`, icon: `terminal`, label: t(`sandbox.deviceRemote.terminal`) } as const] : []),
            ...lent,
        ];
    });
};
