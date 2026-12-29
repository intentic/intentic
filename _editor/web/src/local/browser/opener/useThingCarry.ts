import { onScopeDispose } from "vue";
import { holdPointer, type Point, type StripCarrier } from "../../../features/browsers/strip/stripCarry";
import { swallowClick } from "../../../lib/swallowClick";
import type { OpenThing } from "./openThings";

/* A THING DRAGGED OUT OF THE + (2026-12-27), as a tab is off the strip (split/useTabCarry.ts): over the page it is shown where
   it would stand, on either side of what is there, and let go it is opened there; let go on the strip it is a tab. The panel it
   came from is put away as it sets out, since it hangs over the very page the reader aims at. */

// Far enough that a click with a shaky hand still opens it.
const SETS_OUT_PX = 6;

export interface ThingCarryOptions {
    /** The bar the + is on, which outlives the panel and holds the pointer from then on. */
    readonly bar: () => HTMLElement | null | undefined;
    readonly carrier: StripCarrier<OpenThing>;
    /** It is on its way. */
    readonly setsOut: () => void;
    /** Let go on the bar. */
    readonly onBar: (thing: OpenThing) => void;
}

interface Held {
    readonly thing: OpenThing;
    readonly pressed: Point;
    isOut: boolean;
}

const isIn = ({ x, y }: Point, element: HTMLElement | null | undefined): boolean => {
    const box = element?.getBoundingClientRect();
    return box !== undefined && x >= box.left && x <= box.right && y >= box.top && y <= box.bottom;
};

/** Bound on what can be carried. Mouse and pen only: a touch on the list scrolls it. */
export const useThingCarry = ({ bar, carrier, setsOut, onBar }: ThingCarryOptions): ((event: PointerEvent, thing: OpenThing) => void) => {
    let held: Held | undefined;

    const stop = (): Held | undefined => {
        const was = held;
        held = undefined;
        window.removeEventListener(`pointermove`, onMove);
        window.removeEventListener(`pointerup`, onUp);
        window.removeEventListener(`pointercancel`, onLost);
        window.removeEventListener(`keydown`, onKey, true);
        return was;
    };
    function onMove(event: PointerEvent): void {
        if (held === undefined) {
            return;
        }
        // The button is up and its release was never seen (the platform ate it).
        if ((event.buttons & 1) === 0) {
            onLost();
            return;
        }
        const at = { x: event.clientX, y: event.clientY };
        if (!held.isOut) {
            if (Math.hypot(at.x - held.pressed.x, at.y - held.pressed.y) < SETS_OUT_PX) {
                return;
            }
            held.isOut = true;
            holdPointer(bar(), event);
            setsOut();
        }
        carrier.over(held.thing, at);
    }
    function onUp(event: PointerEvent): void {
        const was = stop();
        if (was?.isOut !== true) {
            return;
        }
        swallowClick();
        const at = { x: event.clientX, y: event.clientY };
        if (isIn(at, bar())) {
            carrier.back();
            onBar(was.thing);
        } else {
            carrier.drop(was.thing, at);
        }
    }
    // Nothing came of it: Escape, or a pointer the system took away.
    function onLost(): void {
        if (stop()?.isOut === true) {
            carrier.back();
        }
    }
    function onKey(event: KeyboardEvent): void {
        if (event.key === `Escape` && held?.isOut === true) {
            event.preventDefault();
            event.stopPropagation();
            onLost();
        }
    }
    onScopeDispose(onLost);

    return (event, thing) => {
        if (event.button !== 0 || event.pointerType === `touch`) {
            return;
        }
        stop();
        held = { thing, pressed: { x: event.clientX, y: event.clientY }, isOut: false };
        window.addEventListener(`pointermove`, onMove);
        window.addEventListener(`pointerup`, onUp);
        window.addEventListener(`pointercancel`, onLost);
        window.addEventListener(`keydown`, onKey, true);
    };
};
