import { shallowRef } from "vue";
import type { LocalBrowserAct, LocalBrowserSide } from "../../../app/environments/localHost";
import type { LocalBrowserPointer } from "../../../app/environments/localHost/localBrowserHost";
import type { StripCarrier } from "../../../features/browsers/strip/stripCarry";
import type { StripTab } from "../../../features/browsers/stripTab";
import { throttleTrailing } from "../../../lib/throttleTrailing";
import type { OpenFace } from "../opener/openThings";
import { isOutside, type Landing } from "./splitLayout";

/* A TAB DRAGGED OFF THE STRIP (2026-12-26). Over the page it is shown where it would stand beside what is there, and let go it
   does; past the window's edge it goes to whichever window or monitor is there, whose strip shows it meanwhile (the app tells
   that one, since nothing here is drawn out there), or to a new one. Anywhere else it stays
   where it was, and on the strip it has never left: held there over another tab it is shown to come beside that, on the strip
   and, where one of the two is in front, over the page. No window follows the pointer: until then one did, and left a tab
   behind that switched nothing. What is dragged out of the + (opener/useOpening.ts) is shown the same way. */

export interface Carried {
    /** The tab it is; none for what is not open yet. */
    readonly id: number | undefined;
    readonly face: OpenFace;
    readonly x: number;
    readonly y: number;
}

/** Tab `id`, held over tab `by` on the strip, and the side of it it would come to. */
export interface Joining {
    readonly id: number;
    readonly face: OpenFace;
    readonly by: number;
    readonly byFace: OpenFace;
    readonly side: LocalBrowserSide;
}

// As often as the strip it is over is told of it: a hand goes from one window to the next no faster than that shows.
const TELLS_MS = 50;

/** `landing` is where what is `carried` now is shown to land. */
export const useTabCarry = (landing: () => Landing | undefined, act: (asked: LocalBrowserAct) => void) => {
    const carried = shallowRef<Carried>();
    const joining = shallowRef<Joining>();
    const pointerAt = ({ x, y }: { readonly x: number; readonly y: number }): LocalBrowserPointer => ({ x, y, viewport: window.innerWidth });
    const isPast = (at: LocalBrowserPointer): boolean => isOutside({ ...at, tall: window.innerHeight });
    // The tab the app was told is past the edge.
    let past: number | undefined;
    const tell = throttleTrailing(() => {
        const at = carried.value === undefined ? undefined : pointerAt(carried.value);
        const id = carried.value?.id;
        if (id !== undefined && at !== undefined && isPast(at)) {
            past = id;
            act({ do: `carry`, id, at });
        } else if (past !== undefined) {
            act({ do: `carry`, id: past });
            past = undefined;
        }
    }, TELLS_MS);
    const carrier: StripCarrier<StripTab> = {
        over: (tab, { x, y }) => {
            carried.value = { id: Number(tab.id), face: tab, x, y };
            tell();
        },
        back: () => {
            carried.value = undefined;
            tell();
        },
        joins: (tab, by, side) => (joining.value = { id: Number(tab.id), face: tab, by: Number(by.id), byFace: by, side }),
        apart: () => (joining.value = undefined),
        drop: ({ id }, { x, y }) => {
            const lands = landing();
            const at = pointerAt({ x, y });
            carried.value = undefined;
            if (lands === undefined && isPast(at)) {
                // Which ends its being shown there as well.
                past = undefined;
                act({ do: `toWindow`, id: Number(id), at });
                return;
            }
            tell();
            if (lands !== undefined) {
                act({ do: `beside`, id: Number(id), by: lands.by, side: lands.side });
            }
        },
    };
    return { carried, joining, carrier };
};
