import { onScopeDispose, readonly, ref, type Ref } from "vue";
import { swallowClick } from "../../../lib/swallowClick";

/* A TAB UNDER THE POINTER: along its run to another place, taking along whatever stands on the strip as one with it, and, where
   the strip has somewhere to put it (`carrier`), off the strip, by itself. It has not left its place then: what it would do
   there is for the carrier to show, and over the strip again it is carried along it once more. This holds the hand; what
   moves is drawn by whoever asks (LiveTabStrip.vue). */

export interface Point {
    readonly x: number;
    readonly y: number;
}

/** What has a thing while it is off the strip. */
export interface StripCarrier<Thing> {
    /** The pointer has it `at` this place of the page. */
    readonly over: (thing: Thing, at: Point) => void;
    /** It is over the strip again, or let be: nothing came of it. */
    readonly back: () => void;
    readonly drop: (thing: Thing, at: Point) => void;
}

// Far enough that a click with a shaky hand still picks the tab, as every drag in the app.
const DRAG_THRESHOLD_PX = 5;
// How far past the strip's edge a tab goes before it is off it, and how near it comes back: apart, or a hand on the edge
// would have it come and go.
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
const stepsAside = (index: number, from: number, to: number, width: number): number => {
    if (from < to && index > from && index <= to) {
        return -width;
    }
    return to < from && index >= to && index < from ? width : 0;
};

/** What a thing trades places with on the strip, itself among them. */
export interface Run {
    readonly ids: readonly string[];
    readonly middles: readonly number[];
    readonly width: number;
    readonly from: number;
    // Its own left edge as it stands on the strip, in the page's pixels.
    readonly left: number;
}

/** The place in its run of one drawn `dx` from its own: past each other whose middle the edge it goes with has reached, so one as
 *  wide as three gets to the end of a strip as one tab does. Pure. */
export const slotOnceAt = ({ middles, from, width }: Pick<Run, `middles` | `from` | `width`>, dx: number): number => {
    const left = (middles[from] ?? 0) - width / 2 + dx;
    return dx < 0
        ? middles.filter((middle, at) => at < from && middle <= left).length
        : from + middles.filter((middle, at) => at > from && middle < left + width).length;
};

interface Held {
    readonly id: string;
    // What stands on the strip as one with it, by a name of its own.
    readonly unit: string;
    readonly pressed: Point;
    // How far from that one's left edge it was taken hold of.
    readonly grab: number;
    at: Point;
    // It has travelled: a drag, no longer a press.
    run?: Run;
    to: number;
    isOff: boolean;
}

/** Where a thing stands along the strip. */
export interface StripBox {
    /** In the page's pixels. */
    readonly left: number;
    /** From the start of what the strip scrolls. */
    readonly offset: number;
    readonly width: number;
}

export interface StripCarryOptions {
    /** What the things stand in, and holds the pointer while one is carried. */
    readonly strip: () => HTMLElement | null | undefined;
    /** The whole bar that is part of, where its edges are the ones to leave: beside the last tab is still on it. */
    readonly bar?: () => HTMLElement | null | undefined;
    /** Of what stands there as one, by its name. */
    readonly boxOf: (unit: string) => StripBox | undefined;
    /** What `id` stands there as one with. */
    readonly unitOf: (id: string) => string;
    /** What that trades places with, itself among them, left to right; itself alone where it trades with none. */
    readonly runOf: (unit: string) => readonly string[];
    readonly carrier?: () => StripCarrier<string> | undefined;
    /** It was let go at `to`, a place among its run. */
    readonly moved: (unit: string, to: number) => void;
}

export interface StripCarry {
    /** Bound on what can be carried. Mouse and pen only: a touch on the strip scrolls it. */
    readonly press: (event: PointerEvent, id: string) => void;
    /** How far it is drawn from its own place now, with all it is one with. */
    readonly shiftOf: (id: string | undefined) => number;
    /** Riding along the strip under the pointer, itself or what it is one with. */
    readonly carrying: (id: string) => boolean;
    /** Anything is, which is when the rest step aside. */
    readonly busy: () => boolean;
    /** The one off the strip. */
    readonly lifted: Readonly<Ref<string | undefined>>;
}

// The pointer's from here on, wherever it goes: over a page laid beside the strip too, which would hear it otherwise. One
// let go of meanwhile is nobody's to hold.
export const holdPointer = (holder: HTMLElement | null | undefined, { pointerId }: PointerEvent): void => {
    try {
        holder?.setPointerCapture(pointerId);
    } catch {
        // The release itself is on its way.
    }
};

export function useStripCarry(options: StripCarryOptions): StripCarry {
    const held = ref<Held>();
    const lifted = ref<string>();

    const measured = (unit: string): Run | undefined => {
        const ids = options.runOf(unit);
        const boxes = ids.map(options.boxOf);
        const from = ids.indexOf(unit);
        const own = boxes[from];
        if (own === undefined || boxes.includes(undefined)) {
            return undefined;
        }
        return {
            ids,
            from,
            width: own.width,
            left: own.left,
            middles: boxes.map((box) => (box === undefined ? 0 : box.offset + box.width / 2)),
        };
    };

    const dxOf = (now: Held): number => (now.run === undefined ? 0 : now.at.x - now.grab - now.run.left);

    // Off the strip, on it again, or still where it was: what the carrier is told of this move.
    const settle = (now: Held): void => {
        const strip = (options.bar?.() ?? options.strip())?.getBoundingClientRect();
        const carrier = options.carrier?.();
        if (strip === undefined || carrier === undefined) {
            return;
        }
        const bounds = { left: Math.max(0, strip.left), right: Math.min(window.innerWidth, strip.right), top: strip.top, bottom: strip.bottom };
        const was = now.isOff;
        now.isOff = isOffStrip(now.at, bounds, was);
        lifted.value = now.isOff ? now.id : undefined;
        if (now.isOff) {
            carrier.over(now.id, now.at);
        } else if (was) {
            carrier.back();
        }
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
            const leaves = options.carrier?.() !== undefined;
            const travelled = leaves ? Math.max(along, away) : along;
            const run = travelled < DRAG_THRESHOLD_PX ? undefined : measured(now.unit);
            if (run === undefined || (run.ids.length < 2 && !leaves)) {
                return;
            }
            now.run = run;
            now.to = run.from;
            holdPointer(options.strip(), event);
        }
        settle(now);
        now.to = slotOnceAt(now.run, dxOf(now));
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
        if (was.isOff) {
            options.carrier?.()?.drop(was.id, was.at);
        } else if (was.to !== was.run.from) {
            options.moved(was.unit, was.to);
        }
    }

    // Back where it was: Escape, or a pointer the system took away.
    function onLost(): void {
        if (stop()?.isOff === true) {
            options.carrier?.()?.back();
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
        const unit = options.unitOf(id);
        const pressed = { x: event.clientX, y: event.clientY };
        held.value = {
            id,
            unit,
            pressed,
            at: pressed,
            grab: pressed.x - (options.boxOf(unit)?.left ?? pressed.x),
            to: 0,
            isOff: false,
        };
        window.addEventListener(`pointermove`, onMove);
        window.addEventListener(`pointerup`, onUp);
        window.addEventListener(`pointercancel`, onLost);
        window.addEventListener(`keydown`, onKey, true);
    };
    onScopeDispose(onLost);

    // What is held rides the strip, but for while it is off it.
    const riding = (): Held | undefined => (held.value?.run === undefined || lifted.value !== undefined ? undefined : held.value);
    const shiftOf = (id: string | undefined): number => {
        const now = riding();
        if (now?.run === undefined || id === undefined) {
            return 0;
        }
        const unit = options.unitOf(id);
        if (unit === now.unit) {
            return dxOf(now);
        }
        const at = now.run.ids.indexOf(unit);
        return at < 0 ? 0 : stepsAside(at, now.run.from, now.to, now.run.width);
    };

    return {
        press,
        shiftOf,
        carrying: (id) => riding() !== undefined && riding()?.unit === options.unitOf(id),
        busy: () => riding() !== undefined,
        lifted: readonly(lifted),
    };
}
