import { ref } from "vue";
import { osReboot, osUpdate, type OsRunEnd } from "../desktopOs";

// THE RESTART A PRESS IN THE UPDATE'S PANEL BEGAN, kept past the panel: put away and opened again, it says what it said.

export const restarting = ref(false);
export const restartEnd = ref<OsRunEnd | undefined>(undefined);
/** Why it never ran. */
export const restartFailure = ref<string | undefined>(undefined);

/** Restarts this computer into the update staged there, or, where that is what waits, into the version before. */
export const restartInto = async (rollback: boolean): Promise<void> => {
    if (restarting.value) {
        return;
    }
    restarting.value = true;
    forgetRestart();
    try {
        restartEnd.value = rollback ? await osReboot() : await osUpdate(true);
    } catch (error) {
        restartFailure.value = String(error);
    } finally {
        restarting.value = false;
    }
};

export const forgetRestart = (): void => {
    restartEnd.value = undefined;
    restartFailure.value = undefined;
};
