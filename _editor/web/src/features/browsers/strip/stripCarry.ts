import { onScopeDispose, readonly, ref, type Ref } from "vue";
import { slotAt } from "../../../components/sortable/sortableDrag";
import { swallowClick } from "../../../lib/swallowClick";

/* A TAB UNDER THE POINTER: along its run to another place, and, where the strip has somewhere to put it (`carrier`), off the
   strip altogether, into a window of its own that follows the pointer until it is let go; over the strip again before that,
   it is a tab among the others once more. Used for the tabs (LiveTabStrip.vue) and for what else a strip lets out of it (the
   sandboxes on Intentic Browser's, local/browser/places). This holds the hand; what moves is drawn by whoever asks. */

export interface Point {
    readonly x: number;
    readonly y: number;
}

/** What takes a thing off the strip and brings it back. */
export interface StripCarrier {
    /** It left the strip, the pointer `at` this place of the page, and holds its window at `grip` from the corner. */
    readonly lift: (id: string, at: Point, grip: Point) => void;
    /** `over`: over the strip again. */
    readonly move: (at: Point, over: boolean) => void;
    /** Let go: off the strip, or on it, at place `to` of its run where it has one. */
    readonly drop: (landed: { readonly to: number | undefined } | undefined) => void;
    readonly cancel: () => void;
}

// Far enough that a click with a shaky hand still picks the tab, as every drag in the app.
const DRAG_THRESHOLD_PX = 5;
// How far past the strip's edge a tab goes before it is off it, and how near it comes back: apart, or a hand on the edge
// would have the window come and go.
const LEAVES_PX = 22;
const RETURNS_PX = 6;
// How far past the window's side the same is: the strip ends there, and the reader's other screen begins.
const LEAVES_SIDE_PX = 40;

export interface Bounds {
    readonly left: number;
    readonly right: number;
    readonly top: number;
    readonly bottom: number;
}

/** Whether a pointer at `at` holds what it carries off the strip, which it `was` before. Pure. */
export const isOffStrip = (at: Point, strip: Bounds, was: boolean): boolean => {
    const slack = was ? RETURNS_PX : LEAVES_PX;
    const side = was ? 0 : LEAVES_SIDE_PX;
    return at.y < strip.top - slack || at.y > strip.bottom + slack || at.x < strip.left - side || at.x > strip.right + side;
};

/** How far the thing at `index` of a run stands aside for one `width` wide carried from `from` to `to`. Pure. */
export const stepsAside = (index: number, from: number, to: number, width: number): number => {
    if (from < to && index > from && index <= to) {
        return -width;
    }
    return to < from && index >= to && index < from ? width : 0;
};

interface Run {
    readonly ids: readonly string[];
    readonly middles: readonly number[];
    readonly width: number;
    readonly from: number;
    // Its own left edge as it stands on the strip, in the page's pixels.
    readonly left: number;
}

interface Held {
    readonly id: string;
    readonly pressed: Point;
    // Where on the tab it was taken hold of.
    readonly grab: Point;
    at: Point;
    // It has travelled: a drag, no longer a press.
    run?: Run;
    to: number;
    // A window of its own follows the pointer; `over`: hidden, the strip having it again.
    out?: { over: boolean };
}

export interface StripCarryOptions {
    /** What the things stand in, and holds the pointer while one is carried. */
    readonly strip: () => HTMLElement | null | undefined;
    /** The whole bar that is part of, where its edges are the ones to leave: beside the last tab is still on it. */
    readonly bar?: () => HTMLElement | null | undefined;
    readonly elementOf: (id: string) => HTMLElement | null | undefined;
    /** The things it trades places with, itself among them, left to right; itself alone where it trades with none. */
    readonly runOf: (id: string) => readonly string[];
    /** Whether it can leave the strip; it never does without a carrier. */
    readonly leaves?: (id: string) => boolean;
    readonly carrier?: () => StripCarrier | undefined;
    readonly moved: (id: string, to: number) => void;
}

export interface StripCarry {
    /** Bound on what can be carried. Mouse and pen only: a touch on the strip scrolls it. */
    readonly press: (event: PointerEvent, id: string) => void;
    /** How far it is drawn from its own place now. */
    readonly shiftOf: (id: string | undefined) => number;
    /** Riding along the strip under the pointer. */
    readonly carrying: (id: string) => boolean;
    /** Anything is, which is when the rest step aside. */
    readonly busy: () => boolean;
    /** The one in a window under the pointer, off the strip. */
    readonly lifted: Readonly<Ref<string | undefined>>;
}

// The pointer's from here on, wherever it goes: over a page laid beside the strip too, which would hear it otherwise. One
// let go of meanwhile is nobody's to hold.
const hold = (strip: HTMLElement | null | undefined, { pointerId }: PointerEvent): void => {
    try {
        strip?.setPointerCapture(pointerId);
    } catch {
        // The release itself is on its way.
    }
};

export function useStripCarry(options: StripCarryOptions): StripCarry {
    const held = ref<Held>();
    const lifted = ref<string>();

    const measured = (id: string): Run | undefined => {
        const ids = options.runOf(id);
        const elements = ids.map(options.elementOf);
        const from = ids.indexOf(id);
        const own = elements[from];
        if (own === null || own === undefined || elements.some((element) => element === null || element === undefined)) {
            return undefined;
        }
        return {
            ids,
            from,
            width: own.offsetWidth,
            // Without the way it is drawn from its place by this very drag.
            left: own.getBoundingClientRect().left - shiftOf(id),
            middles: elements.map((element) => (element === null || element === undefined ? 0 : element.offsetLeft + element.offsetWidth / 2)),
        };
    };

    const mayLeave = (id: string): StripCarrier | undefined => (options.leaves?.(id) === false ? undefined : options.carrier?.());
    const dxOf = (now: Held): number => (now.run === undefined ? 0 : now.at.x - now.grab.x - now.run.left);

    // Off the strip, on it again, or still where it was: what the carrier is told of this move.
    const settle = (now: Held): void => {
        const strip = (options.bar?.() ?? options.strip())?.getBoundingClientRect();
        const carrier = mayLeave(now.id);
        if (strip === undefined || (carrier === undefined && now.out === undefined)) {
            return;
        }
        const bounds = { left: Math.max(0, strip.left), right: Math.min(window.innerWidth, strip.right), top: strip.top, bottom: strip.bottom };
        const off = isOffStrip(now.at, bounds, now.out !== undefined && !now.out.over);
        if (now.out === undefined) {
            if (off && carrier !== undefined) {
                now.out = { over: false };
                carrier.lift(now.id, now.at, now.grab);
            }
        } else {
            if (now.out.over && !off && now.run !== undefined) {
                // As the strip is drawn now, which was one tab short of what it was measured at.
                now.run = measured(now.id) ?? now.run;
            }
            now.out.over = !off;
            options.carrier?.()?.move(now.at, now.out.over);
        }
        lifted.value = now.out !== undefined && !now.out.over ? now.id : undefined;
    };

    const onMove = (event: PointerEvent): void => {
        const now = held.value;
        if (now === undefined) {
            return;
        }
        now.at = { x: event.clientX, y: event.clientY };
        if (now.run === undefined) {
            const along = Math.abs(now.at.x - now.pressed.x);
            const away = Math.abs(now.at.y - now.pressed.y);
            // Straight off the strip is a drag too where that leads somewhere; elsewhere only along it is one.
            const travelled = mayLeave(now.id) === undefined ? along : Math.max(along, away);
            const run = travelled < DRAG_THRESHOLD_PX ? undefined : measured(now.id);
            if (run === undefined || (run.ids.length < 2 && mayLeave(now.id) === undefined)) {
                return;
            }
            now.run = run;
            now.to = run.from;
            hold(options.strip(), event);
        }
        settle(now);
        now.to = slotAt((now.run.middles[now.run.from] ?? 0) + dxOf(now), now.run.middles);
    };

    const stop = (): Held | undefined => {
        const was = held.value;
        window.removeEventListener(`pointermove`, onMove);
        window.removeEventListener(`pointerup`, onUp);
        window.removeEventListener(`pointercancel`, onLost);
        window.removeEventListener(`keydown`, onKey, true);
        held.value = undefined;
        lifted.value = undefined;
        return was;
    };

    function onUp(): void {
        const was = stop();
        if (was?.run === undefined) {
            return;
        }
        // The release lands as a click on the tab it was pressed on, which would pick it: the drag was the gesture.
        swallowClick();
        if (was.out !== undefined) {
            options.carrier?.()?.drop(was.out.over ? { to: was.run.ids.length > 1 ? was.to : undefined } : undefined);
        } else if (was.to !== was.run.from) {
            options.moved(was.id, was.to);
        }
    }

    // Back where it was: Escape, or a pointer the system took away.
    function onLost(): void {
        if (stop()?.out !== undefined) {
            options.carrier?.()?.cancel();
        }
    }

    function onKey(event: KeyboardEvent): void {
        if (event.key === `Escape` && held.value?.run !== undefined) {
            event.preventDefault();
            event.stopPropagation();
            onLost();
        }
    }

    const press = (event: PointerEvent, id: string): void => {
        if (event.button !== 0 || event.pointerType === `touch`) {
            return;
        }
        const own = options.elementOf(id)?.getBoundingClientRect();
        const pressed = { x: event.clientX, y: event.clientY };
        held.value = {
            id,
            pressed,
            at: pressed,
            grab: { x: pressed.x - (own?.left ?? pressed.x), y: pressed.y - (own?.top ?? pressed.y) },
            to: 0,
        };
        window.addEventListener(`pointermove`, onMove);
        window.addEventListener(`pointerup`, onUp);
        window.addEventListener(`pointercancel`, onLost);
        window.addEventListener(`keydown`, onKey, true);
    };
    onScopeDispose(onLost);

    // Whether what is held rides the strip now: not while a window of its own has it.
    const riding = (): Held | undefined => (held.value?.run === undefined || lifted.value !== undefined ? undefined : held.value);
    const shiftOf = (id: string | undefined): number => {
        const now = riding();
        if (now?.run === undefined || id === undefined) {
            return 0;
        }
        if (id === now.id) {
            return dxOf(now);
        }
        const at = now.run.ids.indexOf(id);
        return at < 0 ? 0 : stepsAside(at, now.run.from, now.to, now.run.width);
    };

    return {
        press,
        shiftOf,
        carrying: (id) => riding()?.id === id,
        busy: () => riding() !== undefined,
        lifted: readonly(lifted),
    };
}
