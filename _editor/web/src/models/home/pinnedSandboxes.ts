import { definePreference } from "@intentic/ui/preference";

// THE SANDBOXES THIS PERSON PINNED (2026-12-25), the first of them the one they pinned first. Their choice and not a
// computer's, so it follows the account (app/accountPreferenceKeys.ts) and the desktop app has it from there: on Intentic
// OS each leads the strip of every computer they sign in on. Chosen on that strip and on a new tab, by the app
// (desktop-app browser/pinned.rs, which this reads the same words as); read here for what a new tab offers of them.

const NONE = `none`;

export const pinnedSandboxes = definePreference<readonly string[]>({
    key: `ui-pinned-sandboxes`,
    read: (raw) => (raw ?? ``).split(`.`).filter((id) => id !== `` && id !== NONE),
    // None is a choice too: nothing stored is a person who never made one.
    write: (ids) => (ids.length === 0 ? NONE : ids.join(`.`)),
});
