import { canAnimate, FOLD_EASE, FOLD_MS, lessMotion, slideFrom, stopSlide } from "@intentic/ui/motion";

// THE FOOT OF THE CARDS TRAVELS, AND WHAT STANDS UNDER THEM RIDES ON IT. Opening Finished's routines takes the cards they
// need out of the lane (cornerCut.ts). Until 2027-01-01 the sheet stood at its new height in the first frame and the cards
// cut from it faded off the bare picture while the routines took the fold's whole time to come up, and on the way shut they
// went down over a sheet already whole. Now the column of cards goes from the height it was drawn at to the one it will
// have, over the fold's own time and curve (motion/listFold.ts): its foot covers the cards that go and uncovers the ones
// that come, and the routines, next in the column, keep their distance from it in every frame.
//
// LAID OUT EVERY FRAME, as that fold is, and for its reason: a slide the compositor runs and a height the page lays out can
// be a frame apart, which at this speed is the gap between the sheet and the routines three times over.
//
// On a sheet (styles.css, `data-crossing`) the last row that stays runs on down to the foot and wears its corners and its
// drop; the rows being crossed lie on that row's stone, each at the place it has in the whole column and cut where the
// column ends. With no row that stays, the column is the stone itself (`data-bare`).

const TIMING = { duration: FOLD_MS, easing: FOLD_EASE };
const CROSSING = `data-crossing`;
const BARE = `data-bare`;
// Over the row whose stone it lies on, which a pointer or the ring raises (styles.css).
const OVER_ROWS = `3`;

/** What holds a card in place out of the column, put back. */
export const UNPINNED = { position: ``, top: ``, left: ``, width: ``, maxHeight: ``, overflow: ``, zIndex: ``, pointerEvents: `` };

interface Crossed {
    readonly going: boolean;
    readonly fade: Animation;
}
interface Travel {
    readonly column: HTMLElement;
    readonly run: Animation;
    /** The last card that stays, whose stone runs down to the foot. */
    readonly last: HTMLElement | undefined;
    /** Where the foot comes to rest, from the column's top: below 0, by how much an emptied sheet gives back of the gap under it. */
    readonly to: number;
    readonly crossing: ReadonlyMap<HTMLElement, Crossed>;
}
// By the box the cards stand in, one travel at a time.
const travels = new WeakMap<HTMLElement, Travel>();

interface Place {
    readonly top: number;
    readonly left: number;
    readonly width: number;
    readonly height: number;
}
// To the fraction of a pixel, or a card shifts as it is pinned; a slide of its own is not where it stands.
const placeIn = (unit: HTMLElement, column: HTMLElement): Place => {
    const [box, from] = [unit.getBoundingClientRect(), column.getBoundingClientRect()];
    const near = (exact: number, whole: number): number => (Math.abs(exact - whole) < 1 ? exact : whole);
    return {
        top: near(box.top - from.top, unit.offsetTop - column.offsetTop),
        left: near(box.left - from.left, unit.offsetLeft - column.offsetLeft),
        width: near(box.width, unit.offsetWidth),
        height: near(box.height, unit.offsetHeight),
    };
};

const pin = (unit: HTMLElement, { top, left, width }: Place): void => {
    unit.setAttribute(CROSSING, ``);
    Object.assign(unit.style, {
        display: ``,
        position: `absolute`,
        top: `${top}px`,
        left: `${left}px`,
        width: `${width}px`,
        maxHeight: `calc(100% - ${top}px)`,
        overflow: `clip`,
        zIndex: OVER_ROWS,
        pointerEvents: `none`,
    });
};

const hold = (column: HTMLElement, last: HTMLElement | undefined): void => {
    Object.assign(column.style, { position: `relative`, alignContent: `start` });
    column.toggleAttribute(BARE, last === undefined);
    if (last !== undefined) {
        last.style.flexGrow = `1`;
    }
};

// Every card where the travel ends: the ones that came in the column, the ones that went out of it.
const letGo = ({ column, last, crossing }: Travel): void => {
    Object.assign(column.style, { position: ``, alignContent: `` });
    column.removeAttribute(BARE);
    if (last !== undefined) {
        last.style.flexGrow = ``;
    }
    for (const [unit, { going }] of crossing) {
        unit.removeAttribute(CROSSING);
        Object.assign(unit.style, UNPINNED, { display: going ? `none` : `` });
    }
};

const stopFades = ({ crossing }: Travel, but: ReadonlyMap<HTMLElement, Crossed> = new Map()): void => {
    for (const [unit, { fade }] of crossing) {
        if (but.get(unit)?.fade !== fade) {
            fade.cancel();
        }
    }
};

/** Ends the travel in `box` where it was going. */
export const settleEdge = (box: HTMLElement): void => {
    const travel = travels.get(box);
    if (travel === undefined) {
        return;
    }
    travels.delete(box);
    travel.run.onfinish = null;
    travel.run.cancel();
    letGo(travel);
    stopFades(travel);
};

const opacityOf = (unit: HTMLElement): number => {
    const opacity = Number.parseFloat(getComputedStyle(unit).opacity);
    return Number.isNaN(opacity) ? 1 : opacity;
};

/** Where the foot of the cards is drawn on screen, its travel included; of `seen` alone. */
export const footDrawn = (box: HTMLElement, units: readonly HTMLElement[], seen: ReadonlySet<HTMLElement>): number | undefined =>
    (travels.get(box)?.column ?? units.findLast((unit) => seen.has(unit) && unit.style.display !== `none`))?.getBoundingClientRect().bottom;

/** A travel taken off the cards for as long as the lane is read, and when it began. */
export interface Lifted extends Travel {
    readonly began: Animation["startTime"];
    /** How faint each card it crosses had become. */
    readonly faint: ReadonlyMap<HTMLElement, number>;
}

/** Lays `box` out as its travel will leave it, to be read and the travel gone on with or turned (`travelEdge`). */
export const liftEdge = (box: HTMLElement): Lifted | undefined => {
    const travel = travels.get(box);
    if (travel === undefined) {
        return undefined;
    }
    const faint = new Map([...travel.crossing.keys()].map((unit) => [unit, opacityOf(unit)]));
    const began = travel.run.startTime;
    travels.delete(box);
    travel.run.cancel();
    letGo(travel);
    return { ...travel, began, faint };
};

// The column's foot as the layout has it, less what an emptied sheet gives back of the gap under it.
const footOf = (column: HTMLElement): number =>
    column.getBoundingClientRect().height + (Number.parseFloat(getComputedStyle(column).marginBottom) || 0);
const footAt = (foot: number): Keyframe => ({ height: `${Math.max(0, foot)}px`, marginBottom: `${Math.min(0, foot)}px` });
// A sheet that empties is gone before the gap under it closes, and one that fills opens it first: drawn closing together, a
// sliver of the sheet lay on the routines' edge for the last third of the way.
const wayOf = (from: number, to: number): Keyframe[] =>
    Math.min(from, to) < 0 && Math.max(from, to) > 0
        ? [footAt(from), { ...footAt(0), offset: from / (from - to) }, footAt(to)]
        : [footAt(from), footAt(to)];

const goOn = (run: Animation, began: Animation["startTime"]): void => {
    if (began === null) {
        run.play();
    } else {
        run.startTime = began;
    }
};

const sameAs = (held: Lifted, to: number, going: readonly HTMLElement[], coming: readonly HTMLElement[]): boolean =>
    Math.abs(held.to - to) < 0.5 &&
    held.crossing.size === going.length + coming.length &&
    going.every((unit) => held.crossing.get(unit)?.going === true) &&
    coming.every((unit) => held.crossing.get(unit)?.going === false);

export interface EdgeMove {
    readonly held: Lifted | undefined;
    /** The cards drawn until now that leave, and the ones that come, every one of them in the column to be measured. */
    readonly going: readonly HTMLElement[];
    readonly coming: readonly HTMLElement[];
    /** How faint a card already fading had become. */
    readonly faintness: (unit: HTMLElement) => number | undefined;
    /** The last card that stays. */
    readonly last: HTMLElement | undefined;
    /** Where what stands under the cards was drawn, top to bottom; with nothing there, where their foot was. */
    readonly tops: ReadonlyMap<HTMLElement, number>;
    readonly foot: number | undefined;
}

// Every card in the column as `liftEdge` left it, and back there where nothing sets off.
const setOff = ({ held, going, coming, faintness, last, tops, foot }: EdgeMove): Travel | undefined => {
    const crossing = [...going, ...coming];
    const column = crossing[0]?.parentElement;
    if (lessMotion() || !canAnimate(column) || crossing.some((unit) => unit.parentElement !== column)) {
        return undefined;
    }
    // Every read before the writes that set it off.
    const places = new Map(crossing.map((unit) => [unit, placeIn(unit, column)]));
    for (const el of tops.keys()) {
        stopSlide(el);
    }
    for (const unit of going) {
        unit.style.display = `none`;
    }
    const to = footOf(column);
    const moved = [...tops].map(([el, top]) => [el, top - el.getBoundingClientRect().top] as const);
    const by = moved[0]?.[1] ?? (foot === undefined ? 0 : foot - column.getBoundingClientRect().bottom);
    const underWay = going.every((unit) => {
        const { top, height } = places.get(unit)!;
        return held?.crossing.has(unit) === true || top + height <= to + by + 1;
    });
    if (!underWay || (held === undefined && Math.abs(by) < 0.5)) {
        for (const unit of going) {
            unit.style.display = ``;
        }
        return undefined;
    }

    for (const [unit, place] of places) {
        pin(unit, place);
    }
    const runsOn = last?.parentElement === column ? last : undefined;
    hold(column, runsOn);
    // What had a slide of its own besides, the second of two panels whose first one grew.
    for (const [el, dy] of moved) {
        if (Math.abs(dy - by) >= 0.5) {
            slideFrom(el, dy - by);
        }
    }
    if (held !== undefined && sameAs(held, to, going, coming)) {
        goOn(held.run, held.began);
        return { ...held, last: runsOn };
    }
    const fadeOf = (unit: HTMLElement, leaves: boolean): readonly [HTMLElement, Crossed] => {
        const from = held?.faint.get(unit) ?? faintness(unit) ?? (leaves ? 1 : 0);
        return [unit, { going: leaves, fade: unit.animate([{ opacity: from }, { opacity: leaves ? 0 : 1 }], { ...TIMING, fill: `forwards` }) }];
    };
    return {
        column,
        last: runsOn,
        run: column.animate(wayOf(to + by, to), TIMING),
        to,
        crossing: new Map([...going.map((unit) => fadeOf(unit, true)), ...coming.map((unit) => fadeOf(unit, false))]),
    };
};

/**
 * Sets the cards' foot off from where it was drawn to where it will stand, over the cards that go and come. Answers whether
 * it does: where the foot stays, or a card that goes is not under its way (pushed out at the bottom by one arriving at the
 * top, which the cards' own slide shows), nothing is touched and every card is still in the column.
 */
export const travelEdge = (box: HTMLElement, move: EdgeMove): boolean => {
    const travel = setOff(move);
    if (move.held !== undefined) {
        stopFades(move.held, travel?.crossing);
    }
    if (travel === undefined) {
        return false;
    }
    travels.set(box, travel);
    travel.run.onfinish = () => {
        if (travels.get(box) === travel) {
            settleEdge(box);
        }
    };
    return true;
};
