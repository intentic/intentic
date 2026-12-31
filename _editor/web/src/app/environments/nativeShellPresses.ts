import { ref } from "vue";

// WHAT THE APP'S PRESSES ON ITS OWN FRAME RUN (nativeApp.ts `NativeShell`): the app is told a press by its id, and what it
// does stays here, kept by whoever told it (shell/rail/phone/NativeShellFeed.vue).

let live: ReadonlyMap<string, () => void> = new Map();
export const keepShellPresses = (presses: ReadonlyMap<string, () => void>): void => {
    live = presses;
};

/** False for a press gone since the app drew it: what stands now is on its way there. */
export const nativeShellPressed = (id: string): boolean => {
    const run = live.get(id);
    run?.();
    return run !== undefined;
};

/** When the app's frame last came into sight: what this page asks on a clock stood still until then. */
export const shellAskedAt = ref(0);
export const tellShellAgain = (): void => {
    shellAskedAt.value = Date.now();
};
