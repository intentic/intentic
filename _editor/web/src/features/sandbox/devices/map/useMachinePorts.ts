import type { IconName } from "@intentic/ui/icons";
import { t } from "@intentic/ui/i18n";
import { computed, type ComputedRef } from "vue";
import { useSandboxScope } from "../../../../client/sandbox/scope/useSandboxScope";
import { useTier } from "../../../../client/sandbox/useTier";
import { useCapabilities } from "../../../../models/capabilities/useCapabilities";
import { hearingsOf } from "../../../../models/sandbox/audio/hearing";
import { useListening } from "../../../../models/sandbox/audio/listeningWatch";
import { ownPreviews } from "../../../../models/sandbox/camera/cameraPreview";
import { seeingsOf } from "../../../../models/sandbox/camera/seeing";
import { useWatching } from "../../../../models/sandbox/camera/watchingWatch";
import type { MachineRow } from "../../../../models/sandbox/devices/deviceRows";
import { reachAttentionRows, reachSide } from "../../../../models/sandbox/devices/hostReach";

// WHAT A COMPUTER LENDS THIS SANDBOX, AS THE PORTS ON ITS EDGE: its screen and terminals, its sound, its cameras. Each is
// drawn only where the sandbox serves it (the same tests its section makes), lit where the computer's card lets the
// sandbox use it and dim where every switch for it is off, with a count where something is true now: settings that
// would stop the screen being reached, or someone hearing or seeing through it this minute. The glyphs are the
// computer's switches' own (deviceSwitches.ts), so a port reads as the grant it is.

export interface MapPort {
    readonly kind: `remote` | `sound` | `camera`;
    readonly icon: IconName;
    readonly label: string;
    /** Whether the card lets the sandbox use it at all. */
    readonly lit: boolean;
    readonly count?: { readonly value: number; readonly tone: `warning` | `danger`; readonly label: string } | undefined;
}

export const useMachinePorts = (machine: () => MachineRow): ComputedRef<MapPort[]> => {
    const scope = useSandboxScope();
    const { isGuest } = useTier();
    const { capabilities } = useCapabilities();
    const listening = useListening();
    const watching = useWatching();

    // The names the sandbox knows this computer by: its connections, and its card.
    const names = computed(
        () =>
            new Set(
                machine().environments.flatMap((environment) => [environment.device.hostId, environment.device.card].filter((name) => name !== undefined)),
            ),
    );
    const switchOn = (keys: readonly string[]): boolean => {
        const cards = new Set(machine().environments.flatMap((environment) => (environment.device.card === undefined ? [] : [environment.device.card])));
        return capabilities.value.some((entry) => cards.has(entry.id) && keys.some((key) => entry.config?.[key] === `on`));
    };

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
    // Sound and cameras for a member of the sandbox, wherever its daemon serves them.
    const served = (route: string): boolean => !isGuest.value && names.value.size > 0 && scope.supportsRoute(route);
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

    return computed(() => [remotePort(), soundPort(), cameraPort()].filter((port) => port !== undefined));
};
