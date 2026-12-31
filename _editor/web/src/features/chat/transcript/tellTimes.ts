/* WHICH ROW TELLS ITS TIME: the one a pointer rests on, a key is in, or a finger last tapped, one at a time. Its clock
   (`.chat-clock`) stands in the seam above the row, and where the steps that led to it fold to a band in that seam, in the
   band's dots, which may be a row of its own further up (ChatStepGroup). CSS cannot follow a hover up to it, and a touch
   screen has no hover to follow, so the column listens once for all its rows and marks the clock itself: the rows are
   memoised, and none of them is drawn again for it. */

// The clock that speaks for a row: its band's where one stands above it, none where that band says its time at rest.
const clockOf = (row: Element): Element | undefined => {
    const said = row.getAttribute(`data-said`);
    const band = said === null ? null : (row.closest(`.chat-turn`) ?? row).querySelector(`.chat-spine-wash[data-led-to="${said}"]`);
    return (band ?? row).querySelector(`.chat-clock`) ?? undefined;
};

/** The listeners of one column of rows. */
export const tellTimes = () => {
    let row: Element | undefined;
    let lit: Element | undefined;
    let touched = false;
    const tell = (next: Element | undefined): void => {
        // The same row again, unless its band was opened or shut under the pointer and took the clock with it.
        if (next === row && lit?.isConnected !== false) {
            return;
        }
        row = next;
        lit?.removeAttribute(`data-told`);
        lit = next === undefined ? undefined : clockOf(next);
        lit?.setAttribute(`data-told`, ``);
    };
    const rowAt = (event: Event): Element | undefined => (event.target as Element | null)?.closest(`.chat-clock-host`) ?? undefined;
    return {
        pointerover: (event: PointerEvent): void => {
            if (event.pointerType !== `touch`) {
                tell(rowAt(event));
            }
        },
        // A finger lifted leaves too, and is what a tap ends on.
        pointerleave: (event: PointerEvent): void => {
            if (event.pointerType !== `touch`) {
                tell(undefined);
            }
        },
        pointerdown: (event: PointerEvent): void => {
            touched = event.pointerType === `touch`;
        },
        click: (event: Event): void => {
            if (touched) {
                const tapped = rowAt(event);
                tell(tapped === row ? undefined : tapped);
            }
        },
        focusin: (event: Event): void => {
            if ((event.target as Element).matches(`:focus-visible`)) {
                tell(rowAt(event));
            }
        },
    };
};
