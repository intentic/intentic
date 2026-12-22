import type { PickerOption } from "@intentic/ui";
import { ref } from "vue";
import { osLockIdle, osLockOff, osLockSetPin, osLockStatus, type OsLockStatus } from "../../../osSettings";
import { readInto } from "../reading";

// THE SCREEN LOCK (src-tauri/src/shell/lock.rs runs `ic os lock`), as System settings' Screen lock section changes it
// (../../../systemSettings/LockPane.vue): a PIN, and how long the screen waits with nobody at it. A PIN is never kept here:
// it goes to ic on its standard input and out of the page at the press.

export const lock = ref<OsLockStatus | undefined>(undefined);
export const lockChanging = ref(false);
export const lockError = ref<string | undefined>(undefined);

export const loadLock = async (): Promise<void> => {
    if (!lockChanging.value) {
        await readInto(`screen lock`, osLockStatus, lock, lockError);
    }
};

/** Whether the change was made. */
const change = async (make: () => Promise<OsLockStatus>): Promise<boolean> => {
    if (lockChanging.value) {
        return false;
    }
    lockChanging.value = true;
    lockError.value = undefined;
    try {
        lock.value = await make();
        return true;
    } catch (error) {
        lockError.value = String(error);
        return false;
    } finally {
        lockChanging.value = false;
    }
};

export const setPin = (pin: string): Promise<boolean> => change(() => osLockSetPin(pin));
export const turnLockOff = (): Promise<boolean> => change(osLockOff);
export const setLockIdle = (minutes: number): Promise<boolean> => change(() => osLockIdle(minutes));

/** What ic takes for a PIN. Pure. */
export const validPin = (pin: string): boolean => /^[0-9]{4,12}$/u.test(pin);

/** How long the screen may wait, in minutes, as every desktop offers it. */
const WAITS: readonly number[] = [1, 2, 5, 10, 15, 30, 60];

/** The waits to pick from, and the one set now where it is none of them (ic takes any whole minute to four hours). Pure. */
export const idleOptionsOf = (minutes: number, label: (minutes: number) => string): PickerOption[] =>
    (WAITS.includes(minutes) ? WAITS : [...WAITS, minutes].sort((one, other) => one - other)).map((each) => ({
        value: String(each),
        label: label(each),
    }));
