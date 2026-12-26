import { onBeforeUnmount, shallowRef, watch } from "vue";

// WHERE THE WAKE CARD STANDS (WakeCard.vue). At the top of the window, unless the page keeps a place for the words said to
// the agent: Home's text area writes them into itself (features/home/room/HomeEar.vue).

// one per window
export const wakeSeat = shallowRef<HTMLElement | undefined>();

/** Keeps the place while the caller is drawn. */
export const seatWake = (seat: () => HTMLElement | undefined): void => {
    let mine: HTMLElement | undefined;
    watch(
        seat,
        (element) => {
            if (element !== undefined || wakeSeat.value === mine) {
                wakeSeat.value = element;
            }
            mine = element;
        },
        { immediate: true, flush: `post` },
    );
    onBeforeUnmount(() => {
        if (wakeSeat.value === mine) {
            wakeSeat.value = undefined;
        }
    });
};
