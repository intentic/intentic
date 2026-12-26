import { useHoverIntent } from "@intentic/ui";
import { type Ref, shallowReadonly, shallowRef, watch } from "vue";
import { peekSpotAt } from "../../../../models/fleet/board/peek";

// WHEN THE PEEK IS UP, AND FOR WHICH SPOT. One set of listeners on the board, not one per card: the cards are memoised and
// there may be ninety of them.
//
// Raised only from the one small spot a card gives it (peek.ts), so a pointer working across the board, to a title, a press
// or the next lane, raises nothing. It has to stay there, and only a pointer that MOVES counts: a lane scrolled under a
// resting pointer, or a card that arrives there, is news the reader did not point at. A press closes it until the pointer
// has left the spot, since the panel must not come back over what the press opened. A reader going from circle to circle
// waits once: the next one opens at once for a moment after the last.

const DWELL = 220;
const GRACE = 80;
const WARM = 400;

export interface BoardPeekHost {
    readonly board: Readonly<Ref<HTMLElement | undefined>>;
    // Something else has the pointer: a card is being dragged.
    readonly held: () => boolean;
}

export const useBoardPeek = ({ board, held }: BoardPeekHost) => {
    const spot = shallowRef<HTMLElement>();
    const hover = useHoverIntent({ open: DWELL, close: GRACE, warm: WARM });
    // The spot the pointer is on, and one it pressed and has not left since.
    let over: HTMLElement | undefined;
    let pressed: HTMLElement | undefined;

    const leave = (): void => {
        if (over !== undefined) {
            over = undefined;
            hover.leave();
        }
    };
    const drop = (): void => {
        over = undefined;
        hover.hide();
    };
    const onMove = (event: PointerEvent): void => {
        if (event.pointerType === `touch` || event.buttons !== 0) {
            return;
        }
        const at = held() ? undefined : peekSpotAt(event.target);
        if (at !== pressed) {
            pressed = undefined;
        }
        if (at === undefined || at === pressed) {
            leave();
        } else if (at !== over) {
            over = at;
            hover.enter(() => {
                spot.value = at;
            });
        }
    };
    // Told as well when what stands under a resting pointer changes, which is no reason to raise anything but is one to go.
    const onOver = (event: PointerEvent): void => {
        if (over !== undefined && peekSpotAt(event.target) !== over) {
            leave();
        }
    };
    const onPress = (event: PointerEvent): void => {
        pressed = peekSpotAt(event.target);
        drop();
    };
    // A scroll takes the card from under the panel, where it is the card's own lane that moved.
    const onScroll = (event: Event): void => {
        const at = over ?? (hover.shown.value ? spot.value : undefined);
        if (at !== undefined && event.target instanceof Node && event.target.contains(at)) {
            drop();
        }
    };
    const onKey = (event: KeyboardEvent): void => {
        if (event.key === `Escape` && hover.shown.value) {
            drop();
        }
    };

    watch(
        board,
        (el, _was, onCleanup) => {
            if (el === undefined) {
                return;
            }
            const listening = new AbortController();
            const { signal } = listening;
            el.addEventListener(`pointermove`, onMove, { signal, passive: true });
            el.addEventListener(`pointerover`, onOver, { signal, passive: true });
            el.addEventListener(`pointerleave`, leave, { signal });
            // Before the card's own handler, some of which end the press there.
            el.addEventListener(`pointerdown`, onPress, { signal, capture: true });
            el.addEventListener(`scroll`, onScroll, { signal, capture: true, passive: true });
            el.ownerDocument.addEventListener(`keydown`, onKey, { signal });
            onCleanup(() => {
                listening.abort();
                drop();
            });
        },
        { immediate: true, flush: `post` },
    );

    return { shown: hover.shown, spot: shallowReadonly(spot), hide: drop };
};
