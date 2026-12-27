import type { SandboxSummary } from "@intentic/api-contract";
import { definePreference } from "@intentic/ui/preference";
import { type Ref, watch } from "vue";
import { isLocalFolderRow, localFace } from "../../app/environments/local";
import { activeSandboxId } from "../../app/storage/activeSandbox";

// WHICH SANDBOX OPENS WHEN NOTHING NAMES ONE (2026-12-27): a browser or a computer the person signs in on for the first
// time or again (a sign-out forgets the one that was open, app/storage/browserStorage.ts), or one whose sandbox was
// removed. Until then it was the first row of the account's list that had ever checked in, and the platform lists by age:
// every sign-in opened the person's oldest sandbox, whatever they worked in. A guess has to be the person's own doing or
// it is not made: the one they used last on any computer, else the only one there is, else Home asks
// (features/home/HomePick.vue).

// The ids last used, the latest first. The account's (app/accountPreferenceKeys.ts), as what a person worked in is no
// fact about one browser. A few and not one, since the latest may have been removed, or be gone from the list, since.
const KEPT = 6;

// An id as the platform makes them, which is what the preference's dots stand between. A sandbox opened by its address
// alone while the platform is down (recovery/directMode.ts) has none another computer could look up.
const isRowId = (id: string): boolean => /^[\w-]+$/u.test(id);

export const recentSandboxes = definePreference<readonly string[]>({
    key: `ui-recent-sandboxes`,
    read: (raw) => (raw ?? ``).split(`.`).filter(isRowId),
    write: (ids) => (ids.length === 0 ? null : ids.join(`.`)),
});

// Whether this page is looked at, as the workbench says it (workbench/window/onScreen.ts, which this layer may not
// import): one behind another tab, or that the app keeps loaded in the tray, is not the person using its sandbox.
let looked: Readonly<Ref<boolean>> | undefined;

/** The person is in sandbox `id` now. Said again for the same one, it writes nothing. */
export const noteUsed = (id: string): void => {
    if (recentSandboxes.value[0] === id || !isRowId(id) || localFace() !== undefined || looked?.value === false) {
        return;
    }
    recentSandboxes.value = [id, ...recentSandboxes.value.filter((other) => other !== id)].slice(0, KEPT);
};

/** Hears whether this page is looked at; come back to, it is its sandbox the person is in again. */
export const followUseVisibility = (onScreen: Readonly<Ref<boolean>>): void => {
    looked = onScreen;
    watch(onScreen, (seen) => {
        if (seen && activeSandboxId.value !== undefined) {
            noteUsed(activeSandboxId.value);
        }
    });
};

/**
 * The sandbox of `rows` to open when nothing names one, or undefined where only the person can say. A desktop window on a
 * folder stands on that folder's own row. An account whose sandboxes never checked in has a setup to finish and nothing
 * to choose from, so the first row stands for it, as Home's first run reads it (router/setupGate.ts).
 */
export const sandboxToOpen = (rows: readonly SandboxSummary[], recent: readonly string[] = recentSandboxes.value): string | undefined => {
    const folder = rows.find((row) => isLocalFolderRow(row.id));
    if (folder !== undefined) {
        return folder.id;
    }
    const ready = rows.filter((row) => row.lastSeenAt !== null);
    if (ready.length <= 1) {
        return (ready[0] ?? rows[0])?.id;
    }
    return recent.find((id) => ready.some((row) => row.id === id));
};
