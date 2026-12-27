import { type Ref, watch } from "vue";

// Where the board and its lanes stand scrolled around a query. Its best matches lead the lanes (laneHits.leadWith), so
// every query is read from the top, and clearing it puts the reader back where they were on the board.
//
// READ BEFORE THE RENDER, AND WRITTEN ONLY WHERE SOMETHING WAS SCROLLED. Both a scroll position read and one written have the
// browser lay the page out, and right behind the render that changed all of it that is the whole board's layout, once more
// than the frame needs, on every letter: nearly always to put a lane at the top that never left it (2026-12-27).

export const useResultsScroll = (scrollers: () => readonly HTMLElement[], needle: Readonly<Ref<string>>, filtering: Readonly<Ref<boolean>>): void => {
    let left: ReadonlyMap<HTMLElement, number> = new Map();
    // Where each stands before the lanes are drawn again, which clamps it to what is left of them.
    let stood: ReadonlyMap<HTMLElement, number> = new Map();
    watch(
        [needle, filtering],
        ([, on], [, was]) => {
            if (!on && !was) {
                return;
            }
            stood = new Map(scrollers().map((port) => [port, port.scrollTop]));
            if (on && !was) {
                left = stood;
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
                const top = on ? 0 : (left.get(port) ?? 0);
                if (top !== 0 || stood.get(port) !== 0) {
                    port.scrollTop = top;
                }
            }
        },
        { flush: `post` },
    );
};
