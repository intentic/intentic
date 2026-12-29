import { computed, onScopeDispose, readonly, ref, type Ref, shallowRef } from "vue";
import { swallowClick } from "../../../lib/swallowClick";
import { type CarriedBox, type NextTo, type Place, reachOnStrip, shiftsFor, standingWith, type Stood } from "./stripPlace";

/* A TAB UNDER THE POINTER: along its run to another place, out of the ones it stands as one with, or onto another to stand as
   one with that (stripPlace.ts), and, where the strip has somewhere to put it (`carrier`), off the strip. It has not left its
   place then: what it would do there is for the carrier to show, and over the strip again it is carried along it once more.
   What is pressed is what moves (2026-12-27): one tab of a few that stand as one comes out of them by itself, and the seam
   between them is what all of them are moved by. Until then either took the others along, and none could be pulled out.
   A tab only passed over is gone past, and one RESTED ON is joined, so a tab on its way to another place joins nothing.
   This holds the hand; what moves is drawn by whoever asks (LiveTabStrip.vue). */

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
    /** On the strip still, it is shown to come next to another as one with it. */
    readonly joins?: ((thing: Thing, by: Thing, side: NextTo[`side`]) => void) | undefined;
    /** It is shown to come next to none any more. Of no thing, since that may be gone by then. */
    readonly apart?: (() => void) | undefined;
}

// Far enough that a click with a shaky hand still picks the tab, as every drag in the app.
const DRAG_THRESHOLD_PX = 5;
// And no further than this at any time, let go where it was, it was a click all the same: a hand in a hurry moves as it presses.
const SHAKES_PX = 24;
// How far past the strip's edge a tab goes before it is off it, and how near it comes back: apart, or a hand on the edge
// would have it come and go.
const LEAVES_PX = 22;
const RETURNS_PX = 6;
// How far past the window's side the same is: the strip ends there, and the reader's other screen begins.
const LEAVES_SIDE_PX = 40;
// A pointer that goes no further than this for this long rests: a hand that aims slows down to it, and one in passing never does.
const REST_PX = 12;
const REST_MS = 140;
// How long what was let go is drawn where it goes, for the strip to be told that it is there.
const LET_GO_MS = 400;
// Held this near an end of a strip with more on it than is in sight, the rest comes by, this fast at the end itself.
const NEAR_END_PX = 40;
const SCROLLS_PX_PER_MS = 0.9;
// What the strip leaves free after its last one.
const END_PX = 8;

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

interface Carried {
    readonly box: CarriedBox;
    readonly others: readonly Stood[];
}

interface Held {
    readonly id: string;
    // With all that stands as one with it.
    readonly whole: boolean;
    readonly pressed: Point;
    readonly at: Point;
    // The furthest it has been from where it was pressed.
    readonly went: number;
    // Along the strip, which may scroll under it: what it was pressed at, and where the pointer is.
    readonly grip: number;
    readonly along: number;
    // It has travelled: a drag, no longer a press.
    readonly carried?: Carried;
    readonly isOff: boolean;
}

// Where it stands on the strip, and where it goes let go now.
interface Stands {
    readonly place: Place;
    readonly thrown: Place;
}

/** Where a thing stands along the strip, from the start of what that scrolls. */
export interface StripBox {
    readonly offset: number;
    readonly width: number;
}

export interface StripCarryOptions {
    /** What the things stand in, and holds the pointer while one is carried. */
    readonly strip: () => HTMLElement | null | undefined;
    /** The whole bar that is part of, where its edges are the ones to leave: beside the last tab is still on it. */
    readonly bar?: () => HTMLElement | null | undefined;
    readonly boxOf: (id: string) => StripBox | undefined;
    /** Everything on the strip, left to right, and what each stands there as one with. */
    readonly standing: () => readonly { readonly id: string; readonly unit: string }[];
    /** What `id` trades places with, itself among them, moved with all it is one with or `alone`; nothing for what stays where
     *  it is. */
    readonly runOf: (id: string, alone: boolean) => readonly string[];
    /** Whether `id` could stand as one with `by`. */
    readonly joins?: (id: string, by: string) => boolean;
    readonly carrier?: () => StripCarrier<string> | undefined;
    /** It, or with `whole` all it is one with, was let go after `to` of the others of its run. */
    readonly moved: (id: string, to: number) => void;
    /** The same of one that was pulled out of what it stood with. */
    readonly parted?: (id: string, to: number) => void;
    /** It was let go next to `by`: one it stood with already, or one it is to stand with. */
    readonly joined?: (id: string, nextTo: NextTo) => void;
    /** It was pressed by a hand that shook. The click itself never comes, since it was carried. */
    readonly pressed?: (id: string, whole: boolean) => void;
}

export interface StripCarry {
    /** Bound on what can be carried, `whole` with all it is one with. Mouse and pen only: a touch on the strip scrolls it. */
    readonly press: (event: PointerEvent, id: string, whole?: boolean) => void;
    /** How far it is drawn from its own place now. */
    readonly shiftOf: (id: string) => number;
    /** Where on the strip `ids` are drawn now, from the first to the last; none while nothing is carried along it. */
    readonly spanOf: (ids: readonly string[]) => { readonly left: number; readonly width: number } | undefined;
    /** Riding along the strip under the pointer. */
    readonly carrying: (id: string) => boolean;
    /** Not where the pointer has it, but in the place it is to have: next to the one it is on, or let go. */
    readonly docked: () => boolean;
    /** It stands as one, for now, with what has come onto it, or with what it has come onto. */
    readonly joining: (id: string) => boolean;
    /** Anything is carried along the strip, which is when the rest step aside. */
    readonly busy: () => boolean;
    /** The strip as it is with what is carried where it is; as it stands, while nothing is. */
    readonly standing: () => readonly { readonly id: string; readonly unit: string }[];
    /** The strip is as what was let go left it. */
    readonly settled: () => void;
    /** Under what is carried the strip is another: some came or went, or are of another width. What is gone is let go of. */
    readonly changed: () => void;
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

/** Calls `rested` once a pointer has stayed about where it is over the same thing. */
const useRest = (rested: (over: string) => void) => {
    let over: string | undefined;
    let from: Point = { x: 0, y: 0 };
    let timer: ReturnType<typeof setTimeout> | undefined;
    const leave = (): void => {
        clearTimeout(timer);
        over = undefined;
    };
    const move = (now: string, at: Point): void => {
        if (over === now && Math.hypot(at.x - from.x, at.y - from.y) <= REST_PX) {
            return;
        }
        clearTimeout(timer);
        [over, from] = [now, at];
        timer = setTimeout(() => rested(now), REST_MS);
    };
    return { move, leave };
};

export function useStripCarry(options: StripCarryOptions): StripCarry {
    const held = shallowRef<Held>();
    const lifted = ref<string>();
    const stands = shallowRef<Stands>();
    // What it has come to stand as one with, by the name of that.
    const met = shallowRef<string>();
    // Let go, and drawn where it goes until the strip is so.
    const dropped = shallowRef<Carried>();
    let dropEnds: ReturnType<typeof setTimeout> | undefined;

    const measured = ({ id, whole }: Held): Carried | undefined => {
        const run = new Set(options.runOf(id, !whole));
        const all = options.standing().map((one) => ({ ...one, box: options.boxOf(one.id) }));
        const unit = all.find((one) => one.id === id)?.unit;
        const own = all.filter((one) => (whole ? one.unit === unit : one.id === id));
        const [first, last] = [own[0]?.box, own.at(-1)?.box];
        if (!run.has(id) || unit === undefined || first === undefined || last === undefined) {
            return undefined;
        }
        const others = all.flatMap((one): Stood[] => {
            const { box } = one;
            const joins = !whole && one.unit !== unit && options.joins?.(id, one.id) === true;
            return box === undefined || own.includes(one)
                ? []
                : [{ id: one.id, unit: one.unit, offset: box.offset, width: box.width, trades: run.has(one.id), joins }];
        });
        const from = others.filter((other) => other.offset < first.offset).length;
        const box = { ids: own.map((one) => one.id), unit, offset: first.offset, width: last.offset + last.width - first.offset, from };
        return { box, others };
    };

    const alongOf = ({ x }: Point): number => {
        const strip = options.strip();
        return strip === null || strip === undefined ? x : x - strip.getBoundingClientRect().left + strip.scrollLeft;
    };
    const dxOf = (now: Held): number => now.along - now.grip;

    let told: NextTo | undefined;
    const tellJoins = (now: Held, nextTo: NextTo | undefined): void => {
        if (told?.by !== nextTo?.by || told?.side !== nextTo?.side) {
            told = nextTo;
            const carrier = options.carrier?.();
            if (nextTo === undefined) {
                carrier?.apart?.();
            } else {
                carrier?.joins?.(now.id, nextTo.by, nextTo.side);
            }
        }
    };

    // Where what is held stands on the strip now.
    const settle = (now: Held): void => {
        if (now.carried === undefined) {
            return;
        }
        const { box, others } = now.carried;
        const { place, onto, thrown } = reachOnStrip(box, others, dxOf(now), now.along);
        const unit = now.isOff ? undefined : others.find((other) => other.id === onto?.nextTo?.by)?.unit;
        if (unit !== met.value) {
            met.value = undefined;
        }
        if (unit === undefined) {
            rest.leave();
        } else if (met.value === undefined) {
            rest.move(unit, now.at);
        }
        const joined = met.value === undefined ? undefined : onto;
        stands.value = { place: joined ?? place, thrown: joined ?? thrown };
        tellJoins(now, joined?.nextTo);
    };
    const rest = useRest((unit) => {
        met.value = unit;
        if (held.value !== undefined) {
            settle(held.value);
        }
    });

    // Off the strip, on it again, or still where it was: what the carrier is told of this move.
    const leave = (now: Held): Held => {
        const strip = (options.bar?.() ?? options.strip())?.getBoundingClientRect();
        const carrier = options.carrier?.();
        if (strip === undefined || carrier === undefined) {
            return now;
        }
        const bounds = { left: Math.max(0, strip.left), right: Math.min(window.innerWidth, strip.right), top: strip.top, bottom: strip.bottom };
        // What is moved as one stays on the strip: off it a tab goes by itself.
        const isOff = !now.whole && isOffStrip(now.at, bounds, now.isOff);
        lifted.value = isOff ? now.id : undefined;
        if (isOff) {
            tellJoins(now, undefined);
            carrier.over(now.id, now.at);
        } else if (now.isOff) {
            carrier.back();
        }
        return { ...now, isOff };
    };

    const onMove = (event: PointerEvent): void => {
        if (held.value === undefined) {
            return;
        }
        // The button is up and its release was never seen (the platform ate it): nothing is held any more.
        if ((event.buttons & 1) === 0) {
            onLost();
            return;
        }
        const at = { x: event.clientX, y: event.clientY };
        const went = Math.max(held.value.went, Math.hypot(at.x - held.value.pressed.x, at.y - held.value.pressed.y));
        let now: Held = { ...held.value, at, went, along: alongOf(at) };
        if (now.carried === undefined) {
            const along = Math.abs(now.at.x - now.pressed.x);
            const away = Math.abs(now.at.y - now.pressed.y);
            // Straight off the strip is a drag too where that leads somewhere; elsewhere only along it is one.
            const leaves = options.carrier?.() !== undefined && !now.whole;
            const carried = (leaves ? Math.max(along, away) : along) < DRAG_THRESHOLD_PX ? undefined : measured(now);
            if (carried === undefined || (!leaves && !carried.others.some((other) => other.trades))) {
                return;
            }
            now = { ...now, carried };
            holdPointer(options.strip(), event);
            options.strip()?.addEventListener(`scroll`, onScroll);
            scrolls(performance.now());
        }
        now = leave(now);
        held.value = now;
        settle(now);
    };

    const changed = (): void => {
        const was = held.value;
        if (was?.carried === undefined) {
            return;
        }
        const carried = measured(was);
        if (carried === undefined) {
            onLost();
            return;
        }
        // The same part of it is under the pointer, however wide it is and wherever it stands now.
        const [before, after] = [was.carried.box, carried.box];
        const part = before.width === 0 ? 0 : (was.grip - before.offset) / before.width;
        const now = { ...was, carried, grip: after.offset + part * after.width, along: alongOf(was.at) };
        held.value = now;
        settle(now);
    };

    /* A STRIP WITH MORE ON IT THAN IS IN SIGHT, which scrolls under what is carried: by the wheel, or as that is held near an end. */
    let frame = 0;
    // No further than its last one ends: what is carried past that would have it go on for ever.
    const mostOf = (strip: HTMLElement, { box, others }: Carried): number =>
        Math.max(0, Math.max(...[box, ...others].map(({ offset, width }) => offset + width)) + END_PX - strip.clientWidth);
    function onScroll(): void {
        const [now, strip] = [held.value, options.strip()];
        if (now?.carried === undefined || strip === null || strip === undefined) {
            return;
        }
        strip.scrollLeft = Math.min(strip.scrollLeft, mostOf(strip, now.carried));
        held.value = { ...now, along: alongOf(now.at) };
        settle(held.value);
    }
    const scrolls = (since: number): void => {
        frame = requestAnimationFrame((time) => {
            const [now, strip] = [held.value, options.strip()];
            if (now?.carried === undefined || strip === null || strip === undefined) {
                return;
            }
            const { left, right } = strip.getBoundingClientRect();
            const isRight = now.at.x > now.pressed.x;
            const near = isRight ? now.at.x - (right - NEAR_END_PX) : left + NEAR_END_PX - now.at.x;
            const most = mostOf(strip, now.carried);
            // A tab that was pressed at an end is on its way from there.
            if (!now.isOff && near > 0 && most > 0) {
                const by = Math.min(1, near / NEAR_END_PX) * SCROLLS_PX_PER_MS * Math.max(0, time - since) * (isRight ? 1 : -1);
                strip.scrollLeft = Math.min(most, Math.max(0, strip.scrollLeft + by));
            }
            scrolls(time);
        });
    };

    const stop = (): Held | undefined => {
        const was = held.value;
        window.removeEventListener(`pointermove`, onMove);
        window.removeEventListener(`pointerup`, onUp);
        window.removeEventListener(`pointercancel`, onLost);
        window.removeEventListener(`keydown`, onKey, true);
        options.strip()?.removeEventListener(`scroll`, onScroll);
        cancelAnimationFrame(frame);
        rest.leave();
        if (was !== undefined) {
            tellJoins(was, undefined);
        }
        held.value = undefined;
        lifted.value = undefined;
        met.value = undefined;
        return was;
    };

    const settled = (): void => {
        clearTimeout(dropEnds);
        dropped.value = undefined;
    };

    // What it comes to, let go on the strip at `place`; whether it is another than it had.
    const land = ({ id, whole }: Held, { box, others }: Carried, { at, nextTo }: Place): boolean => {
        const to = others.slice(0, at).filter((other) => other.trades).length;
        const isOut = !whole && nextTo === undefined && others.some((other) => other.unit === box.unit);
        if (isOut) {
            options.parted?.(id, to);
        } else if (nextTo !== undefined && (at !== box.from || others.find((other) => other.id === nextTo.by)?.unit !== box.unit)) {
            options.joined?.(id, nextTo);
        } else if (nextTo === undefined && at !== box.from) {
            options.moved(id, to);
        } else {
            return false;
        }
        return true;
    };

    function onUp(): void {
        const place = stands.value?.thrown;
        const was = stop();
        if (was?.carried === undefined || place === undefined) {
            return;
        }
        // The release lands as a click on the tab it was pressed on, which would pick it: the drag was the gesture.
        swallowClick();
        if (was.isOff) {
            options.carrier?.()?.drop(was.id, was.at);
        } else if (land(was, was.carried, place)) {
            stands.value = { place, thrown: place };
            dropped.value = was.carried;
            dropEnds = setTimeout(settled, LET_GO_MS);
        } else if (was.went <= SHAKES_PX) {
            options.pressed?.(was.id, was.whole);
        }
    }

    // Back where it was: Escape, or a pointer the system took away.
    function onLost(): void {
        if (stop()?.isOff === true) {
            options.carrier?.()?.back();
        }
    }

    function onKey(event: KeyboardEvent): void {
        if (event.key === `Escape` && held.value?.carried !== undefined) {
            event.preventDefault();
            event.stopPropagation();
            onLost();
        }
    }

    const press = (event: PointerEvent, id: string, whole = false): void => {
        if (event.button !== 0 || event.pointerType === `touch`) {
            return;
        }
        onLost();
        settled();
        const pressed = { x: event.clientX, y: event.clientY };
        const along = alongOf(pressed);
        held.value = { id, whole, pressed, at: pressed, went: 0, grip: along, along, isOff: false };
        window.addEventListener(`pointermove`, onMove);
        window.addEventListener(`pointerup`, onUp);
        window.addEventListener(`pointercancel`, onLost);
        window.addEventListener(`keydown`, onKey, true);
    };
    onScopeDispose(() => {
        onLost();
        settled();
    });

    // What is held rides the strip, but for while it is off it; let go, it is drawn there a moment longer.
    const riding = computed(() => (held.value === undefined ? dropped.value : lifted.value === undefined ? held.value.carried : undefined));
    const docked = computed(() => riding.value !== undefined && (held.value === undefined || met.value !== undefined));
    const place = computed((): Place => stands.value?.place ?? { at: riding.value?.box.from ?? 0 });
    const shifts = computed(() => (riding.value === undefined ? undefined : shiftsFor(riding.value.box, riding.value.others, place.value)));
    const standing = computed(() =>
        riding.value === undefined ? options.standing() : standingWith(riding.value.box, riding.value.others, place.value),
    );
    const carrying = (id: string): boolean => riding.value?.box.ids.includes(id) === true;
    const drawn = computed(() => (docked.value || held.value === undefined ? (shifts.value?.own ?? 0) : dxOf(held.value)));

    const spanOf = (ids: readonly string[]): { left: number; width: number } | undefined => {
        const now = riding.value;
        if (now === undefined) {
            return undefined;
        }
        // One carried by itself is where the pointer has it; among others, where they have left room for it.
        const own = ids.every(carrying) ? drawn.value : (shifts.value?.own ?? 0);
        const boxes = [
            ...now.others
                .filter((other) => ids.includes(other.id))
                .map(({ id, offset, width }) => ({ left: offset + (shifts.value?.aside.get(id) ?? 0), width })),
            ...(ids.some(carrying) ? [{ left: now.box.offset + own, width: now.box.width }] : []),
        ];
        const left = Math.min(...boxes.map((box) => box.left));
        return boxes.length === 0 ? undefined : { left, width: Math.max(...boxes.map((box) => box.left + box.width)) - left };
    };

    return {
        press,
        shiftOf: (id) => (carrying(id) ? drawn.value : (shifts.value?.aside.get(id) ?? 0)),
        spanOf,
        carrying,
        docked: () => docked.value,
        joining: (id) => met.value !== undefined && standing.value.some((one) => one.id === id && one.unit === met.value),
        busy: () => riding.value !== undefined,
        standing: () => standing.value,
        settled,
        changed,
        lifted: readonly(lifted),
    };
}
