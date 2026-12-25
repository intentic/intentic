import { nextTick, onScopeDispose, ref, watch } from "vue";
import { nativeTakesBack, tellNative } from "../../app/environments/nativeApp";
import { afterPaint } from "../afterPaint";
import { firstScreen } from "./firstScreenDrawn";

// WHEN THE SCREEN A ROUTE LED TO IS DRAWN, said to the Android app, which holds a cover over the page, with a mark that it
// loads, until then. A route lands before there is anything to see of it: the first one before the shell around it has
// come (firstScreenDrawn.ts), any other before its view's code has. The cover used to come down on the route alone, and
// showed an empty screen for as long as either took.

// Views on screen that draw nothing while their code is on its way (components/asyncView.ts).
// allow(module-state): counted across the one page
const coming = ref(0);
// allow(module-state): the last route's, so one left before it was drawn says nothing
let route = 0;

/** A view that draws nothing while `waiting`: its screen is not drawn until it lands, fails or goes. */
export const heldFromDrawn = (waiting: () => boolean): void => {
    if (!nativeTakesBack()) {
        return;
    }
    let held = false;
    const hold = (now: boolean): void => {
        if (now !== held) {
            held = now;
            coming.value += now ? 1 : -1;
        }
    };
    watch(waiting, hold, { immediate: true, flush: `sync` });
    onScopeDispose(() => hold(false));
};

const allLanded = (): Promise<void> =>
    new Promise((resolve) => {
        const stop = watch(
            coming,
            (left) => {
                if (left === 0) {
                    resolve();
                    void nextTick(() => stop());
                }
            },
            { immediate: true, flush: `sync` },
        );
    });

/** Tells the app once the route just landed on is on screen; nothing for one left before that. */
export const tellWhenDrawn = async (): Promise<void> => {
    route += 1;
    const mine = route;
    await firstScreen;
    await nextTick();
    do {
        await allLanded();
        // A view that landed may hold another, mounted with this paint.
        await afterPaint();
    } while (coming.value > 0);
    if (mine === route) {
        tellNative({ kind: `drawn` });
    }
};
