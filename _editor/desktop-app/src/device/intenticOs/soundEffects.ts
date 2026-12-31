import type { IntenticOsSoundEffects, IntenticOsSoundEffectsChange } from "@intentic/sandbox-contract/schemas/intentic-os";
import { ref } from "vue";
import { osSoundEffects, osSoundSetEffects } from "../../osSettings";
import { readInto } from "./reading";

// WHAT IS DONE TO THE SOUND BEFORE IT PLAYS (src-tauri/src/os_settings.rs runs `ic os sound effects`), in System settings
// (../../systemSettings/SoundPane.vue). A change shows, and is heard, at once. Undefined, and so not on the page, where ic
// knows none of them.

export const soundEffects = ref<IntenticOsSoundEffects | undefined>(undefined);
export const soundEffectsError = ref<string | undefined>(undefined);

let sending = 0;

const read = (): Promise<void> => readInto(`sound effects`, osSoundEffects, soundEffects);

/** Not while a change is on its way, which the read would undo on screen. */
export const loadSoundEffects = async (): Promise<void> => {
    if (sending === 0) {
        await read();
    }
};

export const setSoundEffects = async (change: IntenticOsSoundEffectsChange): Promise<void> => {
    if (soundEffects.value === undefined) {
        return;
    }
    const now = soundEffects.value;
    soundEffects.value = { fuller: change.fuller ?? now.fuller, even: change.even ?? now.even, surround: change.surround ?? now.surround };
    sending += 1;
    soundEffectsError.value = undefined;
    let after: IntenticOsSoundEffects | null = null;
    try {
        after = await osSoundSetEffects(change);
    } catch (error) {
        soundEffectsError.value = String(error);
    } finally {
        sending -= 1;
    }
    // A later change is on its way: its own answer says what is true.
    if (sending > 0) {
        return;
    }
    if (after === null) {
        await read();
    } else {
        soundEffects.value = after;
    }
};
