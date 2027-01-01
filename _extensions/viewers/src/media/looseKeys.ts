import { onBeforeUnmount, type Ref, watch } from "vue";

// Keys pressed while nothing on the page has the keyboard. Opening a file gives it to nothing, and a button that goes as
// it is pressed (the large Play) drops it, so a player that heard only what is pressed on itself would hear neither.

/** Hands `onKey` those keys while `stage` was the last thing opened or pressed: after a press elsewhere, Space and the arrows scroll what was pressed. */
export const useLooseKeys = (stage: Readonly<Ref<HTMLElement | undefined>>, path: () => string, onKey: (event: KeyboardEvent) => void): void => {
    let isOurs = true;
    watch(path, () => {
        isOurs = true;
    });
    const onPress = (event: Event): void => {
        isOurs = event.target instanceof Node && stage.value?.contains(event.target) === true;
    };
    const onLooseKey = (event: KeyboardEvent): void => {
        const isLoose = event.target === document.body || event.target === document.documentElement;
        const isShown = (stage.value?.getClientRects().length ?? 0) > 0;
        if (isOurs && isLoose && isShown && !event.defaultPrevented && !event.isComposing) {
            onKey(event);
        }
    };
    document.addEventListener(`pointerdown`, onPress, true);
    document.addEventListener(`keydown`, onLooseKey);
    onBeforeUnmount(() => {
        document.removeEventListener(`pointerdown`, onPress, true);
        document.removeEventListener(`keydown`, onLooseKey);
    });
};
