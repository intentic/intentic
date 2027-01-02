import { canAnimate, LEAVES, LEFT, lessMotion, REST_ATTRIBUTE } from "@intentic/ui/motion";
import type { Directive } from "vue";

// The blade a selected session card sweeps: `v-selection-blade` moves the mask that styles.css draws on its ::before
// (`.session-card-on`, `.chip-blade`) across the card.
//
// ONE FIXED IMAGE, MOVED. Until 2026-12-22 the sweep was SMIL inside the mask's own SVG, which needed an image per
// selection to start on the click, and Chromium keeps every image it has drawn for as long as the page lives: 300
// selections held 58 MB. The mask is now one image, its band at the same slant and fade, and only its position moves.
// Moved from script rather than as a CSS animation: selection follows the route, and a CSS animation started on every
// navigation rebuilds an open DevTools Styles editor, which one started from script leaves alone (tried against
// Chromium's own DevTools, 2026-12-22).
//
// 1.52s across, then 6.48s still, round again. The band starts with its leading edge at the card's edge and leaves at
// speed (an ease-out), so the first frames after the click show it moving; starting further off the card behind an
// ease-in read as a pause before anything happened.
//
// THE STILL STRETCH IS A GAP BETWEEN SWEEPS, NOT A HELD VALUE. An animation holding one value still draws every frame, so
// each sweep ends and the gap is its end delay, which the browser sleeps through. For the same reason a cycle in which
// the stylesheet draws no blade (less motion, or nobody watching the window) is a delay and nothing else.

const SWEEP_MS = 1_520;
const STILL_MS = 6_480;
// While a double-clicked card waits for its review page to arrive, the blade sweeps faster and pauses only briefly so the
// wait reads as active work rather than a frozen board.
const OPENING_SWEEP_MS = 500;
const OPENING_STILL_MS = 120;

export type SelectionBlade = boolean | `opening`;

// Where the mask's strip stands at either end, in the percentages styles.css places it by: its band's leading edge just
// on the card, then all of it past the far side.
const ACROSS = [{ maskPosition: `816% 0` }, { maskPosition: `-864% 0` }];

const running = new WeakMap<Element, Animation>();
const modes = new WeakMap<Element, Exclude<SelectionBlade, false>>();
// Cards kept alive while <Stage> holds a leaving board over a loading page; dropped on the first cycle end after removal.
const leaving = new WeakSet<Element>();
// Cards just mounted selected, whose first sweep starts with the frame that shows them. Started in the mount itself it had
// the browser style the page there and then, in the middle of a board being drawn (85ms of a slow laptop clearing a search,
// 2026-12-27), and again for the frame.
const mounting = new WeakSet<Element>();

const sweep = (card: HTMLElement, mode: Exclude<SelectionBlade, false>): void => {
    if (!canAnimate(card)) {
        return;
    }
    const [duration, endDelay] = mode === `opening` ? [OPENING_SWEEP_MS, OPENING_STILL_MS] : [SWEEP_MS, STILL_MS];
    const cycle =
        lessMotion() || document.documentElement.hasAttribute(REST_ATTRIBUTE)
            ? card.animate(null, { delay: duration + endDelay })
            : card.animate(ACROSS, { duration, endDelay, easing: `cubic-bezier(.15, .4, .3, 1)`, pseudoElement: `::before` });
    cycle.addEventListener(`finish`, () => {
        if (leaving.has(card) && !card.isConnected) {
            still(card);
            return;
        }
        sweep(card, mode);
    });
    running.set(card, cycle);
    modes.set(card, mode);
};

const still = (card: HTMLElement): void => {
    mounting.delete(card);
    leaving.delete(card);
    running.get(card)?.cancel();
    running.delete(card);
    modes.delete(card);
};

/** Sweeps the selected card's blade now rather than on its next round: the reader was just brought to it. */
export const sweepNow = (card: HTMLElement): void => {
    const mode = modes.get(card);
    if (mode !== undefined) {
        still(card);
        sweep(card, mode);
    }
};

/** Sweeps the blade across a card from the moment its value turns truthy (`"opening"` runs a tighter loop), until false. */
export const vSelectionBlade: Directive<HTMLElement, SelectionBlade> = {
    mounted: (card, { value }) => {
        if (value === `opening`) {
            sweep(card, value);
        } else if (value) {
            mounting.add(card);
            requestAnimationFrame(() => {
                if (mounting.delete(card)) {
                    sweep(card, true);
                }
            });
        }
    },
    updated: (card, { value, oldValue }) => {
        if (value === oldValue) {
            return;
        }
        still(card);
        if (value !== false) {
            sweep(card, value);
        }
    },
    beforeUnmount: (card) => {
        // Keep the opening blade sweeping while <Stage> holds the leaving board over the loading review page.
        if (modes.get(card) === `opening` && card.closest(`[${LEAVES}], [${LEFT}]`) !== null) {
            leaving.add(card);
            return;
        }
        still(card);
    },
};
