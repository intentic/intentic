import { shallowRef } from "vue";
import type { LocalBrowserAct } from "../../../app/environments/localHost";
import type { StripCarrier } from "../../../features/browsers/strip/stripCarry";
import type { StripTab } from "../../../features/browsers/stripTab";
import { isOutside, type Landing } from "./splitLayout";

/* A TAB DRAGGED OFF THE STRIP (2026-12-26). Over the page it is shown where it would stand beside what is there, and let go it
   does; past the window's edge it goes to whichever window or monitor is there, or to a new one. Anywhere else it stays
   where it was, and on the strip it has never left. No window follows the pointer: until then one did, and left a tab behind
   that switched nothing. */

export interface Carried {
    readonly tab: StripTab;
    readonly x: number;
    readonly y: number;
}

/** `landing` is where what is `carried` now is shown to land. */
export const useTabCarry = (landing: () => Landing | undefined, act: (asked: LocalBrowserAct) => void) => {
    const carried = shallowRef<Carried>();
    const carrier: StripCarrier<StripTab> = {
        over: (tab, { x, y }) => (carried.value = { tab, x, y }),
        back: () => (carried.value = undefined),
        drop: ({ id }, { x, y }) => {
            const lands = landing();
            const at = { x, y, viewport: window.innerWidth };
            carried.value = undefined;
            if (lands !== undefined) {
                act({ do: `beside`, id: Number(id), by: lands.by, side: lands.side });
            } else if (isOutside({ ...at, tall: window.innerHeight })) {
                act({ do: `toWindow`, id: Number(id), at });
            }
        },
    };
    return { carried, carrier };
};
