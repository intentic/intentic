import { canAnimate, lessMotion, type Spring, springAt, springPoints, springTiming } from "@intentic/ui/motion";
import { nextTick, onScopeDispose, readonly, type Ref, ref } from "vue";
import type { StripSide } from "./stripPlace";

// HOW A STRIP CHANGES: a tab comes, goes, is pinned or is given another width, and all of the strip goes from how it stood to how
// it will stand ON ONE CLOCK. Every edge is as far on its way as every other in every frame, so the tabs never open a gap
// between them, and the lifted shape is never off what it lifts. Until 2027-01-01 the widths were one transition and the shape
// another that set out again after them in each frame: closing any tab had it a quarter of a second behind its own.
//
// A TAB THAT COMES OR GOES KEEPS ITS SIZE and is uncovered or covered by what stands after it. Made narrower it went through
// everything a narrow tab gives up (stripTab's glyph, its name, its ×), one after the other in a tenth of a second.
//
// THE LIFTED SHAPE IS ONE THING and goes to the tab that is in front next: it first reaches for that one and then lets go of the
// other, so what it lifts is on it nearly all the way. To one further off it reaches less far ahead, or it would be as long as
// all that is between them.
//
// The widths are laid out in every frame, as a fold's height is (the kit's motion/listFold.ts): nothing else happens at this
// press, and in return the + after the last tab and the tabs beside it all keep to one edge.

export interface Span {
    readonly left: number;
    readonly width: number;
}

/** What a strip goes by: there in an eighth of a second, and the rest is its coming to a stop. */
const GOES: Spring = { stiffness: 900, damping: 1 };
// The edge that reaches over the next tab: on its far side before a name could be read half on the shape and half off it.
const REACHES: Spring = { stiffness: 8100, damping: 1 };
const REACHES_FAR: Spring = { stiffness: 3600, damping: 1 };
const FADE_MS = 110;
// What comes from further off than the shape has to go is seen once that is there for it.
const COMES_LATE_MS = 180;
// Two that are further apart than the line between two runs of tabs are not beside each other.
const BESIDE_PX = 14;

/** A moment of the way: how far everything is, and how far the edge that reaches ahead. */
export interface Moment {
    readonly at: number;
    readonly reach: number;
}

const momentsOf = (ms: number, reaches: Spring): readonly Moment[] => {
    const points = springPoints(GOES, 0);
    return points.map((at, nth) => ({ at, reach: nth === points.length - 1 ? 1 : springAt(reaches, 0, (nth / (points.length - 1)) * (ms / 1000)) }));
};

/** On which side of `from` the tab at `next` stands, and whether it is right beside it. Pure. */
export const reachTo = (from: Span, next: Span): { readonly side: StripSide; readonly beside: boolean } => {
    const side = next.left + next.width / 2 >= from.left + from.width / 2 ? `right` : `left`;
    const gap = side === `right` ? next.left - (from.left + from.width) : from.left - (next.left + next.width);
    return { side, beside: gap <= BESIDE_PX };
};

/** Where the lifted shape is at each moment, on its way `from` under what was in front to under what is, which stands at `next`
 *  now and will at `to`. Pure. */
export const liftWay = (from: Span, next: Span, to: Span, leads: StripSide | undefined, moments: readonly Moment[]): readonly Span[] => {
    const between = (one: number, other: number, by: number): number => one + (other - one) * by;
    const edge =
        (was: number, met: number, is: number, isLeading: boolean) =>
        ({ at, reach }: Moment): number =>
            isLeading ? between(was, between(met, is, at), reach) : between(was, is, at);
    const left = edge(from.left, next.left, to.left, leads === `left`);
    const right = edge(from.left + from.width, next.left + next.width, to.left + to.width, leads === `right`);
    return moments.map((moment) => ({ left: left(moment), width: Math.max(0, right(moment) - left(moment)) }));
};

/** How a tab is laid out: `fold` is how much of it, from its end, what stands after it covers. */
interface Shape {
    readonly width: number;
    readonly margin: number;
    readonly fold: number;
}

interface Stood extends Shape {
    readonly left: number;
    readonly front: boolean;
    /** The lifted shape is under it, or still on its way from it. */
    readonly lit: boolean;
    /** Drawn over the rest: under the pointer that carried it until now, or going past them. */
    readonly over: boolean;
}

interface Before {
    readonly parts: ReadonlyMap<HTMLElement, Stood>;
    readonly lift: Span | undefined;
    readonly scroll: number;
    /** What the strip leaves free after its last one. */
    readonly end: number;
}

const px = (length: string): number => Number.parseFloat(length) || 0;
const folded = ({ width, margin }: Shape): Shape => ({ width, margin, fold: width + margin });

// Covered along the shape's own round end, its rim included; to the left it is open, for the line between two runs that stands there.
const coveredBy = ({ fold, width }: Shape): string =>
    `inset(calc(0.25rem - 1px) ${Math.min(fold, width)}px calc(0.25rem - 1px) -1rem round calc(var(--radius-lg) + 1px))`;
const frameOf = (shape: Shape, covers: boolean): Keyframe => ({
    width: `${shape.width}px`,
    minWidth: `${shape.width}px`,
    maxWidth: `${shape.width}px`,
    marginLeft: `${shape.margin}px`,
    marginRight: `${-shape.fold}px`,
    ...(covers ? { clipPath: coveredBy(shape) } : {}),
});

const LIFT = `strip-lift`;
/** Worn by a tab that is closed already, for as long as it is seen to go. */
export const LEAVING = `data-leaving`;
// What it looked like as it was closed, which it goes away as: under the pointer, or the last of all, in front.
const HOVERED = `data-hovered`;
const LIT = `data-lit`;
// Going past others to its place, which it is drawn over.
const PASSING = `data-passing`;
// In front until now, with the shape still on its way from it.
const UNLIT = `data-unlit`;
// Under the pointer, or only just let go (LiveTabStrip.vue).
const CARRIED = `tab-carried`;

export interface StripMotion {
    /** The strip is on its way. */
    readonly playing: Readonly<Ref<boolean>>;
    /** Called before a change is drawn: where everything stands now, on its way or not. */
    readonly before: () => void;
    /** And once it is drawn. */
    readonly play: () => Promise<void>;
    /** How wide `tab` is once the strip stands still. */
    readonly widthOf: (tab: HTMLElement) => number;
    /** What a TransitionGroup over the tabs calls as one goes: it stays there until `done`. */
    readonly leave: (tab: Element, done: () => void) => void;
}

export const useStripMotion = (options: {
    readonly strip: () => HTMLElement | undefined;
    /** The strip stands as it will: reads off where the lifted shape is and brings the tab in front into sight. Resolves once
     *  whatever that changed is drawn. */
    readonly rest: () => Promise<void>;
    /** Where the lifted shape will be. */
    readonly lift: () => Span | undefined;
    /** Under a pointer that carries a tab, each is drawn where that says (stripCarry.ts). */
    readonly isCarrying: () => boolean;
    /** At every frame of the way. */
    readonly moved: () => void;
}): StripMotion => {
    const playing = ref(false);
    const leavers = new Map<HTMLElement, () => void>();
    let moves: Animation[] = [];
    let passing: readonly HTMLElement[] = [];
    let unlit: readonly HTMLElement[] = [];
    let was: Before | undefined;
    let widths = new Map<HTMLElement, number>();
    let turn = 0;
    let frame = 0;

    const partsOf = (strip: HTMLElement): HTMLElement[] =>
        [...strip.children].filter((part): part is HTMLElement => part instanceof HTMLElement && !part.classList.contains(LIFT));
    const leftIn = (strip: HTMLElement, part: HTMLElement): number =>
        part.getBoundingClientRect().left - strip.getBoundingClientRect().left + strip.scrollLeft;
    const shapeOf = (part: HTMLElement): Shape => {
        const { marginLeft, marginRight } = getComputedStyle(part);
        return { width: part.getBoundingClientRect().width, margin: px(marginLeft), fold: -px(marginRight) };
    };
    const liftIn = (strip: HTMLElement): HTMLElement | null => strip.querySelector<HTMLElement>(`:scope > .${LIFT}`);

    const before = (): void => {
        const strip = options.strip();
        // Of two changes that are drawn as one, what was seen is before the first.
        if (strip === undefined || was !== undefined) {
            return;
        }
        const lift = liftIn(strip);
        was = {
            parts: new Map(
                partsOf(strip).map((part) => [
                    part,
                    {
                        ...shapeOf(part),
                        left: leftIn(strip, part),
                        front: part.dataset[`front`] === `true`,
                        lit: part.dataset[`front`] === `true` || part.hasAttribute(UNLIT),
                        over: part.classList.contains(CARRIED) || part.hasAttribute(PASSING),
                    },
                ]),
            ),
            // Drawn a pixel clear of the tab's ends (StripLift.vue).
            lift: lift === null ? undefined : { left: leftIn(strip, lift) - 1, width: lift.getBoundingClientRect().width + 2 },
            scroll: strip.scrollLeft,
            end: px(getComputedStyle(strip).paddingRight),
        };
    };

    const stop = (): void => {
        cancelAnimationFrame(frame);
        moves.forEach((move) => move.cancel());
        moves = [];
        passing.forEach((part) => part.removeAttribute(PASSING));
        passing = [];
        unlit.forEach((part) => part.removeAttribute(UNLIT));
        unlit = [];
    };
    const finish = async (): Promise<void> => {
        stop();
        leavers.forEach((done) => done());
        leavers.clear();
        playing.value = false;
        await options.rest();
    };

    // What is on a tab, apart from the line before it, which the next one has from then on.
    const fade = (part: HTMLElement, frames: Keyframe[], timing: KeyframeAnimationOptions): void =>
        [...part.children].forEach((child) => child.animate(frames, timing));

    const follow = (strip: HTMLElement, clock: Animation, [from, to]: readonly [number, number]): void => {
        frame = requestAnimationFrame(() => {
            const at = clock.effect?.getComputedTiming().progress ?? 1;
            if (Math.abs(to - from) >= 1) {
                strip.scrollLeft = from + (to - from) * at;
            }
            options.moved();
            follow(strip, clock, [from, to]);
        });
    };

    // Once the shape is drawn where it will be: it may not have been there before.
    const moveLift = async (strip: HTMLElement, from: Before, timing: KeyframeAnimationOptions): Promise<void> => {
        const front = partsOf(strip).filter((part) => part.dataset[`front`] === `true` && !leavers.has(part));
        const [first, last] = [front[0], front.at(-1)];
        const to = options.lift();
        if (first === undefined || last === undefined || to === undefined) {
            return;
        }
        const [left, shape] = [leftIn(strip, first), shapeOf(last)];
        const next = { left, width: Math.max(0, leftIn(strip, last) + shape.width - Math.max(0, shape.fold) - left) };
        const own = turn;
        await nextTick();
        const lift = liftIn(strip);
        if (own !== turn || lift === null) {
            return;
        }
        // The same ones are in front, or some of them: it goes as they do.
        const isHeld = from.lift === undefined || front.some((part) => from.parts.get(part)?.front === true);
        const set = from.lift ?? next;
        const reach = isHeld ? undefined : reachTo(set, next);
        const way = liftWay(set, next, to, reach?.side, momentsOf(Number(timing.duration), reach?.beside === false ? REACHES_FAR : REACHES));
        moves.push(
            lift.animate(
                way.map((at) => ({ transform: `translateX(${at.left}px)`, width: `${Math.max(0, at.width - 2)}px` })),
                { duration: timing.duration },
            ),
        );
    };

    // Those that stand elsewhere among the others now go there, over the rest: what the hand let go, or the ones with the longest way.
    const change = (strip: HTMLElement, parts: readonly HTMLElement[], from: Before, timing: KeyframeAnimationOptions): void => {
        const ways = parts
            .map((part) => ({ part, by: (from.parts.get(part)?.left ?? leftIn(strip, part)) - leftIn(strip, part) }))
            .filter(({ by }) => Math.abs(by) >= 1);
        const most = Math.max(...ways.map(({ by }) => Math.abs(by)));
        ways.forEach(({ part, by }) => moves.push(part.animate([{ translate: `${by}px` }, { translate: `0px` }], timing)));
        const over = ways.filter(({ part }) => from.parts.get(part)?.over === true);
        passing = (over.length > 0 ? over : ways.filter(({ by }) => Math.abs(by) > most - 1)).map(({ part }) => part);
        passing.forEach((part) => part.setAttribute(PASSING, ``));
    };

    const play = async (): Promise<void> => {
        const from = was;
        const strip = options.strip();
        was = undefined;
        if (from === undefined || strip === undefined) {
            return;
        }
        turn += 1;
        const own = turn;
        stop();
        const parts = partsOf(strip).filter((part) => !leavers.has(part));
        const comes = parts.filter((part) => !from.parts.has(part));
        // Other tabs altogether (a window's first, the private ones) are no change of these.
        const isOther = comes.length === parts.length && comes.length > 0 && comes.length + leavers.size > 1;
        if (lessMotion() || !canAnimate(strip) || isOther) {
            await finish();
            return;
        }
        playing.value = true;

        // As it will stand, which nobody sees yet.
        leavers.forEach((_done, part) => (part.style.display = `none`));
        await options.rest();
        if (own !== turn) {
            return;
        }
        const will = new Map(parts.map((part) => [part, { ...shapeOf(part), fold: 0 }]));
        widths = new Map([...will].map(([part, { width }]) => [part, width]));
        const scroll = strip.scrollLeft;
        // With nothing else in front there is nowhere for the lifted shape to go, and the tab takes it along.
        const isLast = options.lift() === undefined;
        leavers.forEach((_done, part) => {
            part.style.display = ``;
            part.toggleAttribute(LIT, part.hasAttribute(LIT) || (isLast && from.parts.get(part)?.front === true));
        });

        const timing: KeyframeAnimationOptions = springTiming(1, 0, GOES);
        // Each of them, one that stays as wide as it is too: let be, it would take the room of what has not come yet or is not gone.
        const shape = (part: HTMLElement, set: Shape, to: Shape, fill: FillMode = `none`): void => {
            const covers = set.fold > 0 || to.fold > 0;
            moves.push(part.animate([frameOf(set, covers), frameOf(to, covers)], { ...timing, fill }));
        };
        will.forEach((to, part) => shape(part, from.parts.get(part) ?? folded(to), to));
        leavers.forEach((_done, part) => {
            const set = from.parts.get(part) ?? shapeOf(part);
            shape(part, set, folded(set), `forwards`);
        });
        comes.forEach((part) => {
            const prior = part.previousElementSibling;
            const isNext = from.lift === undefined || (prior instanceof HTMLElement && from.parts.get(prior)?.front === true);
            fade(part, [{ opacity: 0 }, {}], { duration: isNext ? FADE_MS : COMES_LATE_MS, easing: `ease-in-out` });
        });
        if (!options.isCarrying()) {
            change(strip, parts, from, timing);
        }
        unlit = parts.filter((part) => part.dataset[`front`] !== `true` && from.parts.get(part)?.lit === true);
        unlit.forEach((part) => part.setAttribute(UNLIT, ``));
        const clock = strip.animate([{ paddingRight: `${from.end}px` }, {}], timing);
        strip.scrollLeft = from.scroll;
        moves.push(clock);
        clock.addEventListener(`finish`, () => void finish());
        follow(strip, clock, [from.scroll, scroll]);
        await moveLift(strip, from, timing);
    };

    const leave = (tab: Element, done: () => void): void => {
        if (!canAnimate(tab) || lessMotion()) {
            done();
            return;
        }
        tab.setAttribute(LEAVING, ``);
        tab.toggleAttribute(HOVERED, tab.matches(`:hover`));
        leavers.set(tab, done);
        fade(tab, [{}, { opacity: 0 }], { duration: FADE_MS, easing: `ease-out`, fill: `forwards` });
    };

    onScopeDispose(() => {
        turn += 1;
        stop();
    });
    return {
        playing: readonly(playing),
        before,
        play,
        widthOf: (tab) => (playing.value ? widths.get(tab) : undefined) ?? tab.getBoundingClientRect().width,
        leave,
    };
};
