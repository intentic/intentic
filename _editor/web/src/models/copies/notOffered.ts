import { definePreference } from "@intentic/ui/preference";

// THE NEW SANDBOXES THIS PERSON WANTS AS THEY ARE: no longer offered to be made like another of theirs
// (parts/copies/CopyOffer.vue). Theirs and not a computer's, so it follows the account (app/accountPreferenceKeys.ts).

// A sandbox is offered only while it is empty, so the last few are all that can still matter.
const KEPT = 20;

const notOffered = definePreference<readonly string[]>({
    key: `ui-copy-not-offered`,
    read: (raw) => (raw ?? ``).split(`.`).filter((id) => id !== ``),
    write: (ids) => (ids.length === 0 ? null : ids.join(`.`)),
});

export const isNotOffered = (sandbox: string): boolean => notOffered.value.includes(sandbox);

export const stopOffering = (sandbox: string): void => {
    notOffered.value = [...notOffered.value.filter((id) => id !== sandbox), sandbox].slice(-KEPT);
};
