import { useHoverIntent } from "@intentic/ui";
import { readonly, type Ref, ref, shallowReadonly, shallowRef, watch } from "vue";
import { factAt, peekedAt } from "../../../../models/fleet/board/peek";

// WHEN THE PEEK IS UP, AND BESIDE WHAT. One set of listeners on the board, not one per card: the cards are memoised and
// there may be ninety of them.
//
// A pointer that crosses raises nothing. It has to stay on one card, and once the panel is up it moves along with the
// pointer at once. Only a pointer that MOVES raises it: a lane scrolled under a resting pointer, or a card that arrives
// there, is news the reader did not point at. What they press closes it until the pointer has left that card, since a press
// is a decision about the card and the panel must not come back over what the press opened.

const DWELL = 400;
const GRACE = 140;

export interface BoardPeekHost {
    readonly board: Readonly<Ref<HTMLElement | undefined>>;
    // Something else has the pointer: a card is being dragged.
    readonly held: () => boolean;
}

export const useBoardPeek = ({ board, held }: BoardPeekHost) => {
    const anchor = shallowRef<HTMLElement>();
    // Which of the card's facts the pointer rests on, by its mark's name (`data-fact`).
    const fact = ref<string>();
    const hover = useHoverIntent({ open: DWELL, close: GRACE });
    // The card the pointer is on, and one it pressed and has not left since.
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
    // What the pointer may raise the peek for. Not from the hover bar floating over a card's edge: its presses have labels
    // of their own, and the panel would stand beside them.
    const readable = (target: EventTarget | null): HTMLElement | undefined => {
        const card = held() ? undefined : peekedAt(target);
        if (card !== pressed) {
            pressed = undefined;
        }
        const bar = target instanceof Element && target.closest(`[data-card-bar]`) !== null;
        return card === undefined || bar || card === pressed ? undefined : card;
    };
    const onMove = (event: PointerEvent): void => {
        if (event.pointerType === `touch` || event.buttons !== 0) {
            return;
        }
        const card = readable(event.target);
        if (card === undefined) {
            leave();
            return;
        }
        fact.value = factAt(event.target);
        if (card !== over) {
            over = card;
            hover.enter(() => {
                anchor.value = card;
            });
        }
    };
    // Told as well when what stands under a resting pointer changes, which is no reason to raise anything but is one to go.
    const onOver = (event: PointerEvent): void => {
        if (over !== undefined && peekedAt(event.target) !== over) {
            leave();
        }
    };
    const onPress = (event: PointerEvent): void => {
        pressed = peekedAt(event.target);
        drop();
    };
    // A scroll takes the card from under the panel, where it is the card's own lane that moved.
    const onScroll = (event: Event): void => {
        const card = over ?? (hover.shown.value ? anchor.value : undefined);
        if (card !== undefined && event.target instanceof Node && event.target.contains(card)) {
            drop();
        }
    };
    const onFocus = (event: FocusEvent): void => {
        const card = event.target instanceof Element && event.target.matches(`:focus-visible`) ? readable(event.target) : undefined;
        if (card !== undefined) {
            hover.show(() => {
                anchor.value = card;
                fact.value = undefined;
            });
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
            el.addEventListener(`focusin`, onFocus, { signal });
            el.addEventListener(`focusout`, () => over === undefined && hover.leave(), { signal });
            el.addEventListener(`scroll`, onScroll, { signal, capture: true, passive: true });
            el.ownerDocument.addEventListener(`keydown`, onKey, { signal });
            onCleanup(() => {
                listening.abort();
                drop();
            });
        },
        { immediate: true, flush: `post` },
    );

    return { shown: hover.shown, anchor: shallowReadonly(anchor), fact: readonly(fact), hide: drop };
};
