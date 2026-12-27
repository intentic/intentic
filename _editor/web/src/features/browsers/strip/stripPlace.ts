/* WHERE ON THE STRIP A TAB UNDER THE POINTER COMES (2026-12-27): along its run, still among the ones it stands as one with, out
   of them, or onto another tab, to stand as one with that. Everything is reckoned with as it stood when the drag began, so what
   is under the pointer never moves away from it. Pure. */

export type StripSide = `left` | `right`;

/** A tab as it stood when the drag began. */
export interface Stood {
    readonly id: string;
    /** What it stands on the strip as one with, by a name of its own. */
    readonly unit: string;
    /** From the start of what the strip scrolls. */
    readonly offset: number;
    readonly width: number;
    /** It trades places with what is carried. */
    readonly trades: boolean;
    /** What is carried could stand as one with it. */
    readonly joins: boolean;
}

/** What is carried: one tab, or all that stand as one. */
export interface CarriedBox {
    readonly ids: readonly string[];
    readonly unit: string;
    readonly offset: number;
    readonly width: number;
    /** How many of the others stand before it. */
    readonly from: number;
}

/** Next to tab `by`, at that side of it, as one with it. */
export interface NextTo {
    readonly by: string;
    readonly side: StripSide;
}

export interface Place {
    /** How many of the others stand before it. */
    readonly at: number;
    readonly nextTo?: NextTo | undefined;
}

export interface Reach {
    /** Where it stands while it passes. */
    readonly place: Place;
    /** Where it would once it has rested there: as one with the tab it is on. */
    readonly onto: Place | undefined;
    /** Where it goes let go in passing. One thrown halfway over a tab goes past that. */
    readonly thrown: Place;
}

/** How far out of the ones it stands with a tab is pulled before it is out. */
const PULLS_PX = 24;
// How far onto another a tab is before it is on it, and before it is past it, as a part of that one's width: the nearest and the
// furthest of those that stand as one. What it cannot join it is past at half.
const ONTO = 0.35;
const PAST = 0.8;
const HALF = 0.5;

const middleOf = ({ offset, width }: Stood): number => offset + width / 2;
type Span = Pick<Stood, `offset` | `width`>;
const endOf = ({ offset, width }: Span): number => offset + width;
const isOn = (pointer: number, tab: Span): boolean => pointer >= tab.offset && pointer <= endOf(tab);
const spanOf = (one: Span, other: Span): Span => {
    const offset = Math.min(one.offset, other.offset);
    return { offset, width: Math.max(endOf(one), endOf(other)) - offset };
};
// How much of `span` an edge that came at it from one side has gone over.
const depthOf = (edge: number, span: Span, isRight: boolean): number => (isRight ? edge - span.offset : endOf(span) - edge) / span.width;

/** Its place among `kin`, the ones it stands with, while its edges are at `start` and `end`; none once it is pulled out. */
const amongKin = (kin: readonly Stood[], others: readonly Stood[], carried: CarriedBox, start: number, end: number): Place | undefined => {
    const [first, last] = [kin[0], kin.at(-1)];
    if (first === undefined || last === undefined) {
        return undefined;
    }
    const [left, right] = [Math.min(first.offset, carried.offset), Math.max(endOf(last), endOf(carried))];
    if (start < left - PULLS_PX || end > right + PULLS_PX) {
        return undefined;
    }
    const slot = kin.filter((tab) => (tab.offset < carried.offset ? middleOf(tab) <= start : middleOf(tab) < end)).length;
    const before = kin[slot - 1];
    return {
        at: others.indexOf(first) + slot,
        nextTo: before === undefined ? { by: first.id, side: `left` } : { by: before.id, side: `right` },
    };
};

/** The ones after place `from` of the others, or before it, that trade places with what is carried: nearest first, and those
 *  that stand as one together. */
const onTheWay = (others: readonly Stood[], from: number, isRight: boolean): readonly (readonly Stood[])[] => {
    const ahead = isRight ? others.slice(from) : others.slice(0, from).toReversed();
    const end = ahead.findIndex((tab) => !tab.trades);
    const units: Stood[][] = [];
    for (const tab of end === -1 ? ahead : ahead.slice(0, end)) {
        const unit = units.at(-1);
        if (unit?.[0]?.unit === tab.unit) {
            unit.push(tab);
        } else {
            units.push([tab]);
        }
    }
    return units;
};

// Place `at` of the others, or the nearest to it among those that trade places with what is carried.
const amongTraded = (others: readonly Stood[], at: number): number => {
    const [first, last] = [others.findIndex((tab) => tab.trades), others.findLastIndex((tab) => tab.trades)];
    return first === -1 ? at : Math.min(Math.max(at, first), last + 1);
};

/** Where `carried` comes, drawn `dx` from its own place by a pointer at `pointer` along the strip. */
export const reachOnStrip = (carried: CarriedBox, others: readonly Stood[], dx: number, pointer: number): Reach => {
    const [start, end] = [carried.offset + dx, endOf(carried) + dx];
    const kin = others.filter((tab) => tab.unit === carried.unit);
    const still = amongKin(kin, others, carried, start, end);
    if (still !== undefined) {
        return { place: still, onto: undefined, thrown: still };
    }
    const isRight = dx > 0;
    const lead = isRight ? end : start;
    // Out of the ones it stood with, it is beyond all of them, and of those it stood among for them alone (a pinned one's).
    const from = kin[0] === undefined ? carried.from : amongTraded(others, others.indexOf(kin[0]) + (isRight ? kin.length : 0));
    let at = from;
    let thrown = from;
    let onto: Place | undefined;
    for (const unit of onTheWay(others, from, isRight)) {
        const [near, far] = [unit[0], unit.at(-1)];
        if (near === undefined || far === undefined) {
            break;
        }
        const beyond = at + (isRight ? unit.length : -unit.length);
        const isHalfway = depthOf(lead, spanOf(near, far), isRight) > HALF;
        if (near.joins ? depthOf(lead, far, isRight) > PAST : isHalfway) {
            [at, thrown] = [beyond, beyond];
            continue;
        }
        thrown = isHalfway ? beyond : at;
        if (near.joins && depthOf(lead, near, isRight) >= ONTO) {
            // The one the pointer is on; before it is on any, the first it comes to.
            const by = unit.find((tab) => isOn(pointer, tab)) ?? near;
            onto = { at: others.indexOf(by) + (isRight ? 0 : 1), nextTo: { by: by.id, side: isRight ? `left` : `right` } };
        }
        break;
    }
    // One it trades no places with (a pinned tab, for one that is not) it is on wherever the pointer is.
    const under = others.findIndex((tab) => !tab.trades && tab.joins && isOn(pointer, tab));
    const met = others[under];
    if (met !== undefined) {
        const isBefore = under < from;
        onto = { at: under + (isBefore ? 1 : 0), nextTo: { by: met.id, side: isBefore ? `right` : `left` } };
    }
    return { place: { at }, onto, thrown: { at: thrown } };
};

/** The strip as it is while `carried` has `place`: every tab, and what each stands as one with. */
export const standingWith = (
    carried: CarriedBox,
    others: readonly Stood[],
    { at, nextTo }: Place,
): readonly { readonly id: string; readonly unit: string }[] => {
    const joined = others.find((tab) => tab.id === nextTo?.by)?.unit;
    // Out of what it stood with, which may go by its name still, it has one nobody else has.
    const unit = joined ?? (others.some((tab) => tab.unit === carried.unit) ? `${carried.unit}/out` : carried.unit);
    return others.toSpliced(at, 0, ...carried.ids.map((id): Stood => ({ id, unit, offset: 0, width: 0, trades: true, joins: false })));
};

/** How far each of the others stands aside for it there, by its id, and under `` how far its own place is from the one it had. */
export const shiftsFor = (
    carried: CarriedBox,
    others: readonly Stood[],
    { at }: Place,
): { readonly own: number; readonly aside: ReadonlyMap<string, number> } => {
    const shift = (index: number): number => (index >= at ? carried.width : 0) - (index >= carried.from ? carried.width : 0);
    const aside = new Map(others.map((tab, index) => [tab.id, shift(index)]));
    if (at === carried.from) {
        return { own: 0, aside };
    }
    const [before, after] = [others[at - 1], others[at]];
    // Beside whichever it trades places with, since what sets two runs apart stands between it and the other.
    const left =
        before !== undefined && (before.trades || after === undefined)
            ? endOf(before) + shift(at - 1)
            : after === undefined
              ? carried.offset
              : after.offset + shift(at) - carried.width;
    return { own: left - carried.offset, aside };
};
