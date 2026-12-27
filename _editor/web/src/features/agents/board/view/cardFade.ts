import { canAnimate, FOLD_EASE, lessMotion, REVEAL_MS } from "@intentic/ui/motion";

/**
 * What of a card fades as it comes: the card, or on a sheet (styles.css `.sheet-row`) what lies on its piece of the stone.
 * The piece itself is there from the first frame, or the sheet has a hole in it where the card is going to be.
 */
export const fadesOf = (unit: Element): readonly Element[] => (unit.classList.contains(`sheet-row`) ? [...unit.children] : [unit]);

/** A card given back after it was taken out fades in where it stands, from `from`, rather than appearing in one frame. */
export const fadeIn = (units: readonly HTMLElement[], from = 0): void => {
    if (units.length === 0 || lessMotion()) {
        return;
    }
    for (const unit of units.flatMap(fadesOf)) {
        if (canAnimate(unit)) {
            unit.animate([{ opacity: from }, { opacity: 1 }], { duration: REVEAL_MS, easing: FOLD_EASE });
        }
    }
};
