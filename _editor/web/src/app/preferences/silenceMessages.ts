import type { Ref } from "vue";
import { SILENCE_PREFERENCE } from "@intentic/api-contract";
import { definePreference } from "@intentic/ui/preference";

/* WHETHER THE PLATFORM SAYS THAT A SANDBOX CANNOT BE REACHED (2026-12-31; api sandbox/silence/). It is read there, among the
   account's preferences (app/accountPreferenceKeys.ts), since the sandbox it is about cannot be asked. On, and what
   nothing stored means. */
export const silenceMessages: Ref<boolean> = definePreference<boolean>({
    key: SILENCE_PREFERENCE,
    read: (raw) => raw !== `off`,
    write: (on) => (on ? null : `off`),
});
