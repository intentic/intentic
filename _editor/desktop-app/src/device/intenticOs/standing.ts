import type { IntenticOsNetworkStatus } from "@intentic/sandbox-contract/schemas/intentic-os";
import type { IconName, RowTone } from "@intentic/ui";
import { t } from "@intentic/ui/i18n";
import { onlineOf } from "./networkCard";

// HOW A SETTING STANDS NOW, in a word or a name, on the way to where it is changed: beside its name in System settings'
// sections (../../systemSettings/SettingsIndex.vue) and on the system's panel under the bar (../../systemPanel/SystemHome.vue).

export interface Standing {
    readonly icon: IconName;
    /** How it stands now, once ic has said. */
    readonly now?: string | undefined;
    readonly tone?: RowTone;
}

export const networkStandingOf = (status: IntenticOsNetworkStatus | undefined): Standing => {
    if (status === undefined) {
        return { icon: `wifi` };
    }
    const online = onlineOf(status);
    switch (online.kind) {
        case `wired`:
            return { icon: `plug`, now: t(`desktop.os.settings.now.cable`) };
        case `offline`:
            return { icon: `wifi`, now: t(`desktop.os.settings.now.offline`), tone: `warning` };
        default:
            return { icon: `wifi`, now: online.name };
    }
};

/** Bluetooth on a computer that has it: what is connected by its name, or how many are, else whether it is on. */
export const bluetoothStandingOf = (enabled: boolean, connected: readonly { readonly name: string }[]): Standing => {
    const [first] = connected;
    if (first !== undefined) {
        return {
            icon: `bluetooth`,
            now: connected.length === 1 ? first.name : t(`desktop.os.settings.now.connected`, { count: connected.length }, connected.length),
        };
    }
    return { icon: `bluetooth`, now: enabled ? t(`desktop.os.settings.now.bluetoothOn`) : t(`desktop.os.settings.now.bluetoothOff`) };
};
