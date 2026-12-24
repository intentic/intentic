import { type Ref, watch } from "vue";

// Where the board stands scrolled around a query. Its best matches lead the lanes (laneHits.leadWith), so every query is
// read from the top, and clearing it puts the reader back where they were on the board.

export const useResultsScroll = (scroller: Readonly<Ref<HTMLElement | undefined>>, needle: Readonly<Ref<string>>, filtering: Readonly<Ref<boolean>>): void => {
    let left = 0;
    // Read before the render that narrows the lanes, which clamps the scroll to what is left of them.
    watch(
        filtering,
        (on) => {
            if (on) {
                left = scroller.value?.scrollTop ?? 0;
            }
        },
        { flush: `pre` },
    );
    // After it, once the lanes stand at their new height.
    watch(
        [needle, filtering],
        ([, on], [, was]) => {
            const port = scroller.value;
            if (port !== undefined && (on || was)) {
                port.scrollTop = on ? 0 : left;
            }
        },
        { flush: `post` },
    );
};
