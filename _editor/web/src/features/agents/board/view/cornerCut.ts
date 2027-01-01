import { FOLD_PICTURE, FOLDS_TO, foldingBy, layoutTop } from "@intentic/ui/motion";
import { footDrawn, liftEdge, settleEdge, travelEdge } from "./cutEdge";
import { belowIn, drop, faintness, giveBack, handOver, isOut, layBack, slideHome, takeOut, topsOf } from "./cutMotion";

// WHICH OF FINISHED'S CARDS FIT ABOVE THE CORNER, AND WHEN THE CORNER GIVES WAY (cornerFit.ts, which holds the lane there).
//
// WHAT IS UNFOLDED NEVER DECIDES WHICH CARDS ARE DRAWN. A tray (ChildRows) opens under the row the reader has just pressed,
// so the cards are cut as if every tray were shut, with room kept for one shut one: whatever is pressed, nothing above it
// comes, goes or moves, and a second press, with the pointer where it was, puts everything back. What a tray needs past that
// room is taken from below it: the corner folds to its one row, and past that the lane scrolls. Until 2026-12-24 an
// unfolded tray lifted the cut instead: six cards came back over the routine whose runs were asked for, and it landed
// 650px further down, out of sight.
//
// Read off layout offsets, not boxes on screen: a card sliding to its new place (fold.ts) is already there in the layout.

// FINISHED'S ROUTINES ARE NEVER CUT (laneGroups.isRoutine): one row per automation, standing at the foot of the lane's own
// cards (AgentsView's `data-routines` block), so the lane's own cards give way for them as they do for the corner. As the
// block opens or shuts, for as much of it as it is on its way to, so the cards go or come back in that same move. What was
// done on a person's yes stands under them as a second such block (laneGroups.ts `settled`), and the two are read as one.
const FOOT = `[data-routines]`;
// A line of that second block (features/asks/AnsweredRows.vue), and one open to its report or on its way there or back: like
// a tray's rows, what it takes past its one row cuts no card.
const LINE = `[data-answered-ask]`;
const LINE_TURNED = `[data-answered-open], [${FOLDS_TO}]`;
const LINE_TITLE = `[data-answered-title]`;
// A card's tray (ChildRows), and the box in it that opens and shuts; the rest of a tray is drawn under any card.
export const TRAY = `data-tray`;
const TRAY_FOLD = `[data-tray-fold]`;
/** What stands in a tray, by selector: what folds there decides no cut. */
export const IN_TRAY = `[${TRAY}] *`;
// What pressing a row opens under it at the least: a tray of one line (ChildRows' fold row in its padding).
const SHUT_TRAY_REM = 2.25;
// The card list's own bottom padding (AgentsView's `pb-2.5`), between the last card and the "N earlier" row; and that
// row's height, until one is drawn to measure.
const LIST_PAD_PX = 10;
const TAIL_PX = 34;
// Layout offsets are whole pixels, so two of them may disagree by one.
const ROUNDING_PX = 1;

/** Finished as it is laid out, from its own top edge (px), as if every tray in it were shut. */
export interface LaneReading {
    // Where the first thing in the lane starts, and each of its own cards' feet, top to bottom.
    readonly start: number;
    readonly feet: readonly number[];
    // The routines' block and the gap over it; no height without any.
    readonly gap: number;
    readonly routines: number;
    // What its open trays add: under each card, and in the routines' block.
    readonly opened: readonly number[];
    readonly routinesOpened: number;
    // The room kept for one shut tray; none where no row has one.
    readonly spare: number;
}

export interface LaneRoomLines {
    // The corner's top edge drawn whole, and folded to its one row.
    readonly full: number;
    readonly slim: number;
}

export interface TailRow {
    // The "N earlier" row's height where it is a row under the cards (a tile board), and whether the lane's window folds
    // cards away already, so it is drawn whatever is cut.
    readonly height: number | undefined;
    readonly folded: boolean;
}

// How many of the lane's own cards stand whole above `line`, never skipping one to show a later one.
const cardsAbove = (lane: LaneReading, line: number, tail: TailRow): number => {
    const foot = line + ROUNDING_PX - (lane.routines === 0 ? 0 : lane.gap + lane.routines) - lane.spare;
    const tailed = tail.height !== undefined && (tail.folded || lane.feet.some((bottom) => bottom > foot));
    const floor = foot - LIST_PAD_PX - (tailed ? (tail.height ?? 0) : 0);
    const from = lane.feet.findIndex((bottom) => bottom > floor);
    return from === -1 ? lane.feet.length : from;
};

export interface LaneFit {
    // How many of the lane's own cards to draw.
    readonly keep: number;
    // Whether the corner gives the lane its height, and whether it does so at rest, with every tray shut.
    readonly gives: boolean;
    readonly cramped: boolean;
}

export const fitLane = (lane: LaneReading, lines: LaneRoomLines, tail: TailRow): LaneFit => {
    const whole = cardsAbove(lane, lines.full, tail);
    // Too little room for even the routines, or for a lane without any to show one card: the corner stands folded at rest,
    // and the lane is cut to what that leaves. The routines ran on under the corner before, where nothing could reach them.
    const cramped =
        lane.routines > 0
            ? lane.start + lane.routines + lane.spare + LIST_PAD_PX > lines.full + ROUNDING_PX
            : lane.feet.length > 0 && whole === 0;
    const keep = !cramped ? whole : Math.max(lane.routines > 0 ? 0 : 1, cardsAbove(lane, lines.slim, tail));
    const cards = keep === 0 ? lane.start : (lane.feet[keep - 1] ?? 0) + (lane.routines === 0 ? 0 : lane.gap);
    const opened = lane.opened.slice(0, keep).reduce((sum, height) => sum + height, lane.routinesOpened);
    return { keep, cramped, gives: cramped || cards + lane.routines + opened + LIST_PAD_PX > lines.full + ROUNDING_PX };
};

// A card on its way off the lane (AgentsView's `lane` leave) has left the column already: counted, it kept the card taking
// its place out until its fade was over, and the routines went up and came back down.
const LEAVING = `lane-leave-active`;
/** The lane's own cards, drawn or cut. */
export const unitsIn = (box: HTMLElement): HTMLElement[] =>
    [...box.querySelectorAll<HTMLElement>(`[data-fold-unit], [data-fit-unit]`)].filter(
        (unit) => unit.closest(FOOT) === null && !unit.classList.contains(LEAVING),
    );

// What the open trays under `root` take of the layout now. One folding shut has left the flow already (fold.ts trayFold).
const traysIn = (root: HTMLElement): number =>
    [...root.querySelectorAll<HTMLElement>(`[${TRAY}]:not([${FOLD_PICTURE}] *)`)].reduce((sum, tray) => {
        const fold = tray.querySelector<HTMLElement>(`:scope > ${TRAY_FOLD}`);
        if (fold === null || fold.style.position === `absolute`) {
            return sum;
        }
        // Alone in its tray, it brought the tray's own padding with it.
        return sum + (tray.childElementCount === 1 ? tray : fold).offsetHeight;
    }, 0);

// To the fraction of a pixel: what a line adds is taken off the block it stands in, and in whole pixels the two were half a
// pixel apart open and shut, which at the edge of fitting took a card out for it.
const exactly = (el: HTMLElement): number => el.getBoundingClientRect().height;

// What the turned lines under `root` take past the one row each is when shut: of the layout now, and once they have come to
// rest. Measured against that row, and not as a report and the rest of its title, which are no measure of a line on the way:
// one shutting still holds a picture of the report it has let go of, and one opening a report that has since loaded to more
// than it set off for. Counted as the report until 2027-01-01, a line shutting gave the lane all that room once over: cards
// came back, the routines went down for them, and both returned.
const linesIn = (root: HTMLElement): { readonly now: number; readonly rest: number } => {
    let [now, rest] = [0, 0];
    for (const line of root.querySelectorAll<HTMLElement>(`${LINE}:not([${FOLD_PICTURE}] *)`)) {
        const press = line.querySelector<HTMLElement>(`[aria-expanded]`);
        const title = line.querySelector<HTMLElement>(LINE_TITLE);
        // The rows of its fold, as tall as they are whatever the fold shows of them yet.
        const rows = press?.parentElement;
        if (!press || !title || !rows || line.querySelector(LINE_TURNED) === null) {
            continue;
        }
        const wraps = Math.max(1, Math.round(exactly(title) / Number.parseFloat(getComputedStyle(title).lineHeight)) || 1);
        const shut = exactly(press) - (exactly(title) * (wraps - 1)) / wraps;
        now += exactly(line) - shut;
        rest += exactly(rows) - foldingBy(rows) - shut;
    }
    return { now, rest };
};

// The blocks at the lane's foot as the one they are cut for: where they start, how tall they come to rest with every tray and
// line in them shut, and what those take past that once they have come to rest.
const readFoot = (box: HTMLElement): { readonly top: number | undefined; readonly height: number; readonly opened: number } => {
    const blocks = [...box.querySelectorAll<HTMLElement>(FOOT)];
    const first = blocks[0];
    const last = blocks.at(-1);
    if (first === undefined || last === undefined) {
        return { top: undefined, height: 0, opened: 0 };
    }
    const sum = (of: (block: HTMLElement) => number): number => blocks.reduce((total, block) => total + of(block), 0);
    const top = layoutTop(first);
    const trays = sum(traysIn);
    const lines = blocks.map(linesIn);
    const linesNow = lines.reduce((total, { now }) => total + now, 0);
    // What the blocks' own folds have yet to travel: what is in a tray or a line is in those already.
    const folding = sum((block) => foldingBy(block, `:not(${IN_TRAY}, ${LINE} *)`));
    return {
        top,
        height: layoutTop(last) + exactly(last) - top - trays - linesNow - folding,
        opened: trays - sum((block) => foldingBy(block, IN_TRAY)) + lines.reduce((total, { rest }) => total + rest, 0),
    };
};

const readLane = (box: HTMLElement, units: readonly HTMLElement[]): LaneReading => {
    const origin = layoutTop(box.closest<HTMLElement>(`[data-lane]`) ?? box);
    const foot = readFoot(box);
    // What a fold in it has yet to travel: on a card's face (its notices), and in its tray.
    const folds = units.map((unit) => {
        const tray = foldingBy(unit, IN_TRAY);
        return { tray, face: foldingBy(unit) - tray };
    });
    let above = 0;
    const feet = units.map((unit, at) => {
        above += traysIn(unit) + folds[at]!.face;
        return layoutTop(unit) + unit.offsetHeight - origin - above;
    });
    const footTop = foot.top === undefined ? 0 : foot.top - origin;
    const first = units[0];
    const rem = Number.parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
    return {
        start: first === undefined ? footTop : layoutTop(first) - origin,
        feet,
        gap: foot.top === undefined || feet.length === 0 ? 0 : footTop - above - (feet.at(-1) ?? 0),
        routines: foot.height,
        // Where a list folding in one will come to rest, not where it passes.
        opened: units.map((unit, at) => traysIn(unit) - folds[at]!.tray),
        routinesOpened: foot.opened,
        spare: box.querySelector(`[${TRAY}]`) === null ? 0 : SHUT_TRAY_REM * rem,
    };
};

/** The corner's top edge as it stands, from the lane's own: the foot of the card box above it. */
export const boxFoot = (box: HTMLElement): number => layoutTop(box) + box.offsetHeight - layoutTop(box.closest<HTMLElement>(`[data-lane]`) ?? box);

const tailOf = (box: HTMLElement, tailRow: boolean, folded: boolean): TailRow => ({
    height: tailRow ? (box.querySelector<HTMLElement>(`[data-fit-tail]`)?.offsetHeight ?? TAIL_PX) : undefined,
    folded,
});

/** Shows every card the fit took out. */
export const showCards = (box: HTMLElement): void => {
    settleEdge(box);
    const wereOut = unitsIn(box).filter(isOut);
    wereOut.forEach(layBack);
    giveBack(wereOut);
};

export interface LaneCut extends LaneFit {
    readonly cut: number;
    // The cards drawn and what stands under them, for the next cut to move from (cutMotion.ts).
    readonly seen: ReadonlySet<HTMLElement>;
}

/** Draws the cards that fit and takes out the rest (`cut` of them): every one is shown and measured, in one frame before it paints. */
export const cutCards = (box: HTMLElement, lines: LaneRoomLines, folded: boolean, tailRow: boolean, seen: ReadonlySet<HTMLElement>): LaneCut => {
    const units = unitsIn(box);
    const below = belowIn(box);
    const tops = topsOf(below, seen);
    const foot = tops.size === 0 ? footDrawn(box, units, seen) : undefined;
    const held = liftEdge(box);
    const onTheWay = (unit: HTMLElement): boolean => faintness(unit) !== undefined || held?.crossing.has(unit) === true;
    const wereOut = new Set(units.filter(isOut));
    wereOut.forEach(layBack);
    const fit = fitLane(readLane(box, units), lines, tailOf(box, tailRow, folded));
    const kept = units.slice(0, fit.keep);
    const out = units.slice(fit.keep);
    const going = out.filter((unit) => onTheWay(unit) || (seen.has(unit) && !wereOut.has(unit)));
    const coming = kept.filter((unit) => wereOut.has(unit) || onTheWay(unit));
    out.filter((unit) => !going.includes(unit)).forEach(drop);
    if (travelEdge(box, { held, going, coming, faintness, last: kept.findLast((unit) => !coming.includes(unit)), tops, foot })) {
        [...going, ...coming].forEach(handOver);
    } else {
        takeOut(going);
        giveBack(coming);
        if (coming.length > 0 || out.some((unit) => !wereOut.has(unit))) {
            slideHome(tops);
        }
    }
    return { ...fit, cut: out.length, seen: new Set([...kept, ...below]) };
};

// One frame of a drag: takes out the cards that have stopped fitting, and gives none back (that waits for the full read
// once the hand rests, which can show every card to measure it). It reads only the layout the frame draws anyway and
// writes only when a card crosses, so the drag keeps its frames.
export const trimCards = (box: HTMLElement, folded: boolean, tailRow: boolean): number => {
    settleEdge(box);
    const units = unitsIn(box);
    const shown = units.filter((unit) => !isOut(unit));
    const line = boxFoot(box);
    const keep = cardsAbove(readLane(box, shown), line, tailOf(box, tailRow, folded || shown.length < units.length));
    shown.slice(keep).forEach(drop);
    return units.length - keep;
};
