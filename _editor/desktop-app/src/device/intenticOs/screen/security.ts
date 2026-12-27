import { ref } from "vue";
import { osLockOff, osLockSetPin, osLockSkip, osLockStatus, type OsLockStatus } from "../../../osSettings";
import { readInto } from "../reading";

// THE SCREEN LOCK (src-tauri/src/shell/lock.rs runs `ic os lock`), as System settings' Screen lock section changes it
// (../../../systemSettings/LockPane.vue) and the first person at the screen is asked about it (PinQuestion.vue). A PIN is
// never kept here: it goes to ic on its standard input and out of the page at the press.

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
/** Goes without a PIN, for good. */
export const goWithoutPin = (): Promise<boolean> => change(osLockSkip);

/** What ic takes for a PIN. Pure. */
export const validPin = (pin: string): boolean => /^[0-9]{4,12}$/u.test(pin);
