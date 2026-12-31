import { ref, watch } from "vue";
import { DESKTOP_ASSISTANT_KEY, removeStoredValue, storedValue, storeValue } from "../../app/storage/browserStorage";

/** Whose assistant Intentic OS has on its desktop (features/home/AssistantAlone.vue), kept on this PC: the sandbox that was picked
 *  there, or none for the one the PC came with. */
export const desktopAssistant = ref(storedValue(DESKTOP_ASSISTANT_KEY));

watch(desktopAssistant, (id) => (id === undefined ? removeStoredValue(DESKTOP_ASSISTANT_KEY) : storeValue(DESKTOP_ASSISTANT_KEY, id)));
