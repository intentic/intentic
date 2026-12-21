import { onBeforeUnmount, onMounted, type Ref } from "vue";

// A SEALED PAGE AND THE KEYBOARD. A page's script may not take the keyboard: focus that lands in its frame without the
// reader's own press goes back where it was, so nothing typed for a composer is read by a page that grabbed it on load.
// And the bar every ask with an effect has to clear is the same fact read the other way (`pressedHere`): the reader is in
// this frame and has just pressed something. Shared by every frame that draws a page whose scripts run (the agent's in
// the chat, a contact's in a conversation).

export const usePageFocus = (frame: Readonly<Ref<HTMLIFrameElement | null>>): { readonly pressedHere: () => boolean } => {
    const pressedHere = (): boolean => document.activeElement === frame.value && navigator.userActivation?.isActive !== false;

    let lastFocus: HTMLElement | undefined;
    const noteFocus = (event: FocusEvent): void => {
        if (event.target instanceof HTMLElement && event.target !== frame.value) {
            lastFocus = event.target;
        }
    };
    const onWindowBlur = (): void => {
        queueMicrotask(() => {
            if (frame.value === null || document.activeElement !== frame.value || navigator.userActivation === undefined) {
                return;
            }
            if (!navigator.userActivation.isActive) {
                frame.value.blur();
                lastFocus?.focus({ preventScroll: true });
            }
        });
    };

    onMounted(() => {
        window.addEventListener(`blur`, onWindowBlur);
        document.addEventListener(`focusin`, noteFocus, true);
    });
    onBeforeUnmount(() => {
        window.removeEventListener(`blur`, onWindowBlur);
        document.removeEventListener(`focusin`, noteFocus, true);
    });

    return { pressedHere };
};
