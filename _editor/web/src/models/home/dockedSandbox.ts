import { ref } from "vue";
import { OS_DOCKED_KEY, onAccountCleared, removeStoredValue, storedValue, storeValue } from "../../app/storage/browserStorage";

// THE SANDBOX INTENTIC OS'S DOCK HOLDS ON THIS SCREEN (shell/os/osDock.ts, OsDock.vue): kept in this browser for the
// account, since a sandbox kept at hand on one machine's screen may run on another's, and gone with the account at a
// sign-out. Here, below the features, because the switcher's duties tell it to the app with the roster
// (features/sandbox/gates/switching/switcherDuties.ts), and the shell draws it.

// allow(module-state): the one sandbox this screen's dock holds, read by the dock, the bar, the shell's frame and the roster
export const dockedSandbox = ref<string | undefined>(storedValue(OS_DOCKED_KEY) || undefined);
// allow(module-state): the sandbox just dropped on the dock, until the dock knows where it runs and has offered its setup
export const justDocked = ref<string | undefined>(undefined);

onAccountCleared(() => {
    dockedSandbox.value = undefined;
    justDocked.value = undefined;
});

/** Puts `id` in the dock, in place of the one there. */
export const dockSandbox = (id: string): void => {
    dockedSandbox.value = id;
    justDocked.value = id;
    storeValue(OS_DOCKED_KEY, id);
};

/** Takes the sandbox off the dock: the dock is empty again. */
export const undockSandbox = (): void => {
    dockedSandbox.value = undefined;
    justDocked.value = undefined;
    removeStoredValue(OS_DOCKED_KEY);
};
