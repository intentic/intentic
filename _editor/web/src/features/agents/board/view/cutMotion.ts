import { canAnimate, FOLD_MS, lessMotion, slideFrom, stopSlide } from "@intentic/ui/motion";
import { fadeIn } from "./cardFade";
import { UNPINNED } from "./cutEdge";

// A CARD THE CORNER'S CUT TAKES OUT OR GIVES BACK IS SEEN GOING, AND WHAT STANDS UNDER IT CLOSES UP. The cut (cornerCut.ts)
// lays the lane out anew in one frame, as every fold here does (motion/fold.ts): what moves then plays from where it was
// drawn, on the fold's own duration and curve, so a routine's tray opening, the corner growing and a card giving way read
// as one move. Until 2026-12-24 the card was gone in one frame and the routines stood a card higher in the next. Only what
// a frame had drawn is played: a card that never fitted was never seen. Where the cards' foot moves, it travels over the
// cards it takes and gives back (cutEdge.ts); what is here is for the cut that leaves it standing.

// What stands under the lane's own cards: Finished's routines, and a tile board's "N earlier" row.
const BELOW = `[data-routines], [data-fit-tail]`;

// The cards fading out where they stood, already out of the column.
const going = new WeakMap<HTMLElement, Animation>();

export const isOut = (unit: HTMLElement): boolean => unit.style.display === `none` || going.has(unit);

/** How faint a card fading out has become. */
export const faintness = (unit: HTMLElement): number | undefined => (going.has(unit) ? Number(getComputedStyle(unit).opacity) || 0 : undefined);

/** Hands a card fading out to what moves it from here. */
export const handOver = (unit: HTMLElement): void => {
    going.get(unit)?.cancel();
    going.delete(unit);
};

/** Takes a card out at once. */
export const drop = (unit: HTMLElement): void => {
    handOver(unit);
    Object.assign(unit.style, UNPINNED, { display: `none` });
};

/** Puts a card that is out back in the column to be measured; `takeOut` or `giveBack` then says whether it stays. */
export const layBack = (unit: HTMLElement): void => {
    Object.assign(unit.style, UNPINNED, { display: `` });
};

/** Draws the cards that were out, one caught on its way from as faint as it had become. */
export const giveBack = (units: readonly HTMLElement[]): void => {
    for (const unit of units) {
        const run = going.get(unit);
        const from = run === undefined ? 0 : Number(getComputedStyle(unit).opacity) || 0;
        run?.cancel();
        going.delete(unit);
        fadeIn([unit], from);
    }
};

/** Takes cards drawn until now (or still fading) out of the column, fading where they stood. */
export const takeOut = (units: readonly HTMLElement[]): void => {
    // Every place read before any card leaves the column.
    const places = units.map((unit) =>
        !lessMotion() && canAnimate(unit) ? { top: unit.offsetTop, left: unit.offsetLeft, width: unit.offsetWidth } : undefined,
    );
    for (const [at, unit] of units.entries()) {
        const place = places[at];
        if (place === undefined) {
            drop(unit);
            continue;
        }
        Object.assign(unit.style, {
            position: `absolute`,
            top: `${place.top}px`,
            left: `${place.left}px`,
            width: `${place.width}px`,
            pointerEvents: `none`,
        });
        if (!going.has(unit)) {
            const run = unit.animate([{ opacity: 0 }], { duration: FOLD_MS / 2, easing: `ease-out`, fill: `forwards` });
            going.set(unit, run);
            run.finished.then(
                () => going.get(unit) === run && drop(unit),
                // Given back or dropped on the way, which has the card now.
                () => {},
            );
        }
    }
};

export const belowIn = (box: HTMLElement): HTMLElement[] => [...box.querySelectorAll<HTMLElement>(BELOW)];

/** Where what stands under the cards is drawn now, a slide it is on included; of `seen` alone. */
export const topsOf = (below: readonly HTMLElement[], seen: ReadonlySet<HTMLElement>): ReadonlyMap<HTMLElement, number> =>
    new Map(lessMotion() ? [] : below.filter((el) => seen.has(el) && canAnimate(el)).map((el) => [el, el.getBoundingClientRect().top]));

/** Slides each from where it was drawn to where it stands now. */
export const slideHome = (was: ReadonlyMap<HTMLElement, number>): void => {
    for (const el of was.keys()) {
        stopSlide(el);
    }
    const moves = [...was].map(([el, top]) => [el, top - el.getBoundingClientRect().top] as const);
    for (const [el, dy] of moves) {
        if (Math.abs(dy) >= 0.5) {
            slideFrom(el, dy);
        }
    }
};
