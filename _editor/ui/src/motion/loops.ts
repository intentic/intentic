import { onBeforeUnmount, readonly, ref, type Ref } from "vue";
import { REDUCE_MOTION_QUERY } from "./choice.js";

// Whether the reader asked for less motion, for a loop script drives: it slows down rather than stops, since a still mark
// beside a live turn reads as a hung one. A loop CSS drives reads `data-motion="reduced"` instead. Per-component and not a
// module singleton on purpose — the listener has to go when its component does, and `window.matchMedia` is swapped between
// mounts under test. "Asked" is the OS's reduce-motion switch, the only say there is (choice.ts).
export function useReducedMotion(): Readonly<Ref<boolean>> {
    const osReduces = ref(false);
    if (`matchMedia` in globalThis) {
        const query = globalThis.matchMedia(REDUCE_MOTION_QUERY);
        const read = (): void => {
            osReduces.value = query.matches;
        };
        read();
        query.addEventListener(`change`, read);
        onBeforeUnmount(() => query.removeEventListener(`change`, read));
    }
    return readonly(osReduces);
}

// WHETHER THE SCREEN IS A TOUCH-FIRST ONE (a phone, a tablet), for what is paced to it (the transcript's clock).
//
// One shared query, bound on first use rather than at import: a test that stubs `window.matchMedia` gets a fresh binding
// on its next mount, and the previous one lets go of its listener.
const TOUCH_QUERY = `(hover: none) and (pointer: coarse)`;
// one answer about the screen for the whole window, not about a sandbox.
const touchState = ref(false);
let touchSource: typeof globalThis.matchMedia | undefined;
let touchList: MediaQueryList | undefined;
const onTouchChange = (event: MediaQueryListEvent): void => {
    touchState.value = event.matches;
};

export function useTouchMotion(): Readonly<Ref<boolean>> {
    const matchMedia = `matchMedia` in globalThis ? globalThis.matchMedia : undefined;
    if (matchMedia !== undefined && matchMedia !== touchSource) {
        touchList?.removeEventListener(`change`, onTouchChange);
        touchSource = matchMedia;
        touchList = globalThis.matchMedia(TOUCH_QUERY);
        touchState.value = touchList.matches;
        touchList.addEventListener(`change`, onTouchChange);
    }
    return readonly(touchState);
}
