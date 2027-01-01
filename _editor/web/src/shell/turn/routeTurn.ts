import { within } from "@intentic/base/async";
import { canTurn, endTurn, turn, turnDone, type TurnOptions, withoutStage } from "@intentic/ui/motion";
import { nextTick, onScopeDispose } from "vue";
import { type RouteLocationNormalized, useRouter } from "vue-router";
import { viewLoader } from "../../components/asyncView";
import { onScreen } from "../../workbench/window/onScreen";
import { swipesBack } from "../edgeBack";

// A NAVIGATION THAT TURNS THE SCREEN (the kit's motion/turn.ts): held at its last guard, with the code of the page it opens
// fetched, until the browser has its picture of the screen being left. Which ones turn, and how, is each shell's to say
// (pageTurn.ts, phoneTurn.ts); a press answered by another address is one of them wherever it was made. One that puts another
// view on a stage is none of them: it lands at once, and the stage sees to the rest (the kit's motion/stage.ts).

// How long the navigation waits for the code of the page it opens, which has to be there for what travels to it. Past it the
// turn begins without, and holds the page being left over the one opened while its code comes (the kit's motion/arrival.ts):
// by then the press is to have been answered where it was made, on the rail or the index.
const CODE_WAIT_MS = 80;
// A way back asked for by a press on the page follows it at once; without one, it was the browser's own.
const PRESSED_MS = 700;

/** Where a navigation stands to the one before it in the reader's history; nothing for a new place. */
export type Popped = `back` | `forward` | undefined;

export interface RouteTurn extends TurnOptions {
    /** What the shell draws for the turn's own sake, there before the picture of the screen is taken. */
    readonly set?: () => void;
}

const codeOf = (to: RouteLocationNormalized): Promise<unknown> =>
    // a chunk that fails is the page's own to say, and to try again (asyncView.ts).
    Promise.all(to.matched.map(({ components }) => components?.[`default`] && viewLoader(components[`default`])?.())).catch(() => undefined);

const PLACE = `position`;
const placeIn = (state: unknown): number | undefined => {
    const place: unknown = typeof state === `object` && state !== null ? Reflect.get(state, PLACE) : undefined;
    return typeof place === `number` ? place : undefined;
};

/** Turns the screen at every navigation `turnOf` answers for, as long as the shell calling this is mounted. */
export const useRouteTurn = (turnOf: (to: RouteLocationNormalized, from: RouteLocationNormalized, popped: Popped) => RouteTurn | undefined): void => {
    const router = useRouter();
    let popped: Popped;
    // A swipe back that the browser drew itself has shown the page already.
    let isDrawnByBrowser = false;
    let place = placeIn(history.state);
    let pressedAt = 0;
    const onPress = (event: MouseEvent): void => {
        pressedAt = event.timeStamp;
    };
    const onPop = (event: PopStateEvent): void => {
        const next = placeIn(event.state);
        popped = next === undefined || place === undefined || next === place ? undefined : next < place ? `back` : `forward`;
        // Not every one of them says so: where the browser swipes back at all, a way back nobody pressed for is its own.
        isDrawnByBrowser = event.hasUAVisualTransition || (swipesBack() && event.timeStamp - pressedAt > PRESSED_MS);
    };

    const landing = (to: RouteLocationNormalized): Promise<void> =>
        new Promise((resolve) => {
            const stop = router.afterEach((landed) => {
                if (landed === to) {
                    stop();
                    resolve();
                }
            });
        });

    const offGuard = router.beforeResolve(async (to, from) => {
        const isDrawnAlready = isDrawnByBrowser;
        const way = turnOf(to, from, popped);
        [popped, isDrawnByBrowser] = [undefined, false];
        if (way === undefined) {
            // What a stage changes (<Stage>) is changed on it, in the very step that lands.
            if (isDrawnAlready) {
                void withoutStage(() => landing(to));
            }
            return true;
        }
        await within(codeOf(to), CODE_WAIT_MS, undefined);
        if (isDrawnAlready || !canTurn() || !onScreen.value) {
            return true;
        }
        // What the last one drew for itself is taken down with it.
        await turnDone();
        way.set?.();
        await nextTick();
        return new Promise<true>((go) => {
            void turn(() => {
                const landed = landing(to);
                go(true);
                return landed;
            }, way);
        });
    });
    const offLanding = router.afterEach(() => {
        place = placeIn(history.state);
    });
    globalThis.addEventListener(`popstate`, onPop, { capture: true });
    globalThis.addEventListener(`click`, onPress, { capture: true, passive: true });
    onScopeDispose(() => {
        offGuard();
        offLanding();
        globalThis.removeEventListener(`popstate`, onPop, { capture: true });
        globalThis.removeEventListener(`click`, onPress, { capture: true });
        endTurn();
    });
};
