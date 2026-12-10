import { computed, type ComputedRef, onScopeDispose, type Ref, ref } from "vue";

// A SANDBOX CARD PICKED UP AND CARRIED TO ANOTHER COMPUTER'S COLUMN (2026-12-09). Pointer Events rather than HTML5
// drag-and-drop, as the agents board's (useAgentDrag.ts): a real card as the ghost, Escape to cancel, and the column under
// the pointer found by hit-testing `[data-placement-column]`. Unlike the agents board it works by touch too, since moving
// a sandbox is a thing done from a phone: a finger holds the card still for a moment before it lifts, so a swipe across a
// card still scrolls the page, and once it lifts the page stops scrolling under it. Near the top or bottom of the scroller
// the page scrolls itself, so a column stacked out of sight on a phone can still be reached. A drop never moves anything:
// it hands the card and the column to `drop`, which stages the move for the strip to confirm.

// Far enough that a click with a shaky hand still presses the card's own buttons.
const DRAG_THRESHOLD_PX = 5;
// A held finger lifts the card; a finger that moves this far first is a scroll.
const TOUCH_HOLD_MS = 350;
const TOUCH_SLOP_PX = 8;
// The band at the scroller's edge that scrolls it, and how far a frame scrolls at its deepest.
const EDGE_PX = 56;
const EDGE_STEP_PX = 18;

export interface PlacementDragOptions {
    /** Hands over the card and the column it was dropped on. Not called for a drop outside every column. */
    readonly drop: (slug: string, column: string) => void;
}

export interface PlacementDrag {
    /** The card in the air, once the gesture is a drag. */
    readonly dragging: Ref<string | undefined>;
    /** The column under the pointer. */
    readonly over: Ref<string | undefined>;
    readonly ghostStyle: ComputedRef<Record<string, string>>;
    /** Arms a drag from a press on a card. */
    readonly begin: (event: PointerEvent, slug: string, card: HTMLElement) => void;
    readonly cancel: () => void;
}

const columnAt = (x: number, y: number): string | undefined => {
    const zone = document.elementFromPoint(x, y)?.closest(`[data-placement-column]`);
    return zone instanceof HTMLElement ? zone.dataset[`placementColumn`] : undefined;
};

// The nearest ancestor that scrolls vertically, else the page.
const scrollerOf = (element: HTMLElement): HTMLElement | undefined => {
    for (let at = element.parentElement; at !== null; at = at.parentElement) {
        const { overflowY } = getComputedStyle(at);
        if ((overflowY === `auto` || overflowY === `scroll`) && at.scrollHeight > at.clientHeight) {
            return at;
        }
    }
    return undefined;
};

interface Point {
    readonly x: number;
    readonly y: number;
}

// While the pointer sits in the scroller's edge band, scroll it a step a frame, deeper in the band faster.
const edgeScroller = (pointer: Ref<Point>, scrolled: () => void) => {
    let frame: number | undefined;
    let scroller: HTMLElement | undefined;
    const tick = (): void => {
        frame = undefined;
        const box = scroller?.getBoundingClientRect();
        const top = box?.top ?? 0;
        const bottom = box?.bottom ?? window.innerHeight;
        const { y } = pointer.value;
        const depth = y < top + EDGE_PX ? -(top + EDGE_PX - y) : y > bottom - EDGE_PX ? y - (bottom - EDGE_PX) : 0;
        if (depth === 0) {
            return;
        }
        const step = Math.sign(depth) * Math.ceil((Math.min(EDGE_PX, Math.abs(depth)) / EDGE_PX) * EDGE_STEP_PX);
        (scroller ?? document.scrollingElement)?.scrollBy(0, step);
        scrolled();
        frame = requestAnimationFrame(tick);
    };
    return {
        from: (card: HTMLElement): void => {
            scroller = scrollerOf(card);
        },
        nudge: (): void => {
            frame ??= requestAnimationFrame(tick);
        },
        stop: (): void => {
            if (frame !== undefined) {
                cancelAnimationFrame(frame);
                frame = undefined;
            }
        },
    };
};

interface GestureHandlers {
    readonly move: (event: PointerEvent) => void;
    readonly up: (event: PointerEvent) => void;
    readonly cancel: () => void;
    /** Whether the card is up: a held finger's moves stop scrolling the page only then. */
    readonly lifted: () => boolean;
}

// One gesture's listeners, all gone with the signal. Only a listener that can cancel the first touch move stops a pan,
// so the touch one is on from the press and acts only once the card is up.
const listen = (signal: AbortSignal, on: GestureHandlers): void => {
    window.addEventListener(`pointermove`, on.move, { signal });
    window.addEventListener(`pointerup`, on.up, { signal });
    window.addEventListener(`pointercancel`, on.cancel, { signal });
    window.addEventListener(`keydown`, (key) => key.key === `Escape` && on.cancel(), { signal });
    window.addEventListener(
        `touchmove`,
        (touch) => {
            if (on.lifted()) {
                touch.preventDefault();
            }
        },
        { signal, passive: false },
    );
};

export function usePlacementDrag({ drop }: PlacementDragOptions): PlacementDrag {
    const dragging = ref<string | undefined>(undefined);
    const over = ref<string | undefined>(undefined);
    const pointer = ref<Point>({ x: 0, y: 0 });
    const ghostWidth = ref(0);
    let armed: string | undefined;
    let grab: Point = { x: 0, y: 0 };
    let origin: Point = { x: 0, y: 0 };
    let listeners: AbortController | undefined;
    let hold: ReturnType<typeof setTimeout> | undefined;
    const hover = (): void => {
        over.value = columnAt(pointer.value.x, pointer.value.y);
    };
    const edge = edgeScroller(pointer, hover);

    const ghostStyle = computed(() => ({
        width: `${ghostWidth.value}px`,
        transform: `translate3d(${pointer.value.x - grab.x}px, ${pointer.value.y - grab.y}px, 0)`,
    }));

    const cancel = (): void => {
        listeners?.abort();
        listeners = undefined;
        clearTimeout(hold);
        edge.stop();
        armed = undefined;
        dragging.value = undefined;
        over.value = undefined;
    };

    const lift = (): void => {
        if (armed !== undefined) {
            dragging.value = armed;
            hover();
        }
    };

    // Not a drag yet: a held finger that moves is scrolling, a mouse that travels far enough lifts the card.
    const lifts = (event: PointerEvent): boolean => {
        const travelled = Math.hypot(event.clientX - origin.x, event.clientY - origin.y);
        if (event.pointerType === `touch`) {
            if (travelled > TOUCH_SLOP_PX) {
                cancel();
            }
            return false;
        }
        return travelled >= DRAG_THRESHOLD_PX;
    };

    const move = (event: PointerEvent): void => {
        pointer.value = { x: event.clientX, y: event.clientY };
        if (dragging.value === undefined) {
            if (!lifts(event)) {
                return;
            }
            lift();
        }
        // Without this a press-and-drag paints a text selection across the board.
        event.preventDefault();
        hover();
        edge.nudge();
    };

    const up = (event: PointerEvent): void => {
        const slug = dragging.value;
        const column = slug === undefined ? undefined : columnAt(event.clientX, event.clientY);
        cancel();
        if (slug !== undefined && column !== undefined) {
            drop(slug, column);
        }
    };

    const begin = (event: PointerEvent, slug: string, card: HTMLElement): void => {
        if (event.pointerType === `mouse` && event.button !== 0) {
            return;
        }
        cancel();
        const rect = card.getBoundingClientRect();
        grab = { x: event.clientX - rect.left, y: event.clientY - rect.top };
        origin = { x: event.clientX, y: event.clientY };
        pointer.value = origin;
        ghostWidth.value = rect.width;
        edge.from(card);
        armed = slug;
        listeners = new AbortController();
        listen(listeners.signal, { move, up, cancel, lifted: () => dragging.value !== undefined });
        if (event.pointerType === `touch`) {
            hold = setTimeout(lift, TOUCH_HOLD_MS);
        }
    };

    onScopeDispose(cancel);

    return { dragging, over, ghostStyle, begin, cancel };
}
