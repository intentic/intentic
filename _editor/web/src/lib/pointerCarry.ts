import { swallowClick } from "./swallowClick";

// SOMETHING PICKED UP WITH THE POINTER AND LET GO ELSEWHERE, from the press on: a press that never travels stays the click it
// is. Followed past the window's edge too, since a button held keeps the pointer this page's. Mouse and pen only: on a
// touch screen the same movement scrolls.

/** Far enough that a press with a shaky hand is still a press. */
const TRAVELS_PX = 5;

export interface PointAt {
    readonly x: number;
    readonly y: number;
}

/** Where it is, by its top left corner, and the pointer that has it. */
export interface CarriedAt {
    readonly at: PointAt;
    readonly left: number;
    readonly top: number;
}

/** Follows the pointer that `event` put down on its element; `end` hears where it was let go, or nothing where it was not. */
export const carryFrom = (
    event: PointerEvent,
    hears: { readonly move: (carried: CarriedAt) => void; readonly end: (at: PointAt | undefined) => void },
): void => {
    const lifted = event.currentTarget instanceof HTMLElement ? event.currentTarget.getBoundingClientRect() : undefined;
    const isPlain = event.button === 0 && !event.ctrlKey && !event.metaKey && !event.shiftKey && !event.altKey;
    if (lifted === undefined || !isPlain || event.pointerType === `touch`) {
        return;
    }
    const from = { x: event.clientX, y: event.clientY };
    const { style } = document.documentElement;
    const listening = new AbortController();
    const { signal } = listening;
    let isUp = false;
    const end = (at: PointAt | undefined): void => {
        listening.abort();
        if (isUp) {
            style.removeProperty(`cursor`);
            hears.end(at);
        }
    };
    const follow = (moved: PointerEvent): void => {
        // Let go of where nobody told this page.
        if (moved.buttons === 0) {
            end(undefined);
            return;
        }
        if (!isUp && Math.hypot(moved.clientX - from.x, moved.clientY - from.y) < TRAVELS_PX) {
            return;
        }
        isUp = true;
        moved.preventDefault();
        style.setProperty(`cursor`, `grabbing`);
        const at = { x: moved.clientX, y: moved.clientY };
        hears.move({ at, left: lifted.left + at.x - from.x, top: lifted.top + at.y - from.y });
    };
    window.addEventListener(`pointermove`, follow, { signal });
    window.addEventListener(
        `pointerup`,
        (released) => {
            if (isUp) {
                swallowClick();
            }
            end({ x: released.clientX, y: released.clientY });
        },
        { signal },
    );
    window.addEventListener(`pointercancel`, () => end(undefined), { signal });
    window.addEventListener(
        `keydown`,
        (pressed) => {
            if (pressed.key === `Escape` && isUp) {
                pressed.preventDefault();
                pressed.stopPropagation();
                end(undefined);
            }
        },
        { signal, capture: true },
    );
};
