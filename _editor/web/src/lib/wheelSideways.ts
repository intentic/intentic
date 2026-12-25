/** A wheel over a strip that only moves sideways scrolls it so, for a mouse whose wheel only turns up and down. */
export const wheelSideways = (event: WheelEvent, strip: HTMLElement | null | undefined): void => {
    if (strip === null || strip === undefined || Math.abs(event.deltaX) >= Math.abs(event.deltaY)) {
        return;
    }
    strip.scrollLeft += event.deltaY;
    event.preventDefault();
};
