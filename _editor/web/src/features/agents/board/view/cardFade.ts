import { canAnimate, FOLD_EASE, lessMotion, REVEAL_MS } from "@intentic/ui/motion";

/** A card given back after it was taken out fades in where it stands, from `from`, rather than appearing in one frame. */
export const fadeIn = (units: readonly HTMLElement[], from = 0): void => {
    if (units.length === 0 || lessMotion()) {
        return;
    }
    for (const unit of units) {
        if (canAnimate(unit)) {
            unit.animate([{ opacity: from }, { opacity: 1 }], { duration: REVEAL_MS, easing: FOLD_EASE });
        }
    }
};
