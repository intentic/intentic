import type {
    IntenticOsPointerChange,
    IntenticOsPointerDevice,
    IntenticOsPointerStatus,
} from "@intentic/sandbox-contract/schemas/intentic-os-pointer";
import { ref } from "vue";
import { osPointerSet, osPointerStatus, osPointerVisibility } from "../../osSettings";
import { readInto } from "./reading";

// THE TOUCHPAD AND THE MOUSE (src-tauri/src/os_settings.rs runs `ic os pointer`), as System settings' Keyboard and pointer
// section changes them (../../systemSettings/InputPane.vue): a change shows at once and is sent at once but for a speed,
// which waits for its slider to rest.

export const pointer = ref<IntenticOsPointerStatus | undefined>(undefined);
export const pointerError = ref<string | undefined>(undefined);

/** How long a speed's slider rests before it is sent. */
export const POINTER_SETTLE_MS = 250;

/** The status once a change lands, drawn at once. Nothing changes on a device that is not there. Pure. */
const pointerAfter = (
    status: IntenticOsPointerStatus,
    device: IntenticOsPointerDevice,
    change: IntenticOsPointerChange,
): IntenticOsPointerStatus => {
    const before = status[device];
    return before === null ? status : { ...status, [device]: { ...before, ...change } };
};

const read = (): Promise<void> => readInto(`pointer`, osPointerStatus, pointer, pointerError);

let sending = 0;
/** A speed waiting for its slider to rest, by its device. */
const resting = new Map<IntenticOsPointerDevice, ReturnType<typeof setTimeout>>();
const pending = (): boolean => sending > 0 || resting.size > 0;

const send = async (apply: () => Promise<IntenticOsPointerStatus | null>): Promise<void> => {
    sending += 1;
    pointerError.value = undefined;
    let after: IntenticOsPointerStatus | null = null;
    try {
        after = await apply();
    } catch (error) {
        pointerError.value = String(error);
    } finally {
        sending -= 1;
    }
    // A later change is on its way: its own answer says what is true.
    if (pending()) {
        return;
    }
    if (after === null) {
        await read();
    } else {
        pointer.value = after;
    }
};

/** The touchpad and the mouse; not while a change is on its way, which the read would undo on screen. */
export const loadPointer = async (): Promise<void> => {
    if (!pending()) {
        await read();
    }
};

const show = (device: IntenticOsPointerDevice, change: IntenticOsPointerChange): void => {
    if (pointer.value !== undefined) {
        pointer.value = pointerAfter(pointer.value, device, change);
    }
};

export const setHighVisibility = (on: boolean): void => {
    if (pointer.value?.highVisibility === undefined) {
        return;
    }
    pointer.value = { ...pointer.value, highVisibility: on };
    void send(() => osPointerVisibility(on));
};

export const setTapToClick = (tap: boolean): void => {
    show(`touchpad`, { tap });
    void send(() => osPointerSet(`touchpad`, { tap }));
};

export const setNaturalScroll = (device: IntenticOsPointerDevice, naturalScroll: boolean): void => {
    show(device, { naturalScroll });
    void send(() => osPointerSet(device, { naturalScroll }));
};

export const setAcceleration = (acceleration: boolean): void => {
    show(`mouse`, { acceleration });
    void send(() => osPointerSet(`mouse`, { acceleration }));
};

/** The slider moved: sent once it rests. */
export const setPointerSpeed = (device: IntenticOsPointerDevice, speed: number): void => {
    show(device, { speed });
    clearTimeout(resting.get(device));
    const timer = setTimeout(() => {
        resting.delete(device);
        void send(() => osPointerSet(device, { speed }));
    }, POINTER_SETTLE_MS);
    resting.set(device, timer);
};
