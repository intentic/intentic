import { nextTick, watch } from "vue";

// Where each of a phone's lists was left. One list at a time is on screen and opening a file takes it off, so without this
// every way back (from a file, from a folder below, from the search) started the reader at the top of a list again.

export const useKeptPlace = (options: {
    /** The list's scroller, undefined while something else is on screen. */
    readonly scroller: () => HTMLElement | undefined;
    /** Which list it is showing. */
    readonly place: () => string;
    /** Whether that list has its rows yet: a place cannot be gone back to before there is anything to scroll. */
    readonly ready: () => boolean;
}) => {
    const kept = new Map<string, number>();
    // The list whose rows are drawn, which is what a scroll is of: one still settling after a change of list is not the
    // reader's.
    let drawn: string | undefined;

    watch(
        [options.scroller, options.place, options.ready],
        async ([scroller, place, ready]) => {
            drawn = undefined;
            if (scroller === undefined || !ready) {
                return;
            }
            await nextTick();
            if (options.place() === place && options.scroller() === scroller) {
                scroller.scrollTop = kept.get(place) ?? 0;
                drawn = place;
            }
        },
        { flush: `post`, immediate: true },
    );

    return {
        onScroll: (event: Event): void => {
            if (drawn !== undefined && event.target === options.scroller() && event.target instanceof HTMLElement) {
                kept.set(drawn, event.target.scrollTop);
            }
        },
        /** Starts this list at its top the next time. */
        forget: (place: string): void => void kept.delete(place),
    };
};
