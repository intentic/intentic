import type { IconName } from "@intentic/ui/icons";
import { t } from "@intentic/ui/i18n";
import { computed, type ComputedRef } from "vue";
import { supportsRoute } from "../../../../client/sandbox/useDaemonRoutes";
import { useTier } from "../../../../client/sandbox/useTier";
import { useCapabilities } from "../../../../models/capabilities/useCapabilities";
import { useFilesOffered } from "../../../../models/computer-files/fileComputers";
import { hearingsOf } from "../../../../models/sandbox/audio/hearing";
import { useListening } from "../../../../models/sandbox/audio/listeningWatch";
import { ownPreviews } from "../../../../models/sandbox/camera/cameraPreview";
import { seeingsOf } from "../../../../models/sandbox/camera/seeing";
import { useWatching } from "../../../../models/sandbox/camera/watchingWatch";
import type { MachineRow } from "../../../../models/sandbox/devices/deviceRows";
import { machineNames } from "../machineEnvironments";
import { reachAttentionRows, reachSide } from "../../../../models/sandbox/devices/hostReach";

// WHAT A COMPUTER LENDS THIS SANDBOX: its screen and terminals, its files, its sound, its cameras. Each is there only where the sandbox
// serves it (the same tests its section makes), lit where the computer's card lets the sandbox use it and dim where every
// switch for it is off, with a count where something is true now: settings that would stop the screen being reached, or
// someone hearing or seeing through it this minute. The glyphs are the computer's switches' own (deviceSwitches.ts), so a
// port reads as the grant it is. The desktop's picture names each beside the computer's backups (mapDoors.ts).

export interface MapPort {
    readonly kind: `remote` | `files` | `sound` | `camera`;
    readonly icon: IconName;
    readonly label: string;
    /** Whether the card lets the sandbox use it at all. */
    readonly lit: boolean;
    readonly count?: { readonly value: number; readonly tone: `warning` | `danger`; readonly label: string } | undefined;
}

/** Whether the computer's card has any of these switches on. */
export const cardAllows = (
    machine: MachineRow,
    capabilities: readonly { readonly id: string; readonly config?: Readonly<Record<string, unknown>> | undefined }[],
    keys: readonly string[],
): boolean => {
    const cards = new Set(machine.environments.flatMap((environment) => (environment.device.card === undefined ? [] : [environment.device.card])));
    return capabilities.some((entry) => cards.has(entry.id) && keys.some((key) => entry.config?.[key] === `on`));
};

export const useMachinePorts = (machine: () => MachineRow): ComputedRef<MapPort[]> => {
    const { isGuest } = useTier();
    const { capabilities } = useCapabilities();
    const filesOffered = useFilesOffered();
    const listening = useListening();
    const watching = useWatching();

    const names = computed(() => machineNames(machine()));
    const switchOn = (keys: readonly string[]): boolean => cardAllows(machine(), capabilities.value, keys);

    // Each port is drawn only where the sandbox serves its half: remote access wherever a side holds a door into it.
    const remotePort = (): MapPort | undefined => {
        if (!machine().environments.some((environment) => environment.device.hostId !== undefined)) {
            return undefined;
        }
        const reach = reachSide(machine().environments);
        const risks = reach === undefined ? 0 : reachAttentionRows(reach.device).length;
        return {
            kind: `remote`,
            icon: `screen`,
            label: t(`sandbox.deviceRemote.title`),
            lit: switchOn([`remoteView`, `remoteControl`, `remoteTerminal`]),
            count: risks === 0 ? undefined : { value: risks, tone: `warning`, label: t(`sandbox.machineMap.risks`, { count: risks }, risks) },
        };
    };
    // Its files for a person with Full access: no switch forbids reading them, only the folders its card names (hosts/files/).
    const filesPort = (): MapPort | undefined =>
        filesOffered.value && machine().environments.some((environment) => environment.device.hostId !== undefined)
            ? { kind: `files`, icon: `folder`, label: t(`sandbox.computerFiles.title`), lit: true }
            : undefined;
    // Sound and cameras for a member of the sandbox, wherever its daemon serves them.
    const served = (route: string): boolean => !isGuest.value && names.value.size > 0 && supportsRoute(route);
    const soundPort = (): MapPort | undefined => {
        if (!served(`audio.sources`)) {
            return undefined;
        }
        const heard = hearingsOf(listening.value).filter((hearing) => names.value.has(hearing.device)).length;
        return {
            kind: `sound`,
            icon: `volume-up`,
            label: t(`sandbox.deviceSound.title`),
            lit: switchOn([`hearOutput`, `hearMic`]),
            count: heard === 0 ? undefined : { value: heard, tone: `danger`, label: t(`sandbox.machineMap.heard`, { count: heard }, heard) },
        };
    };
    const cameraPort = (): MapPort | undefined => {
        if (!served(`camera.cameras`)) {
            return undefined;
        }
        const seen = seeingsOf(watching.value, ownPreviews.value).filter((seeing) => names.value.has(seeing.device)).length;
        return {
            kind: `camera`,
            icon: `camera`,
            label: t(`sandbox.deviceCamera.title`),
            lit: switchOn([`seeCamera`]),
            count: seen === 0 ? undefined : { value: seen, tone: `danger`, label: t(`sandbox.machineMap.seen`, { count: seen }, seen) },
        };
    };

    return computed(() => [remotePort(), filesPort(), soundPort(), cameraPort()].filter((port) => port !== undefined));
};
