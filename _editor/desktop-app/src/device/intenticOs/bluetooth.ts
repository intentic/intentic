import type {
    IntenticOsBarBluetooth,
    IntenticOsBluetooth,
    IntenticOsBluetoothDevice,
    IntenticOsBluetoothKind,
} from "@intentic/sandbox-contract/schemas/intentic-os-bluetooth";
import type { IconName } from "@intentic/ui";
import { ref } from "vue";
import {
    osBluetoothConnect,
    osBluetoothDisconnect,
    osBluetoothForget,
    osBluetoothLook,
    osBluetoothLookEnd,
    osBluetoothPair,
    osBluetoothPairNext,
    osBluetoothPairStop,
    osBluetoothStatus,
    osBluetoothSwitch,
} from "../../osSettings";
import { readInto } from "./reading";

// BLUETOOTH (src-tauri/src/os_settings/bluetooth.rs runs `ic os bluetooth`), drawn by BluetoothDevices.vue under the bar's
// sign and in System settings: what this computer is paired with, and what is near while the reader looks and only then.

export const bluetooth = ref<IntenticOsBluetooth | undefined>(undefined);
export const bluetoothSwitching = ref(false);
/** The device a change of is under way, and which. */
export const bluetoothBusy = ref<{ readonly address: string; readonly verb: `connect` | `disconnect` | `forget` } | undefined>(undefined);
/** What did not work, in ic's words, and with which device. */
export const bluetoothError = ref<
    { readonly what: `pair` | `connect` | `look` | `change`; readonly name: string; readonly reason: string } | undefined
>(undefined);
/** The reader is adding a device: what is near is shown. */
export const adding = ref(false);
/** Devices are looked for right now; it ends by itself after some minutes. */
export const looking = ref(false);

/** The pairing under way: `ask` is what the reader has to do, once the device has said. */
export interface Pairing {
    readonly address: string;
    readonly name: string;
    readonly ask?: { readonly kind: `type` | `compare`; readonly code: string };
}
export const pairing = ref<Pairing | undefined>(undefined);

const ICONS: Readonly<Record<IntenticOsBluetoothKind, IconName>> = {
    keyboard: `keyboard`,
    mouse: `mouse`,
    tablet: `pencil`,
    controller: `gamepad`,
    headphones: `headphones`,
    speaker: `volume-up`,
    phone: `mobile`,
    computer: `desktop`,
    screen: `screen`,
    other: `bluetooth`,
};
export const deviceIconOf = (kind: IntenticOsBluetoothKind): IconName => ICONS[kind];

/** Not while the looking tells it anyway. */
export const loadBluetooth = async (): Promise<void> => {
    if (!looking.value) {
        await readInto(`bluetooth`, osBluetoothStatus, bluetooth);
    }
};

let heard: string | undefined;
/** The bar heard something connect or go, or the switch: read again where the list is held. */
export const hearBluetooth = (reading: IntenticOsBarBluetooth | null | undefined): void => {
    const said = JSON.stringify(reading ?? null);
    const news = heard !== undefined && heard !== said;
    heard = said;
    if (news && bluetooth.value !== undefined) {
        void loadBluetooth();
    }
};

export const switchBluetooth = async (on: boolean): Promise<void> => {
    if (bluetoothSwitching.value) {
        return;
    }
    bluetoothSwitching.value = true;
    bluetoothError.value = undefined;
    if (!on) {
        await stopAdding();
    }
    try {
        await osBluetoothSwitch(on);
    } catch (error) {
        bluetoothError.value = { what: `change`, name: ``, reason: String(error) };
    } finally {
        bluetoothSwitching.value = false;
    }
    await loadBluetooth();
};

const CHANGES = { connect: osBluetoothConnect, disconnect: osBluetoothDisconnect, forget: osBluetoothForget } as const;

export const changeDevice = async (device: IntenticOsBluetoothDevice, verb: keyof typeof CHANGES): Promise<void> => {
    if (bluetoothBusy.value !== undefined) {
        return;
    }
    bluetoothBusy.value = { address: device.address, verb };
    bluetoothError.value = undefined;
    try {
        await CHANGES[verb](device.address);
    } catch (error) {
        bluetoothError.value = { what: verb === `connect` ? `connect` : `change`, name: device.name, reason: String(error) };
    } finally {
        bluetoothBusy.value = undefined;
    }
    await loadBluetooth();
};

/* LOOKING. */

let lookedFor = 0;

/** Show what is near from now on, until the reader is done or some minutes are over. */
export const lookForDevices = async (): Promise<void> => {
    lookedFor += 1;
    const mine = lookedFor;
    const isMine = (): boolean => mine === lookedFor;
    adding.value = true;
    looking.value = true;
    bluetoothError.value = undefined;
    let seen: number | null = null;
    try {
        while (isMine()) {
            // Answered when the list is another than the one seen.
            const near = await osBluetoothLook(seen);
            if (!isMine()) {
                return;
            }
            bluetooth.value = near.bluetooth ?? bluetooth.value;
            seen = near.turn;
            if (!near.looking) {
                break;
            }
        }
    } catch (error) {
        if (isMine()) {
            bluetoothError.value = { what: `look`, name: ``, reason: String(error) };
        }
    }
    if (isMine()) {
        looking.value = false;
    }
};

/** Enough looked: nothing is looked for or paired any more. */
export const stopAdding = async (): Promise<void> => {
    if (!adding.value && pairing.value === undefined) {
        return;
    }
    lookedFor += 1;
    adding.value = false;
    looking.value = false;
    if (pairing.value !== undefined) {
        await stopPairing();
    }
    await osBluetoothLookEnd();
    await loadBluetooth();
};

/* PAIRING. */

let answered: ((same: boolean) => void) | undefined;

/** The reader's answer to a comparison. */
export const answerPairing = (same: boolean): void => answered?.(same);

export const stopPairing = async (): Promise<void> => {
    pairing.value = undefined;
    answered?.(false);
    await osBluetoothPairStop();
};

export const pairDevice = async (device: IntenticOsBluetoothDevice): Promise<void> => {
    if (pairing.value !== undefined) {
        return;
    }
    const { address, name } = device;
    const underWay: Pairing = { address, name };
    pairing.value = underWay;
    const stopped = (): boolean => pairing.value?.address !== address;
    bluetoothError.value = undefined;
    try {
        let said = await osBluetoothPair(address);
        while (`ask` in said && !stopped()) {
            pairing.value = { ...underWay, ask: { kind: said.ask, code: said.code } };
            const same = said.ask === `compare` ? await new Promise<boolean>((resolve) => (answered = resolve)) : null;
            answered = undefined;
            if (same === false) {
                if (!stopped()) {
                    await stopPairing();
                }
                return;
            }
            pairing.value = same === null ? pairing.value : underWay;
            said = await osBluetoothPairNext(address, same);
        }
        if (!stopped()) {
            pairing.value = undefined;
            await stopAdding();
        }
    } catch (error) {
        if (!stopped()) {
            pairing.value = undefined;
            bluetoothError.value = { what: `pair`, name, reason: String(error) };
        }
    }
};
