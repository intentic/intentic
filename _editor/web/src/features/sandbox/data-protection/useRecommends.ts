import { computed, type ComputedRef } from "vue";
import { useGuardrails } from "../../../models/sandbox/guardrails/useGuardrails";

// WHETHER THIS PAGE ASKS FOR THE STRICTER SETTINGS, by the guardrails' posture (2026-12-21). Until then every sandbox was
// told to apply the public-office preset, each change ticked: conversations deleted after 90 days, sends held for a yes,
// analytics off. That is what Secure is chosen for. Comfort is chosen for convenience, so there the settings as they
// stand are the good ones: nothing is counted as left to do, and the same preset waits under Advanced, unticked.

/** True under Secure, false under Comfort; undefined only while the posture is being read. */
export const useRecommends = (): ComputedRef<boolean | undefined> => {
    const { served, document, loaded } = useGuardrails();
    return computed(() => {
        if (document.value !== undefined) {
            return document.value.posture === `secure`;
        }
        // A daemon without guardrails, or a read that failed, never said Secure: nothing is pressed on the reader.
        return served.value && loaded.value.state === `waiting` ? undefined : false;
    });
};
