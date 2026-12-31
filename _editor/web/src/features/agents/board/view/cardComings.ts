import { canAnimate, lessMotion } from "@intentic/ui/motion";
import { nextTick, type Ref, watch } from "vue";
import { fadesOf } from "./cardFade";

// A CARD ARRIVING OR LEAVING IS NEWS, AND A QUERY'S RESULTS ARE NOT. A card new to its lane scale-fades in and one that left
// it fades where it stood, laid over the cards closing ranks. Under a query every letter takes cards away and brings others,
// and each played that: the cards of the last letter hung over the first ones of this one for a quarter of a second, two
// animations and a layout forced for each of them (2026-12-27). What was asked is answered in one frame, and the next words
// find only its own cards there.
//
// Told as the card comes or goes and not as it was drawn: a card at rest is drawn once and left alone (LaneCards' `v-memo`),
// long before anybody types the word it does not hold. A group folding is no news either: its cards are the fold's to uncover
// and cover (<Fold>), and until 2026-12-31 their own fades were all the motion a fold had, so a group with no cards had none. So these are hooks, and the motion is the browser's own (WAAPI)
// rather than classes that Vue would lay the page out twice a card for.

const COMING = { duration: 250, easing: `cubic-bezier(0.2, 0, 0, 1)` };
const AWAY = { opacity: 0, transform: `scale(0.95)` };
// However it stands, which for a card flying to another lane is unseen already (laneMotion.ts).
const HERE = {};
// On a sheet a row fades in and no more: what lies on its piece of the stone is not to come away from it.
const UNSEEN = { opacity: 0 };
// Out of the column while it goes (AgentsView), and no card of the lane's any more to who reads them (cornerCut.unitsIn).
const LEAVING = `lane-leave-active`;

export interface CardComings {
    readonly enter: (el: Element, done: () => void) => void;
    readonly leave: (el: Element, done: () => void) => void;
}

const play = (el: Element, frames: Keyframe[], done: () => void): void => {
    if (lessMotion() || !(el instanceof HTMLElement) || !canAnimate(el)) {
        done();
        return;
    }
    const motion = el.animate(frames, COMING);
    // Called off (its card taken away meanwhile), it is as over as one that played.
    motion.addEventListener(`finish`, done);
    motion.addEventListener(`cancel`, done);
};

/** The hooks a card's transition calls, `quiet` while the lanes answer a query and in the render that ends it. */
export const cardComings = (quiet: () => boolean): CardComings => ({
    enter: (el, done) => {
        const [first, ...rest] = quiet() ? [] : fadesOf(el);
        if (first === undefined) {
            done();
            return;
        }
        const from = first === el ? AWAY : UNSEEN;
        rest.forEach((under) => play(under, [from, HERE], () => {}));
        play(first, [from, HERE], done);
    },
    leave: (el, done) => {
        if (quiet()) {
            done();
            return;
        }
        el.classList.add(LEAVING);
        play(el, [HERE, AWAY], done);
    },
});

/** Whether this is the render `source` turned in. */
export const useTurning = (source: () => unknown): (() => boolean) => {
    let turning = false;
    watch(
        source,
        () => {
            turning = true;
            void nextTick(() => {
                turning = false;
            });
        },
        { flush: `pre` },
    );
    return () => turning;
};

/** Whether the lanes answer a query, the render that takes the last one back included. */
export const useAnswering = (words: Readonly<Ref<string>>): (() => boolean) => {
    const turning = useTurning(() => words.value !== ``);
    return () => words.value !== `` || turning();
};
