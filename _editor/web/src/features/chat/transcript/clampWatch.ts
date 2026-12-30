// HOW TALL A PROMPT'S BUBBLE DRAWS AND WHETHER ITS TEXT OVERFLOWS IT, answered for every prompt in one pass. Both depend on
// wrap width, so they are measured when a bubble resizes rather than guessed from the text; each prompt used to
// hold its own ResizeObserver, and each callback's answer re-rendered its row before the next callback read its own
// bubble, so a chat opening with a hundred prompts laid itself out a hundred times (300ms of a 420-row open at 4× CPU
// throttle). One observer delivers every bubble that resized in one callback; all of them are read, then all answered.

export interface BubbleSize {
    readonly height: number;
    readonly overflowing: boolean;
}

interface Watched {
    readonly element: HTMLElement;
    readonly answer: (size: BubbleSize) => void;
}

const watched = new Map<Element, Watched>();
let observer: ResizeObserver | undefined;

// Both axes, because the clamp has two shapes: six wrapped lines in the turn, one nowrap line with an ellipsis as its title.
const sizeOf = (element: HTMLElement): BubbleSize => ({
    height: element.getBoundingClientRect().height,
    overflowing: element.scrollHeight > element.clientHeight + 1 || element.scrollWidth > element.clientWidth + 1,
});

const onResize = (entries: readonly ResizeObserverEntry[]): void => {
    const readings: [Watched, BubbleSize][] = [];
    for (const entry of entries) {
        const bubble = watched.get(entry.target);
        if (bubble !== undefined) {
            readings.push([bubble, sizeOf(bubble.element)]);
        }
    }
    for (const [bubble, size] of readings) {
        bubble.answer(size);
    }
};

/** Watches one prompt bubble until the returned release is called. */
export const watchClamp = (element: HTMLElement, answer: (size: BubbleSize) => void): (() => void) => {
    observer ??= new ResizeObserver(onResize);
    watched.set(element, { element, answer });
    observer.observe(element);
    return () => {
        watched.delete(element);
        observer?.unobserve(element);
    };
};
