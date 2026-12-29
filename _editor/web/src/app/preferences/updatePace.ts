import type { Ref } from "vue";
import { definePreference, enumPreference } from "@intentic/ui/preference";

/* WHEN A NEW INTENTIC IS TAKEN (2026-12-29). Fifty-seven releases in December, each asking everybody for a reload and a
   restart: welcome to whoever follows the releases, and an interruption to everybody else. So it is theirs to choose, once
   for the web pages and the desktop app, and it follows the account onto every device (app/accountPreferenceKeys.ts) and
   into the app (app/preferences/desktopPreferences.ts, read there by update.rs).

   `away` (the default, and what nothing stored means): it goes in by itself while nobody is there, and asks only once it
   has waited a week or is urgent.
   `asap`: it is offered the moment it is out, as everybody was asked until then. */

export type UpdatePace = `away` | `asap`;

export const updatePace: Ref<UpdatePace> = enumPreference<UpdatePace>(`ui-update-pace`, [`away`, `asap`], `away`);

/** Whether this person has been told that updates go in while they are away, and where to change it. Once, on any device. */
export const updatePaceTold: Ref<boolean> = definePreference<boolean>({
    key: `ui-update-pace-told`,
    read: (raw) => raw === `1`,
    write: (value) => (value ? `1` : null),
});
