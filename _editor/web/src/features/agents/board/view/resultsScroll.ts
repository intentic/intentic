import { type Ref, watch } from "vue";

// Where the board and its lanes stand scrolled around a query. Its best matches lead the lanes (laneHits.leadWith), so
// every query is read from the top, and clearing it puts the reader back where they were on the board.

export const useResultsScroll = (scrollers: () => readonly HTMLElement[], needle: Readonly<Ref<string>>, filtering: Readonly<Ref<boolean>>): void => {
    let left: ReadonlyMap<HTMLElement, number> = new Map();
    // Read before the render that narrows the lanes, which clamps the scroll to what is left of them.
    watch(
        filtering,
        (on) => {
            if (on) {
                left = new Map(scrollers().map((port) => [port, port.scrollTop]));
            }
        },
        { flush: `pre` },
    );
    // After it, once the lanes stand at their new height.
    watch(
        [needle, filtering],
        ([, on], [, was]) => {
            if (!on && !was) {
                return;
            }
            for (const port of scrollers()) {
                port.scrollTop = on ? 0 : (left.get(port) ?? 0);
            }
        },
        { flush: `post` },
    );
};
