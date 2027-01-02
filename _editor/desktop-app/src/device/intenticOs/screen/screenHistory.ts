import { ref } from "vue";
import { osScreenHistory, osScreenHistorySet } from "../../../osSettings";
import { readInto } from "../reading";

// THE LAST FIVE MINUTES OF THE SCREEN (src-tauri/src/os_settings/past.rs runs `ic os past`), kept in this computer's memory for
// agents that may see the screen, once the person turns it on. None of it ever comes here.

export const screenHistory = ref<boolean | undefined>(undefined);
export const screenHistoryError = ref<string | undefined>(undefined);
let changing = false;

export const loadScreenHistory = async (): Promise<void> => {
    if (!changing) {
        await readInto(`screen history`, osScreenHistory, screenHistory);
    }
};

/** The switch goes where it is put at once, and back where the system did not take it. */
export const keepScreenHistory = async (on: boolean): Promise<void> => {
    if (changing) {
        return;
    }
    changing = true;
    const before = screenHistory.value;
    screenHistory.value = on;
    screenHistoryError.value = undefined;
    try {
        await osScreenHistorySet(on);
    } catch (error) {
        screenHistory.value = before;
        screenHistoryError.value = String(error);
    } finally {
        changing = false;
    }
};
