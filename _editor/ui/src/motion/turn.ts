import { nextTick } from "vue";
import { answeredSince } from "../components/feedback/regionsOut.js";
import { arrive, isScreenWhole, picturesPlaying, screenNow, screenWhole, within } from "./arrival.js";
import { lessMotion } from "./choice.js";
import { scrollPort } from "./fold.js";
import { keepDrawn } from "./keepDrawn.js";
import { PRESSABLE, pressThrough } from "./pressThrough.js";

// ONE SCREEN TURNS INTO THE NEXT, WITH WHAT GOES FROM ONE TO THE OTHER CARRIED THERE. Where nothing does, a view gives way to
// the next on a <Stage> (./stage.ts), which costs no picture of the window; this is for a card that opens into its page, a
// panel that folds, the chat going out beside the assistant, a phone's pages (2026-12-31, the owner: every view, not the board
// and the assistant alone). The screen being left is held until the one opened is drawn, then fades off it, as one view
// transition (../styles/turn.css says how it gives way). What both show is the same pixels in both, so it does not change
// at all, and needs no word from anybody. Four things do, each worn by the element itself:
//
//   data-turn-as="device:ada:mark" a part of one thing on two screens: a card's mark, and the head of the page it opens has it
//                                  too. It travels.
//   data-turn-after="device:ada"   what that thing would cross just before it lands (the line under its name), or what says
//                                  something of it (its state): it comes up once the thing is there.
//   data-turn-live                 stands on both and moves by itself (an index whose plate glides, a strip of tabs whose
//                                  rule does): shown as it is, never through a picture of how it was.
//   data-turn-panel="chat@right"   a panel by its name and the edge it folds into, for the turn that folds it: it goes out
//                                  by that edge and comes in from it, while the page takes the room or gives it back.
//
// A SCREEN OPENED FOR THE FIRST TIME TURNS AS ONE SEEN BEFORE DOES: the picture of the screen being left stands still over it
// while its code, its answers and its pictures come in and are drawn (./arrival.ts), and only then gives way, once. What is
// live is seen through it, so the rail's plate and a strip's rule go where they were pressed to at once. A screen says nothing
// for it: <Await> and every read, lazy view and lazy section say so for themselves. One that is not whole in time is opened
// with its placeholders up.
//
// WHAT IS ASKED FOR WHILE ONE IS UNDER WAY never cuts it off: half a screen changed in one frame, and a page nobody had seen
// yet stood there half made (2027-01-01). Under the picture it changes what is being made ready; while that plays, it arrives
// at once and the next begins from there. And nothing the picture shows of the page may go from under it (./keepDrawn.ts).
//
// WHAT EARNS ONE: a press that puts something else on the screen, or takes a panel off it. Not what is typed, a list a poll
// refreshed, a tab walked with the keyboard: those come many times a minute, and are answered in the frame they are asked.
//
// Only opacity and transform move, on pictures the browser has already taken, so the page opened can be as busy as it likes
// underneath. A browser without view transitions, and a reader who wants less motion, get the finished screen at once.

export const TURN_AS = `data-turn-as`;
export const TURN_AFTER = `data-turn-after`;
export const TURN_LIVE = `data-turn-live`;
export const TURN_PANEL = `data-turn-panel`;

/** Where something stands on one of the two screens. */
export type Box = Pick<DOMRect, `left` | `top` | `width` | `height`>;
/** The same for all that moves, by the name it is captured under. */
export type Boxes = ReadonlyMap<string, Box>;
export type Parts = ReadonlyMap<string, HTMLElement>;

/** The way one thing goes between the two screens, as its group's own keyframes. */
export interface Move {
    readonly name: string;
    readonly frames: Keyframe[];
}

/** A screen's picture cut to the page it is of, as an `inset()`. */
export interface Cut {
    readonly of: `old` | `new`;
    readonly to: string;
}

export interface TurnOptions {
    /** How the rest gives way (turn.css), `page` by default: a dissolve. */
    readonly way?: string;
    /** The panel (`data-turn-panel`) this folds, or brings back. */
    readonly panel?: string;
    /** What moves beside what the page has marked, on the screen left and on the one opened, by the name to capture it under. */
    readonly parts?: (opened: boolean) => Parts;
    /** How it moves. */
    readonly moves?: (was: Boxes, is: Boxes) => readonly Move[];
    /** Whether the page stands where `moves` was to go: a second press may have gone on from there, or back, by now. */
    readonly leads?: () => boolean;
    /** Off, nothing marked is told apart: the two screens move as wholes (a phone's pages). */
    readonly marks?: boolean;
    /** Of the narrower of the two screens, drawn over the other: how much of its picture is cut off, where it has nothing. */
    readonly cut?: (was: Boxes, is: Boxes) => Cut | undefined;
    /** How long the screen being left may stand for what the one opened still waits for, past the change itself. */
    readonly hold?: number;
    /** Once nothing moves any more, by this turn or one that took its place. */
    readonly over?: () => void;
}

// Long enough to follow a thing across the window, on the house curve, which has it most of the way there by the first third.
const MOVE: KeyframeAnimationOptions = { duration: 340, easing: `cubic-bezier(0.22, 1, 0.36, 1)`, fill: `both` };
// Of a mark and a name, which are small: there before the eye goes looking for them.
const TRAVEL: KeyframeAnimationOptions = { ...MOVE, duration: 280 };
const AFTER: KeyframeAnimationOptions = { duration: 120, delay: 130, easing: `ease-out`, fill: `both` };
// What only the screen being left has goes out with it (turn.css, --turn-fade).
const FADE: KeyframeAnimationOptions = { duration: 120, easing: `ease-out`, fill: `both` };
// A large part of it that was to move and stands on both after all goes when the rest has gone: at the same time, the ground
// under it came through the two halves of it.
const LAST: KeyframeAnimationOptions = { ...FADE, delay: 120 };
// What is under way when something else is asked for is over in this: three frames, in which it is still seen to arrive.
const HURRY_MS = 50;
// Nothing moving: what it says is so for as long as the turn is.
const HELD: KeyframeAnimationOptions = { duration: 0, fill: `forwards` };
// A browser that has not taken its picture of the screen by now is not going to: the change is made without it.
const CAPTURE_WAIT_MS = 300;
// A change that never settles (a navigation that threw) does not keep the picture of the old screen up.
const CHANGE_WAIT_MS = 1_000;
// What travels from one screen to the other has to be on the second by the time the browser takes its picture of it, and so has
// a panel that is to come in, whose code is only now fetched the first time: that waits a moment for an answer. The page stands still meanwhile, so it is a moment only.
const ANSWER_WAIT_MS = 110;
// How long the old screen stands for what the new one still waits for, after which the new one says by itself that it is
// loading. Most first answers are in by then, and up to half a second a screen that stays reads as one being opened.
const HOLD_MS = 500;
// Placeholders a turn opened onto are seen for this long at least, the turn included: taken down in the middle of it, they were
// a flash of grey and nothing else.
const STANDS_MS = 260;
// What a press may wait for the browser to take its picture of the screen that is up. A machine slower than this at it twice
// running puts the next screens up at once, and is asked again a while later: it may only have been busy. Of that picture
// alone: the one of the screen opened takes as long as that screen takes to be drawn, turn or none, and counted in, two first
// visits running had the turns off for the next two minutes, in which a screen not seen before changed up to eight times.
const PICTURE_MS = 150;
const SLOW_FOR_MS = 120_000;
// Marks past this many are a list of things, none of them the one pressed.
const FEW = 8;

const NAME = `view-transition-name`;

// The browser's own pictures wait for it. Something else asking to turn meanwhile is the same press seen twice (a tab whose
// pick is an address), and changes the screen within this one.
let joining: Promise<unknown>[] | undefined;
let turning: ViewTransition | undefined;
// Of the turn whose picture is still being taken: what was asked for since, made right after what it was asked for.
let asked: (() => Promise<unknown>)[] | undefined;
// The turn whose screen is being made or waited for, under the picture of the one left; and ends that wait.
let opening: symbol | undefined;
let letGo: (() => void) | undefined;
let letGoAt = Number.NEGATIVE_INFINITY;
let isJoined = false;
// What could be pressed on the screen left, and where: what its picture shows.
let stood: readonly { readonly el: Element; readonly box: DOMRect }[] = [];
// What is to be put back once the last of them is over.
let owed: (() => void)[] = [];

const root = (): HTMLElement => document.documentElement;

let slow = 0;
let slowUntil = 0;
const tookFor = (ms: number): void => {
    slow = ms > PICTURE_MS ? slow + 1 : 0;
    if (slow > 1) {
        slow = 0;
        slowUntil = performance.now() + SLOW_FOR_MS;
    }
};

/** Has the turn under way arrive at once. Settles when the page is back: also where the browser says nothing of it. */
const hurry = (): Promise<unknown> => {
    for (const one of picturesPlaying()) {
        const left = Number(one.effect?.getComputedTiming().endTime) - Number(one.currentTime);
        if (left > HURRY_MS) {
            one.updatePlaybackRate(left / HURRY_MS);
        }
    }
    return within(turning?.finished ?? Promise.resolve(), HURRY_MS * 4);
};

/** Has the turn that plays arrive, for one that is to follow it: the browser has room for one, and drops the other where it is. */
export const turnDone = async (): Promise<void> => {
    const last = turning;
    if (last === undefined || asked !== undefined || joining !== undefined || isOpening()) {
        return;
    }
    await hurry();
    if (turning === last) {
        endTurn();
        turning = undefined;
    }
};

// A window out of sight needs no word here: the browser makes the change there and skips the rest.
export const canTurn = (): boolean => typeof document.startViewTransition === `function` && performance.now() >= slowUntil && !lessMotion();

/** Whether a screen is turning now: what announces itself as it is drawn (a cover, an entrance) has no need to. */
export const isTurning = (): boolean => joining !== undefined || turning !== undefined;

/** Whether the screen on the page is out of sight, under the picture of the one a turn is leaving. */
export const isOpening = (): boolean => opening !== undefined;

/** How much longer a placeholder that a turn opened onto is to stand: not at all while nobody has seen it. */
export const standsFor = (): number => (isOpening() ? 0 : Math.max(0, STANDS_MS - (performance.now() - letGoAt)));

const settleOwed = (): void => {
    const all = owed;
    owed = [];
    all.forEach((put) => put());
};

const NEVER = new Promise(() => undefined);
const aTask = (): Promise<unknown> => within(NEVER, 0);

// A picture of a thing knows nothing of what cut or covered it on its page, so one scrolled halfway under a bar would come
// out over that bar: only what is seen whole is told apart, inside the box it scrolls in and the window.
const isWhole = (el: HTMLElement, { left, top, width, height }: Box): boolean => {
    const port = scrollPort(el)?.getBoundingClientRect();
    return (
        left >= Math.max(0, port?.left ?? 0) - 1 &&
        top >= Math.max(0, port?.top ?? 0) - 1 &&
        left + width <= Math.min(globalThis.innerWidth, port?.right ?? Number.POSITIVE_INFINITY) + 1 &&
        top + height <= Math.min(globalThis.innerHeight, port?.bottom ?? Number.POSITIVE_INFINITY) + 1
    );
};
// Asked of the screen being left alone: while the next one is made, the browser finds nothing under any point.
const isUncovered = (el: HTMLElement, { left, top, width, height }: Box): boolean =>
    [top + 1, top + height / 2, top + height - 1].every((y) => el.contains(document.elementFromPoint?.(left + width / 2, y) ?? el));
const isDrawn = (el: HTMLElement, box: Box): boolean => box.width > 0 && box.height > 0 && el.closest(`[inert]`) === null;

// What was pressed last, for telling the card that is opened from the ones beside it. A key's press is on what has focus.
let pressed: Element | undefined;
let isKeyed = false;
/** Whether what happens now was asked for with a key: seen in the frame it is ready, since such presses follow each other fast. */
export const isByKey = (): boolean => isKeyed;
globalThis.document?.addEventListener(
    `pointerdown`,
    ({ target }) => {
        pressed = target instanceof Element ? target : undefined;
        isKeyed = false;
    },
    { capture: true, passive: true },
);
globalThis.document?.addEventListener(
    `keydown`,
    () => {
        pressed = undefined;
        isKeyed = true;
        // What is typed is to be seen as it is typed, not a moment later. A key that only goes somewhere else is not that.
        if (document.activeElement?.matches(`input, textarea, select, [contenteditable=""], [contenteditable="true"]`) === true) {
            letGo?.();
        }
    },
    { capture: true, passive: true },
);
const pressedIn = (marks: readonly HTMLElement[]): readonly HTMLElement[] => {
    const at = pressed ?? document.activeElement;
    // The whole of the card, whichever of its words the pointer was on.
    for (let holder = at?.closest(`a, button, [role="button"]`) ?? at; holder !== null && holder !== document.body; holder = holder.parentElement) {
        const own = marks.filter((mark) => holder?.contains(mark));
        if (own.length > 0) {
            return own.length <= FEW ? own : [];
        }
    }
    return [];
};

// One element, one key, for as long as it lives: what stands on both screens is the same element there.
const keys = new WeakMap<Element, string>();
let minted = 0;
const keyOf = (el: Element): string => {
    const known = keys.get(el) ?? `turn-of-${(minted += 1)}`;
    keys.set(el, known);
    return known;
};

type Marked = Map<string, { readonly el: HTMLElement; readonly box: Box }>;

/** What the page has marked, by what it is on both screens. `of` is what the other one had: nothing else needs a name. */
const markedNow = (of?: ReadonlySet<string>): Marked => {
    const found: Marked = new Map();
    const add = (key: string, el: HTMLElement, stays: boolean): void => {
        const box = el.getBoundingClientRect();
        const isTold = (of?.has(key) ?? true) && !found.has(key) && isDrawn(el, box) && isWhole(el, box);
        if (isTold && (!stays || of !== undefined || isUncovered(el, box))) {
            found.set(key, { el, box });
        }
    };
    const marks = [...document.querySelectorAll<HTMLElement>(`[${TURN_AS}]`)];
    // Of a list of cards the one pressed travels; of a page's own head, all it has.
    const own = of === undefined ? pressedIn(marks) : marks;
    const chosen = own.length > 0 ? own : marks.length <= FEW ? marks : [];
    // Nothing is asked of what lies over a card's mark: its press may be a link stretched across all of it.
    chosen.forEach((el) => add(`as:${el.getAttribute(TURN_AS)}`, el, false));
    // Of a thing by the name before its part: `device:ada-pc` of `as:device:ada-pc:mark`.
    const travelling = new Set(of === undefined ? [] : [...found.keys()].map((key) => key.slice(`as:`.length, key.lastIndexOf(`:`))));
    if (travelling.size > 0) {
        document.querySelectorAll<HTMLElement>(`[${TURN_AFTER}]`).forEach((el) => {
            const box = el.getBoundingClientRect();
            if (travelling.has(el.getAttribute(TURN_AFTER) ?? ``) && isDrawn(el, box) && isWhole(el, box)) {
                found.set(`after:${found.size}`, { el, box });
            }
        });
    }
    document.querySelectorAll<HTMLElement>(`[${TURN_LIVE}]`).forEach((el) => add(keyOf(el), el, true));
    return found;
};

const sizeOf = (el: HTMLElement): number => Number.parseFloat(getComputedStyle(el).fontSize) || 1;
const isWords = (el: HTMLElement): boolean => el.childElementCount === 0 && (el.textContent ?? ``) !== ``;
const at = (left: number, top: number, scale = 1): Keyframe => ({ transform: `translate(${left}px, ${top}px) scale(${scale})` });

// One thing on two screens, drawn as the opened one has it all the way: from the size and the place it had on the other,
// middle on middle, since words and marks of two sizes share a middle line and not a top one.
const travel = (was: { readonly box: Box; readonly size: number }, is: { readonly box: Box; readonly size: number }, words: boolean): Keyframe[] => {
    const scale = words ? was.size / is.size : was.box.height / is.box.height;
    return [at(was.box.left, was.box.top + (was.box.height - is.box.height * scale) / 2, scale), at(is.box.left, is.box.top)];
};

// THE ONE PANEL THAT FOLDS, captured under one name: it slides behind its own edge, in a box that stays where it stood, so it
// never crosses what is beside it (the rail, the chat).
const PANEL = `turn-panel`;
interface Panel {
    readonly el: HTMLElement;
    readonly edge: string;
    readonly box: Box;
    /** How it is cut while it slides: behind its own edge, by the corners of the page it stands in, its shade left out. */
    readonly clip: string;
}
// What a column casts beside it (`.ui-pane-edge` in ../styles/utilities.css, `.side-over` in the shell's iconRail.css): it
// goes with the column, all the way out.
const SHADE = `1.25rem`;
// The side of a panel away from the edge it folds into, and the two corners there; both go round from the top.
const INNER: Readonly<Record<string, readonly [side: number, ...corners: number[]]>> = { left: [1, 1, 2], right: [3, 3, 0], bottom: [0, 0, 1], top: [2, 2, 3] };
const NONE = [0, 0, 0, 0];
interface Cutting {
    /** What of the panel is past the page's edge, each side from the top round. */
    readonly past: readonly number[];
    /** The page's corners where the panel fills them, across and down. */
    readonly across: readonly number[];
    readonly down: readonly number[];
}
// What the page a panel stands in cuts off it, which its picture knows nothing of: square, and as long as it is, it would lie
// over the page's round corners and over what shows behind them (the rail) for as long as it slides.
const cutBy = (el: HTMLElement, { left, top, width, height }: Box): Cutting => {
    for (let page = el.parentElement; page !== null; page = page.parentElement) {
        const style = getComputedStyle(page);
        const px = (value: string): number => Number.parseFloat(value) || 0;
        const round = [style.borderTopLeftRadius, style.borderTopRightRadius, style.borderBottomRightRadius, style.borderBottomLeftRadius].map(px);
        if (style.overflowX === `visible` || round.every((radius) => radius === 0)) {
            continue;
        }
        const own = page.getBoundingClientRect();
        const [over, end, under, start] = [px(style.borderTopWidth), px(style.borderRightWidth), px(style.borderBottomWidth), px(style.borderLeftWidth)];
        // Past the edge above nought, short of it below: within a pixel is at it.
        const past = [own.top + over - top, left + width - own.right + end, top + height - own.bottom + under, own.left + start - left];
        const [atTop, atRight, atBottom, atLeft] = past.map((by) => by > -1) as [boolean, boolean, boolean, boolean];
        const isIn = [atTop && atLeft, atTop && atRight, atBottom && atRight, atBottom && atLeft];
        // Inside its border a round corner is that much less round, each way by the border on that side.
        const inside = (borders: readonly number[]): number[] => round.map((radius, corner) => (isIn[corner] === true ? Math.max(0, radius - (borders[corner] ?? 0)) : 0));
        return { past: past.map((by) => (by < 1 ? 0 : by)), across: inside([start, end, end, start]), down: inside([over, over, under, under]) };
    }
    return { past: NONE, across: NONE, down: NONE };
};
const clipOf = (el: HTMLElement, box: Box, edge: string): string => {
    const { past, across, down } = cutBy(el, box);
    const [inner, ...corners] = INNER[edge] ?? [-1];
    // Filled to the page's own round side, it casts nothing there.
    const isRound = corners.some((corner) => across[corner] !== 0);
    const sides = past.map((by, side) => (side === inner && !isRound ? `-${SHADE}` : `${by}px`));
    const radii = (round: readonly number[]): string => round.map((radius) => `${radius}px`).join(` `);
    return `inset(${sides.join(` `)} round ${radii(across)} / ${radii(down)})`;
};
const panelNow = (panel: string): Panel | undefined => {
    for (const el of document.querySelectorAll<HTMLElement>(`[${TURN_PANEL}^="${panel}@"]`)) {
        const box = el.getBoundingClientRect();
        if (isDrawn(el, box)) {
            const edge = el.getAttribute(TURN_PANEL)?.slice(panel.length + 1) ?? ``;
            return { el, box, edge, clip: clipOf(el, box, edge) };
        }
    }
    return undefined;
};
const OUT: Readonly<Record<string, string>> = {
    left: `translateX(calc(-100% - ${SHADE}))`,
    right: `translateX(calc(100% + ${SHADE}))`,
    bottom: `translateY(calc(100% + ${SHADE}))`,
    top: `translateY(calc(-100% - ${SHADE}))`,
};
/** What of the page stands behind a panel, cut from the picture of the narrower page: there only the wider one is drawn. */
const behind = ({ edge, box: { left, top, width, height } }: Panel): string => {
    const cuts: Readonly<Record<string, string>> = {
        left: `0 0 0 ${left + width}px`,
        right: `0 ${globalThis.innerWidth - left}px 0 0`,
        bottom: `0 0 ${globalThis.innerHeight - top}px 0`,
        top: `${top + height}px 0 0 0`,
    };
    return `inset(${cuts[edge] ?? `0`})`;
};

interface Side {
    readonly own: Parts;
    readonly marked: Marked;
    readonly sizes: ReadonlyMap<string, number>;
    readonly boxes: Boxes;
    readonly panel: Panel | undefined;
    readonly clear: () => void;
}

/** The same things where they stand now: an answer may have moved what the screen opened has of them. */
const measured = (side: Side): Side => ({
    ...side,
    marked: new Map([...side.marked].map(([key, { el }]) => [key, { el, box: el.getBoundingClientRect() }] as const)),
    boxes: new Map([...side.own].map(([key, el]) => [key, el.getBoundingClientRect()] as const)),
});

/**
 * Makes `change` and turns the screen it leaves into the one it makes. Without a turn (see `canTurn`) it is made in this
 * very call. A change that is a promise is waited for, a moment at most. Settles once the change is on the page.
 */
export const turn = (change: () => unknown, { panel, way = panel === undefined ? `page` : `panel`, parts, moves, leads, cut, marks = panel === undefined, hold = HOLD_MS, over }: TurnOptions = {}): Promise<void> => {
    // It is over where that one is; one that follows it is not.
    if (turning === undefined || asked !== undefined || joining !== undefined || isOpening()) {
        owed.push(...(over === undefined ? [] : [over]));
    }
    if (asked !== undefined) {
        const waiting = asked;
        return new Promise((resolve) => void waiting.push(() => Promise.resolve(change()).finally(resolve)));
    }
    if (joining !== undefined) {
        const joined = Promise.resolve(change());
        joining.push(joined);
        return joined.then(() => undefined);
    }
    // So does a page that sends on to another as it opens (an old address, a list that opens its first thing): nobody has seen it.
    // Nor what was pressed meanwhile on what stands on both: the picture goes on standing, for what this one waits for.
    if (isOpening()) {
        isJoined = true;
        return Promise.resolve(change()).then(() => undefined);
    }
    if (turning !== undefined) {
        return turnDone().then(() => turn(change, { panel, way, parts, moves, leads, cut, marks, hold, over }));
    }
    if (!canTurn()) {
        const made = Promise.resolve(change());
        settleOwed();
        return made.then(() => undefined);
    }
    // Named for the one capture it is in: a name kept is a stacking context kept. Every box is read before anything is written.
    const name = (opened: boolean, of?: ReadonlySet<string>): Side => {
        const own = parts?.(opened) ?? new Map<string, HTMLElement>();
        const marked: Marked = marks ? markedNow(of) : new Map();
        const folding = panel === undefined ? undefined : panelNow(panel);
        const boxes = new Map([...own].map(([key, el]) => [key, el.getBoundingClientRect()] as const));
        const sizes = new Map([...marked].flatMap(([key, { el }]) => (key.startsWith(`as:`) ? [[key, sizeOf(el)] as const] : [])));
        own.forEach((el, key) => el.style.setProperty(NAME, key));
        folding?.el.style.setProperty(NAME, PANEL);
        marked.forEach(({ el }, key) => el.style.setProperty(NAME, nameOf(key)));
        return {
            own,
            marked,
            sizes,
            boxes,
            panel: folding,
            clear: () => {
                folding?.el.style.removeProperty(NAME);
                own.forEach((el) => el.style.removeProperty(NAME));
                marked.forEach(({ el }) => el.style.removeProperty(NAME));
            },
        };
    };
    const names = new Map<string, string>();
    const nameOf = (key: string): string => {
        const known = names.get(key) ?? (key.startsWith(`turn-of-`) ? key : `turn-as-${names.size}`);
        names.set(key, known);
        return known;
    };

    const html = root();
    const before = screenNow();
    stood = [...document.querySelectorAll(PRESSABLE)].map((el) => ({ el, box: el.getBoundingClientRect() }));
    const left = name(false);
    const travels = parts !== undefined || [...left.marked.keys()].some((key) => key.startsWith(`as:`));
    let opened: Side | undefined;
    let made: Promise<unknown> | undefined;
    let playing: Animation[] = [];
    const mineAsked: (() => Promise<unknown>)[] = [];
    const makeAll = async (): Promise<void> => {
        asked = undefined;
        await Promise.resolve(change()).catch(() => undefined);
        for (const next of mineAsked) {
            // oxlint-disable-next-line no-await-in-loop -- one after the other, as they were asked for
            await next().catch(() => undefined);
        }
    };
    const make = (): Promise<unknown> => (made ??= makeAll());
    html.dataset[`turn`] = way;

    const run = (pseudoElement: string, frames: Keyframe[], timing = MOVE): void => void playing.push(html.animate(frames, { ...timing, pseudoElement }));
    const group = (of: string): string => `::view-transition-group(${of})`;
    const still = (pseudoElement: string, frame: Keyframe): void => run(pseudoElement, [frame, frame], HELD);

    // What the screen opened had under these names, and has no more: an answer drew it anew, or a press went on elsewhere.
    const gone = new Set<string>();
    let giveBack: (() => void) | undefined;
    const called = ({ own, marked, panel: folding }: Side): readonly (readonly [string, HTMLElement])[] => [
        ...own,
        ...(folding === undefined ? [] : [[PANEL, folding.el] as const]),
        ...[...marked].map(([key, { el }]) => [nameOf(key), el] as const),
    ];
    const isOff = (): boolean => leads?.() === false || [...(opened?.own.keys() ?? [])].some((of) => gone.has(of));
    const hide = (of: string): void => still(`::view-transition-new(${of})`, { opacity: 0 });
    // As it was on the screen left.
    const standIn = (of: string): void => {
        playing.forEach((one) => (one.effect as KeyframeEffect | null)?.pseudoElement?.endsWith(`(${of})`) === true && one.cancel());
        hide(of);
        const box = left.boxes.get(of) ?? [...left.marked].find(([key]) => nameOf(key) === of)?.[1].box ?? (of === PANEL ? left.panel?.box : undefined);
        if (box !== undefined) {
            still(group(of), at(box.left, box.top));
            still(`::view-transition-old(${of})`, { opacity: 1 });
        }
    };
    // Of things that move together none does without one of them.
    const allGone = (): readonly string[] => [...new Set([...gone, ...(isOff() ? [...left.own.keys(), ...(opened?.own.keys() ?? [])] : [])])];

    const play = (): void => {
        const isAstray = isOff();
        allGone().forEach((of) => {
            standIn(of);
            run(group(of), [{ opacity: 1 }, { opacity: 0 }], left.boxes.has(of) ? LAST : FADE);
        });
        // Held by an animation, not by a property on the root: every element of the page would be restyled for that.
        const cutting = panel !== undefined ? folding() : isAstray ? undefined : cut?.(left.boxes, opened?.boxes ?? new Map());
        if (cutting !== undefined) {
            still(`::view-transition-${cutting.of}(root)`, { clipPath: cutting.to });
        }
        if (!isAstray) {
            moves?.(left.boxes, opened?.boxes ?? new Map()).forEach(({ name: of, frames }) => run(group(of), frames));
        }
        for (const [key, { box }] of left.marked) {
            if (gone.has(nameOf(key))) {
                continue;
            }
            const there = opened?.marked.get(key);
            const [was, is] = [left.sizes.get(key), opened?.sizes.get(key)];
            if (there === undefined) {
                run(group(nameOf(key)), [{ opacity: 1 }, { opacity: 0 }], FADE);
                continue;
            }
            const frames =
                was === undefined || is === undefined
                    ? [at(box.left, box.top), at(there.box.left, there.box.top)]
                    : travel({ box, size: was }, { box: there.box, size: is }, isWords(there.el));
            if (frames[0]?.[`transform`] !== frames[1]?.[`transform`]) {
                run(group(nameOf(key)), frames, was === undefined ? MOVE : TRAVEL);
            }
        }
        for (const key of opened?.marked.keys() ?? []) {
            if (!left.marked.has(key) && !gone.has(nameOf(key))) {
                run(group(nameOf(key)), [{ opacity: 0 }, { opacity: 1 }], AFTER);
            }
        }
        const [goes, comes] = [left.panel, opened?.panel];
        const clip = (goes ?? comes)?.clip;
        if (clip !== undefined) {
            still(group(PANEL), { clipPath: clip });
        }
        if (goes !== undefined && comes === undefined) {
            run(`::view-transition-old(${PANEL})`, [{ transform: `none` }, { transform: OUT[goes.edge] ?? `none` }]);
        } else if (goes === undefined && comes !== undefined) {
            run(`::view-transition-new(${PANEL})`, [{ transform: OUT[comes.edge] ?? `none` }, { transform: `none` }]);
        }
    };
    // A panel that comes makes the page opened the narrower of the two, so that is the one drawn over the other.
    const folding = (): Cut | undefined => {
        const moving = left.panel === undefined ? opened?.panel : opened?.panel === undefined ? left.panel : undefined;
        return moving === undefined ? undefined : { of: left.panel === undefined ? `new` : `old`, to: behind(moving) };
    };

    const mineToOpen = Symbol(`turn`);
    const isOpened = (): void => {
        if (opening === mineToOpen) {
            opening = undefined;
            letGoAt = performance.now();
        }
    };
    // The picture of the screen left, and all that is to move, stands still where it starts, over the page coming in.
    const waitUnder = async (since: number): Promise<void> => {
        const held = picturesPlaying();
        held.forEach((one) => one.pause());
        const isLetGo = new Promise<true>((resolve) => (letGo = () => resolve(true)));
        const untilWhole = async (): Promise<void> => {
            isJoined = false;
            await Promise.race([screenWhole(before, hold), isLetGo]);
            // Sent elsewhere in the meantime, it is whole when that is.
            if (isJoined && opening === mineToOpen) {
                await untilWhole();
            }
        };
        await untilWhole();
        // Ended by a press in the meantime, or taken over by the next turn.
        if (opening !== mineToOpen) {
            return;
        }
        arrive(since, `[${TURN_LIVE}]`);
        isOpened();
        // Its way is to where things have come to stand by now.
        opened = opened === undefined ? undefined : measured(opened);
        const mine = new Set(playing);
        playing.forEach((one) => one.cancel());
        playing = [];
        play();
        held.forEach((one) => !mine.has(one) && one.play());
    };

    return new Promise((resolve) => {
        const late = setTimeout(() => void make(), CAPTURE_WAIT_MS);
        const askedAt = performance.now();
        let capturedAt = askedAt;
        asked = mineAsked;
        const mine = document.startViewTransition(async () => {
            clearTimeout(late);
            capturedAt = performance.now();
            opening = mineToOpen;
            // Its own: a press in the middle of this one has a turn, and what joins it, of its own.
            const joined: Promise<unknown>[] = [];
            joining = joined;
            try {
                await within(make(), CHANGE_WAIT_MS);
                await nextTick();
                // Long enough for an address the change went to to have asked for its own turn, which is this one.
                await aTask();
                for (let next = joined.shift(); next !== undefined; next = joined.shift()) {
                    await within(next, CHANGE_WAIT_MS);
                    await nextTick();
                }
                if (travels || (panel !== undefined && left.panel === undefined)) {
                    await answeredSince(before.regions, ANSWER_WAIT_MS);
                    // What was waited for is drawn by then, lazy code by a render of its own.
                    await aTask();
                }
            } finally {
                if (joining === joined) {
                    joining = undefined;
                }
            }
            left.clear();
            opened = name(true, new Set(left.marked.keys()));
            const shown = called(opened);
            giveBack = keepDrawn(
                shown.map(([, el]) => el),
                (el) => {
                    const lost = shown.flatMap(([of, its]) => (its === el ? [of] : []));
                    lost.forEach((of) => gone.add(of));
                    if (playing.length > 0) {
                        // On its way already, what took its place is seen where it was going.
                        const isStill = isOpening();
                        (isStill ? allGone() : lost).forEach(isStill ? standIn : hide);
                    }
                },
            );
            if (panel !== undefined) {
                html.dataset[`turnFold`] = left.panel === undefined ? `in` : `out`;
            }
        });
        turning = mine;
        mine.updateCallbackDone.then(
            () => resolve(),
            () => resolve(),
        );
        // cut short by the next turn, or a screen the browser could not capture: it is on its new one all the same.
        mine.ready.then(
            () => {
                tookFor(capturedAt - askedAt);
                play();
                if (isScreenWhole(before)) {
                    isOpened();
                    return undefined;
                }
                return waitUnder(capturedAt);
            },
            () => isOpened(),
        );
        void mine.finished
            .catch(() => undefined)
            .then(() => {
                // Over without its picture, the change is made all the same, with what was asked for since.
                void make();
                isOpened();
                left.clear();
                opened?.clear();
                giveBack?.();
                // Each holds its last frame past the picture it was put on, and would hold the next turn's of that name to it.
                playing.forEach((one) => one.cancel());
                if (turning === mine) {
                    turning = undefined;
                    delete html.dataset[`turn`];
                    delete html.dataset[`turnFold`];
                    settleOwed();
                }
            });
    });
};

/**
 * `turn`, for a press of the pointer alone. The same list walked with the keyboard puts each thing up in the frame its key is
 * pressed, in this very call.
 */
export const turnPressed = (change: () => unknown, options?: TurnOptions): Promise<void> => {
    if (pressed !== undefined) {
        return turn(change, options);
    }
    return Promise.resolve(change()).then(() => undefined);
};

/** Ends the turn under way, on the screen it was going to. */
export const endTurn = (): void => turning?.skipTransition();
pressThrough({
    isTurning: () => turning !== undefined,
    end: endTurn,
    hurry,
    isHeld: isOpening,
    // The innermost of what lay there.
    stoodAt: (x, y) =>
        stood
            .filter(({ el, box }) => el.isConnected && x >= box.left && x < box.right && y >= box.top && y < box.bottom)
            .toSorted((a, b) => a.box.width * a.box.height - b.box.width * b.box.height)[0]?.el,
});
