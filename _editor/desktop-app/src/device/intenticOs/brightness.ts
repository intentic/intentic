import type { IntenticOsBrightness } from "@intentic/sandbox-contract/schemas/intentic-os-brightness";
import { ref } from "vue";
import { osBrightnessSet, osBrightnessStatus } from "../../osSettings";
import { readInto } from "./reading";

// HOW BRIGHT A LAPTOP'S OWN SCREEN IS (src-tauri/src/os_settings/brightness.rs runs `ic os display brightness`), under the
// bar's sign (../../systemPanel/BrightnessPanel.vue) and among the screens in System settings. The screen follows the slider
// while it moves: one change at a time, then the last one wanted.

export const brightness = ref<IntenticOsBrightness | undefined>(undefined);
export const brightnessError = ref<string | undefined>(undefined);

/** The level a turn of the wheel or a slider leaves: whole, and never dark. */
export const levelOf = (value: number): number => (Number.isFinite(value) ? Math.min(100, Math.max(1, Math.round(value))) : 1);

let wanted: number | undefined;
let sending = false;

/** Not while a change is on its way, which the read would undo on screen. */
export const loadBrightness = async (): Promise<void> => {
    if (!sending) {
        await readInto(`brightness`, osBrightnessStatus, brightness, brightnessError);
    }
};

/** The bar heard it change: by the keyboard's keys, or an agent. */
export const hearBrightness = (percent: number | null | undefined): void => {
    if (percent !== null && percent !== undefined && !sending) {
        brightness.value = { panel: brightness.value?.panel ?? null, percent };
    }
};

const send = async (): Promise<void> => {
    sending = true;
    brightnessError.value = undefined;
    try {
        while (wanted !== undefined) {
            const percent = wanted;
            wanted = undefined;
            // One after the other: the screen shows each before the next.
            await osBrightnessSet(percent);
        }
    } catch (error) {
        wanted = undefined;
        brightnessError.value = String(error);
    } finally {
        sending = false;
    }
    if (brightnessError.value !== undefined) {
        await readInto(`brightness`, osBrightnessStatus, brightness);
    }
};

export const setBrightness = (value: number): void => {
    const percent = levelOf(value);
    brightness.value = { panel: brightness.value?.panel ?? null, percent };
    wanted = percent;
    if (!sending) {
        void send();
    }
};
