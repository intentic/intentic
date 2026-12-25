import { useDevice } from "@intentic/ui";
import { type ComponentPublicInstance, computed, nextTick, ref, type Ref, watch } from "vue";
import { emptied } from "./inputSink";
import type { Point } from "./touchGestures";

// THE HIDDEN FIELD A LIVE PICTURE IS TYPED INTO, WHERE IT IS ON THE STAGE: the browser's, the sandbox's desktop's and a
// computer's screen's alike (parts/live-stage/StageField.vue draws it). It holds the keyboard whenever the stage has
// focus, beside the last press, so an input method's candidates open there. On a phone a tap alone leaves the on-screen
// keyboard shut, since it would cover half the picture on every click; it opens when asked for, and an Android back
// press or the keyboard's own key shuts it again.

/** What a template's function ref is handed. */
export type RefTarget = Element | ComponentPublicInstance | null;

/** A control drawn over the picture (a drop-down's menu, a button) keeps its own clicks, focus and fingers. */
export const pickedControl = (target: EventTarget | null): boolean =>
    target instanceof Element && target.closest(`button, input, select, a, [role="listbox"]`) !== null;

export const useStageField = (stage: Ref<HTMLElement | null>) => {
    const { keyboardOpen } = useDevice();
    const sinkEl = ref<HTMLTextAreaElement | null>(null);
    const sinkAt = ref({ left: `0px`, top: `0px` });
    // Whether a finger has touched the picture, and whether its on-screen keyboard was asked for.
    const touchSeen = ref(false);
    const softKeyboard = ref(false);

    const focus = (): void => sinkEl.value?.focus({ preventScroll: true });
    const shut = (): void => {
        softKeyboard.value = false;
        sinkEl.value?.blur();
    };
    // Shut on the phone's side: a tap must not open it again.
    watch(keyboardOpen, (open) => {
        if (!open && softKeyboard.value) {
            shut();
        }
    });

    return {
        sinkEl,
        sinkAt,
        touchSeen,
        softKeyboard,
        focus,
        place: (event: { readonly clientX: number; readonly clientY: number }): void => {
            const rect = stage.value?.getBoundingClientRect();
            if (rect !== undefined) {
                sinkAt.value = { left: `${event.clientX - rect.left}px`, top: `${event.clientY - rect.top}px` };
            }
        },
        // A template ref set from a function, since the field lives in another component.
        bindSink: (element: RefTarget): void => {
            sinkEl.value = element instanceof HTMLTextAreaElement ? element : null;
        },
        // `none` keeps an on-screen keyboard shut while the field has the focus.
        inputMode: computed(() => (touchSeen.value && !softKeyboard.value ? `none` : undefined)),
        openKeyboard: (): void => {
            const field = sinkEl.value;
            if (field === null) {
                return;
            }
            softKeyboard.value = true;
            // Said on the element now rather than with the next render, and the focus given afresh: a phone opens its
            // keyboard for a field as it takes the focus, within the press that asked.
            field.blur();
            field.removeAttribute(`inputmode`);
            emptied(field, true);
            focus();
        },
        shutKeyboard: shut,
    };
};

export type StageField = ReturnType<typeof useStageField>;

/** Where a client point is on the stage, as a style; undefined with none to show (trackpad mode's cursor). */
export const useStageDot = (stage: Ref<HTMLElement | null>, at: Ref<Point | undefined>) =>
    computed(() => {
        const rect = stage.value?.getBoundingClientRect();
        return at.value === undefined || rect === undefined ? undefined : { left: `${at.value.x - rect.left}px`, top: `${at.value.y - rect.top}px` };
    });

/** Runs `room` once the stage has the size a phone's keyboard, opening or shutting, left it. */
export const useKeyboardRoom = (room: (open: boolean) => void): void => {
    const { keyboardOpen } = useDevice();
    watch(keyboardOpen, (open) => void nextTick(() => requestAnimationFrame(() => room(open))));
};
