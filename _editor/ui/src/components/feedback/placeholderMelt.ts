import { type Ref, watch } from "vue";
import { MELTS } from "../../lib/skeleton/skeletonImprint.js";
import { lessMotion } from "../../motion/choice.js";
import { isOpening } from "../../motion/turn.js";

// THE PLACEHOLDER MELTS OFF THE ANSWER (2026-12-31). The answer is drawn at full strength where it belongs in the frame it is
// here, and what stood in for it fades over it, so the grey turns into the words rather than blinking out before them. The
// elements that were up are kept for it, out of the way of the page's layout and of anybody's press or reader, and nothing
// waits on it.

const MELT: KeyframeAnimationOptions = { duration: 160, easing: `ease-out`, fill: `both` };

// Whole columns of cards behind a slow answer are too much to fade over one another, and too far to be read as it.
const isInView = (box: DOMRect): boolean => box.width > 0 && box.height > 0 && box.top < globalThis.innerHeight && box.bottom > 0 && box.left < globalThis.innerWidth;

const layOver = (held: HTMLElement, stood: DOMRect, answer: HTMLElement): void => {
    const shape = held.firstElementChild;
    if (!(shape instanceof HTMLElement) || answer.parentNode === null) {
        return;
    }
    const over = document.createElement(`div`);
    over.setAttribute(MELTS, ``);
    over.setAttribute(`aria-hidden`, `true`);
    over.inert = true;
    over.style.cssText = `position:absolute;display:grid;grid-template:minmax(0,1fr)/minmax(0,1fr);z-index:1;pointer-events:none;visibility:hidden;width:${stood.width}px;height:${stood.height}px`;
    shape.style.margin = `0`;
    shape.removeAttribute(`role`);
    over.append(shape);
    answer.before(over);
    const move = over.animate([{ opacity: 1 }, { opacity: 0 }], MELT);
    const gone = (): void => {
        placed.disconnect();
        over.remove();
    };
    // An observer's word on an element comes after the frame's own layout and before its paint: where it landed is read
    // without the page being laid out twice for it.
    const placed = new ResizeObserver(() => {
        const landed = over.getBoundingClientRect();
        over.style.translate = `${stood.left - landed.left}px ${stood.top - landed.top}px`;
        over.style.visibility = ``;
        placed.disconnect();
    });
    placed.observe(over);
    move.finished.then(gone, gone);
};

/** Fades what `placeholder` holds over `answer` as `isUp` ends. Both are boxes that lay nothing out (`contents`). */
export const useMelt = (placeholder: Readonly<Ref<HTMLElement | undefined>>, answer: Readonly<Ref<HTMLElement | undefined>>, isUp: Readonly<Ref<boolean>>): void => {
    let held: { readonly el: HTMLElement; readonly stood: DOMRect } | undefined;
    // Before the render that takes it away.
    watch(isUp, (up) => {
        const el = placeholder.value;
        held = undefined;
        // Nor under a turn's picture of the screen it left, where nobody has seen it.
        if (up || isOpening() || el === undefined || el.childElementCount !== 1 || typeof el.animate !== `function` || !(`ResizeObserver` in globalThis) || lessMotion()) {
            return;
        }
        const stood = el.firstElementChild?.getBoundingClientRect();
        if (stood !== undefined && isInView(stood)) {
            held = { el, stood };
        }
    });
    watch(
        isUp,
        () => {
            if (held !== undefined && answer.value !== undefined && !held.el.isConnected) {
                layOver(held.el, held.stood, answer.value);
            }
            held = undefined;
        },
        { flush: `post` },
    );
};
