import type { Ref } from "vue";
import { definePreference } from "@intentic/ui/preference";

/* WHEN SPOKEN WORDS GO (2026-12-15). Hands-free, words used to go by themselves: a pause in the composer sent them after
   a short glance window (useComposerVoice.ts), and a request said to the agent by name went after the wake card's moment
   (chat/wake/wakeDelivery.ts). Some people want to read what was heard, fix a word or pick another model first, so it
   is theirs to choose, once for both, and it follows the account onto every device (app/accountPreferenceKeys.ts).

   `pause` (the default, and what nothing stored means): the pause is the send, as before.
   `confirm`: the words wait, in the box or on the card, until the person sends them. */

export type VoiceSend = `pause` | `confirm`;

export const voiceSend: Ref<VoiceSend> = definePreference<VoiceSend>({
    key: `ui-voice-send`,
    read: (raw) => (raw === `confirm` ? `confirm` : `pause`),
    write: (value) => value,
});

/** Spoken words go by themselves once the speaker stops: false when this person sends them. */
export const sendsOnPause = (): boolean => voiceSend.value === `pause`;
