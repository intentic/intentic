import { useDevice } from "@intentic/ui";
import { computed, onScopeDispose, readonly, ref } from "vue";

// A LIVE PICTURE ON A PHONE HELD IN THE HAND: its controls stand in a bar within the thumb's reach under the picture,
// and in the one bar over it when the phone lies on its side, where a second bar would take a fifth of the height.

// Wider than any phone is upright, narrower than any lying down. By the orientation instead, a small phone with its
// keyboard up is as wide as it is high and reads as turned.
const SIDEWAYS = `(min-width: 560px)`;

export const usePhoneStage = () => {
    const { coarse, mobile, keyboardOpen } = useDevice();
    const query = window.matchMedia(SIDEWAYS);
    const wide = ref(query.matches);
    const read = (): void => void (wide.value = query.matches);
    query.addEventListener(`change`, read);
    onScopeDispose(() => query.removeEventListener(`change`, read));
    // A narrow window under a mouse keeps the desktop's bars, and so does a tablet, which has the room for them.
    const phone = computed(() => coarse.value && mobile.value);
    return { phone, sideways: computed(() => phone.value && wide.value), touch: coarse, keyboardOpen: readonly(keyboardOpen) };
};
