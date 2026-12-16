import type { SandboxSummary } from "@intentic/api-contract";
import { computed, readonly, ref, shallowRef } from "vue";

// ONE "REMOVE SANDBOX" QUESTION FOR THE WINDOW, asked from wherever its press is: the sandbox's own settings (its
// Overview) and the gate screens that stand in for a sandbox whose settings cannot open. The dialog that answers it is
// mounted once by the shell (features/sandbox/gates/removal/RemoveSandboxHost.vue), above every page, so removing the
// sandbox on screen, which switches to another and takes the page that asked with it, never takes the dialog too.
//
// The ask lives here, below the features, for the same reason as addSandbox.ts: the overview, the gates and the
// Getting-started ring raise a dialog without importing its host.

// allow(module-state): one Remove sandbox dialog for the window, asked for from wherever its press is
const asked = shallowRef<SandboxSummary | undefined>(undefined);
// allow(module-state): whether the host has been needed yet, so its chunk is fetched on the first ask and kept after
const needed = ref(false);

/** The sandbox the dialog is about; undefined while it is shut. */
export const removeSandboxAsked = computed(() => asked.value);

/** Whether the dialog's host has been asked for at least once in this window, and so stays mounted. */
export const removeSandboxNeeded = readonly(needed);

// THE GRACE: the few seconds between the press and the removal, in which Undo takes the press back. Its deadline and its
// timer are the window's, not the dialog's: the dialog showing the countdown can go (a layout crossing the phone's
// breakpoint, the shell itself) and come back, and the removal still starts when the countdown ends, or not at all when
// Undo was pressed. One at a time: the dialog asks about one sandbox.
// allow(module-state): the one removal counting down in this window, outliving the dialog that shows it
const grace = shallowRef<{ readonly id: string; readonly endsAt: number } | undefined>(undefined);
let graceTimer: ReturnType<typeof setTimeout> | undefined;

/** The removal counting down, by the sandbox it removes, and when its countdown ends; undefined when none is. */
export const removalGrace = computed(() => grace.value);

/** Takes back the press counting down, if any: nothing has happened yet, so nothing more is said. */
export const stopRemovalGrace = (): void => {
    clearTimeout(graceTimer);
    graceTimer = undefined;
    grace.value = undefined;
};

/** Counts `ms` down for sandbox `id`, then runs `then` (the removal itself), whatever became of the dialog meanwhile. */
export const startRemovalGrace = (id: string, ms: number, then: () => void): void => {
    stopRemovalGrace();
    grace.value = { id, endsAt: Date.now() + ms };
    graceTimer = setTimeout(() => {
        graceTimer = undefined;
        grace.value = undefined;
        then();
    }, ms);
};

/** Opens the dialog on this sandbox: removing it for its owner, leaving it for anyone else. */
export const askRemoveSandbox = (row: SandboxSummary): void => {
    // A fresh question on another sandbox: no countdown carries over to it.
    if (grace.value !== undefined && grace.value.id !== row.id) {
        stopRemovalGrace();
    }
    needed.value = true;
    asked.value = row;
};

/** Shuts it; a removal it started, or a countdown to one, carries on (features/sandbox/gates/removal/removalRun.ts). */
export const closeRemoveSandbox = (): void => {
    asked.value = undefined;
};
