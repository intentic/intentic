import { getCurrentScope, onScopeDispose, type Ref, watch } from "vue";
import { lessMotion } from "./choice.js";
import { canAnimate, drawnX, drawnY, FOLD_EASE, FOLD_MS, FOLD_PICTURE, FOLDS_TO, keepInSight, scrollPort, slideFrom, stopSlide } from "./fold.js";

// HOW <Fold> MOVES (components/rows/Fold.vue), and the only place it is said. The fold is one box, its head and its rows,
// whose height travels from what it was to what it will be, and whose edge uncovers the rows that come and covers the ones
// that go, there and back alike. They fade as they do. A row drawn both ways (the head, a card whose chat is on screen, the
// first few of a list that opens to all of it) stays itself and slides from its one place to its other, the rows after it
// with it and the rows before it uncovered by its top edge, so none ever crosses another.
//
// The height is laid out every frame, which a card's tray must not do (fold.ts, trayFold): nothing but the fold happens at
// this press, so the main thread is free for it, and in return the plate the rows stand on, what stands below and what gives
// them the room (Usage left folding under the board's Finished lane) all keep to one edge. A list at its full height from the
// first frame flashed a scrollbar on the way open, and left its rows over the bare picture on the way shut.

/** Worn by a box in a fold that only holds rows: its children are the rows. A fold's own body is one. */
export const FOLD_ROWS = `data-fold-rows`;

const TIMING = { duration: FOLD_MS, easing: FOLD_EASE };
const VEIL = `fold-veil`;
// How far past its own sides an uncovered row may draw (a shadow, a focus ring).
const SPILL = `-3rem`;

const rowsOf = (box: HTMLElement): HTMLElement[] =>
    [...box.children].flatMap((row) => {
        if (!(row instanceof HTMLElement) || row.hasAttribute(FOLD_PICTURE)) {
            return [];
        }
        return row.hasAttribute(FOLD_ROWS) ? rowsOf(row) : [row];
    });

const opacityOf = (el: HTMLElement): number => {
    const opacity = Number.parseFloat(getComputedStyle(el).opacity);
    return Number.isNaN(opacity) ? 1 : opacity;
};

// A row in the last frame before the press: where the layout had it, where it was drawn (mid-slide, pressed again on the
// way), from the left too, since cards two abreast change column, and how faint it still was.
interface RowBefore {
    readonly laid: number;
    readonly at: number;
    readonly laidX: number;
    readonly atX: number;
    readonly width: number;
    readonly height: number;
    readonly opacity: number;
}

interface FoldBefore {
    readonly height: number;
    readonly rows: ReadonlyMap<HTMLElement, RowBefore>;
    // How faint the rows were that were still leaving, which is where they come back from.
    readonly returning: number;
    // Whether it was still being brought into sight: the rest of its rows coming in on the way is the same press.
    readonly followed: boolean;
    // The fold as a copy: the rows that go leave the page with the render that shuts it.
    readonly picture: HTMLElement;
}

type Travel = readonly [from: number, to: number];

// Shows only as much of a row as stands over `edge`, the top of the row below it, as that one passes. In the row's own
// box: `top` is where the row is drawn, on its own way.
const veil = (row: HTMLElement, height: number, top: Travel, edge: Travel, timing: KeyframeAnimationOptions): void => {
    const covered = [0, 1].map((end) => height - (edge[end as 0 | 1] - top[end as 0 | 1]));
    if (covered.some((by) => by > 0.5)) {
        row.animate(
            covered.map((by) => ({ clipPath: `inset(${SPILL} ${SPILL} ${by}px ${SPILL})` })),
            { ...timing, id: VEIL },
        );
    }
};

// Shows what a row is wider by, now that what stood beside it goes, only once that has all but faded: a line's last words
// ran on under the press leaving it.
const CLEAR_AT = 0.8;
const standsBeside = (row: RowBefore, other: RowBefore): boolean =>
    other.laidX >= row.laidX + row.width - 1 && other.laid < row.laid + row.height && row.laid < other.laid + other.height;
const widen = (row: HTMLElement, by: number): void => {
    const held = `inset(${SPILL} ${by}px ${SPILL} ${SPILL})`;
    row.animate([{ clipPath: held }, { clipPath: held, offset: CLEAR_AT }, { clipPath: `inset(${SPILL} 0px ${SPILL} ${SPILL})` }], { ...TIMING, id: VEIL });
};

const stopVeil = (row: HTMLElement): void => {
    for (const run of row.getAnimations?.() ?? []) {
        if (run.id === VEIL) {
            run.cancel();
        }
    }
};

interface Laid {
    readonly top: number;
    readonly height: number;
}

// Of each row, the nearest one kept before it, and the nearest after it that stands under it as `laid` has them: one
// beside it (cards two abreast, a line and its presses) covers none of it.
const between = (
    rows: readonly HTMLElement[],
    kept: ReadonlySet<HTMLElement>,
    laid: (row: HTMLElement) => Laid,
): { above: HTMLElement | undefined; below: HTMLElement | undefined }[] =>
    rows.map((row, at) => {
        const { top, height } = laid(row);
        return {
            above: rows.slice(0, at).findLast((other) => kept.has(other)),
            below: rows.slice(at + 1).find((other) => kept.has(other) && laid(other).top >= top + height - 1),
        };
    });

// Plays the render that opened or shut it: `was`, as it is drawn now. Every place is read before anything is set off.
// Answers the row that is on its way out, whose faintness an opening picks up, and what puts the kept rows back.
const playRows = (box: HTMLElement, was: FoldBefore): { leaving: HTMLElement | undefined; settle: () => void } => {
    const rows = rowsOf(box);
    const now = new Map(rows.map((row) => [row, { at: row.offsetTop, x: row.offsetLeft, width: row.offsetWidth, height: row.offsetHeight }]));
    const kept = new Set(rows.filter((row) => was.rows.has(row)));
    // Words cut short again as it shuts stay whole under the edge that covers them, and are cut once it has.
    const cut = new Set([...kept].filter((row) => was.rows.get(row)!.height - now.get(row)!.height > 1));
    const slid = (row: HTMLElement | undefined): number => (row === undefined ? 0 : was.rows.get(row)!.at - now.get(row)!.at);
    const edgeOf = (row: HTMLElement): Travel => [was.rows.get(row)!.at, now.get(row)!.at];

    const goes = [...was.rows].flatMap(([row, before]) => (kept.has(row) ? [] : [before]));
    const around = between(rows, kept, (row) => ({ top: now.get(row)!.at, height: now.get(row)!.height }));
    for (const [index, row] of rows.entries()) {
        const { above, below } = around[index]!;
        const { at, x, width, height } = now.get(row)!;
        const before = was.rows.get(row);
        const from = slid(before === undefined ? above : row);
        const across = before === undefined ? 0 : before.atX - x;
        if (Math.abs(from) >= 0.5 || Math.abs(across) >= 0.5) {
            slideFrom(row, from, across);
        }
        if (before === undefined) {
            row.animate([{ opacity: was.returning }, {}], TIMING);
        }
        if (before !== undefined && width - before.width >= 1 && goes.some((other) => standsBeside(before, other))) {
            widen(row, width - before.width);
        }
        // One drawn before too, where more rows come while the last ones still do: it is not out from under the next yet.
        if (below !== undefined) {
            veil(row, height, [at + from, at], edgeOf(below), TIMING);
        }
    }

    const drawn = [...was.rows.keys()];
    const pictured = rowsOf(was.picture);
    const aroundWas = between(drawn, kept, (row) => ({ top: was.rows.get(row)!.laid, height: was.rows.get(row)!.height }));
    const timing: KeyframeAnimationOptions = { ...TIMING, fill: `forwards` };
    let leaving: HTMLElement | undefined;
    for (const [index, row] of drawn.entries()) {
        const copy = pictured[index];
        const { above, below } = aroundWas[index]!;
        const { laid, at, laidX, atX, height, opacity } = was.rows.get(row)!;
        if (copy === undefined) {
            continue;
        }
        if (kept.has(row) && !cut.has(row)) {
            copy.style.visibility = `hidden`;
            continue;
        }
        const to = at - slid(kept.has(row) ? row : above);
        const toX = now.get(row)?.x ?? atX;
        if (at !== laid || to !== laid || atX !== laidX || toX !== laidX) {
            copy.animate([{ translate: `${atX - laidX}px ${at - laid}px` }, { translate: `${toX - laidX}px ${to - laid}px` }], timing);
        }
        if (!kept.has(row)) {
            copy.animate([{ opacity }, { opacity: 0 }], timing);
            leaving ??= copy;
        }
        if (below !== undefined) {
            veil(copy, height, [at, to], edgeOf(below), timing);
        }
    }
    if (leaving !== undefined || cut.size > 0) {
        const { picture } = was;
        picture.setAttribute(FOLD_PICTURE, ``);
        picture.setAttribute(`aria-hidden`, `true`);
        picture.inert = true;
        Object.assign(picture.style, { position: `absolute`, top: `0`, left: `0`, right: `0`, height: ``, pointerEvents: `none` });
        box.append(picture);
    }
    for (const row of cut) {
        // Not `visibility`, which would take the focus off the press that shut it.
        row.style.opacity = `0`;
    }
    return {
        leaving,
        settle: () => {
            for (const row of cut) {
                row.style.opacity = ``;
            }
        },
    };
};

interface ScrollHeld {
    /** Puts the reader back where they were before the render. */
    readonly back: () => void;
    readonly release: () => void;
}
const NOT_HELD: ScrollHeld = { back: () => {}, release: () => {} };

// THE HEAD THAT WAS PRESSED STAYS UNDER THE POINTER, on two counts. A browser keeps what it takes for the reader's place
// where it is (scroll anchoring), and rows put in over one that stays made it that row: the lane went up by their height in
// one frame. And measured with its rows gone, before it is on its way, a fold at the foot of what scrolls it had the scroll
// cut to the shorter page, the head of Up next 990px down in the same frame. Put back, it comes down with the height.
const holdScroll = (box: HTMLElement): ScrollHeld => {
    const port = scrollPort(box);
    if (port === undefined) {
        return NOT_HELD;
    }
    const top = port.scrollTop;
    // Another fold on its way there holds it already.
    const mine = port.style.getPropertyValue(`overflow-anchor`) === ``;
    if (mine) {
        port.style.setProperty(`overflow-anchor`, `none`);
    }
    return {
        back: () => {
            if (port.scrollTop !== top) {
                port.scrollTop = top;
            }
        },
        release: () => {
            if (mine) {
                port.style.removeProperty(`overflow-anchor`);
            }
        },
    };
};

/**
 * Moves `box` (`relative`, its rows its children or those of a {@link FOLD_ROWS} box in it) whenever `open` turns or
 * `drawn`, how many rows it is given, changes. What a press opens is brought into sight.
 */
export const useListFold = (box: Readonly<Ref<HTMLElement | null | undefined>>, state: { readonly open: () => boolean; readonly drawn: () => unknown }): void => {
    let before: FoldBefore | undefined;
    let sizing: Animation | undefined;
    let leaving: HTMLElement | undefined;
    let settle = (): void => {};
    let held = NOT_HELD;
    let followed = false;
    let frame = 0;
    const letGo = (): void => {
        held.release();
        held = NOT_HELD;
    };
    const rest = (el: HTMLElement): void => {
        sizing = undefined;
        leaving = undefined;
        followed = false;
        cancelAnimationFrame(frame);
        settle();
        settle = () => {};
        el.style.overflowY = ``;
        el.removeAttribute(FOLDS_TO);
        el.querySelector(`:scope > [${FOLD_PICTURE}]`)?.remove();
    };
    const follow = (el: HTMLElement, to: number, run: Animation, been = 0): void => {
        frame = requestAnimationFrame(() => {
            if (sizing !== run || !el.isConnected) {
                return;
            }
            const gone = run.effect?.getComputedTiming().progress ?? 1;
            keepInSight(el, `instant`, { height: to, share: to === 0 ? 1 : el.offsetHeight / to, step: been < 1 ? (gone - been) / (1 - been) : 1 });
            follow(el, to, run, gone);
        });
    };
    // Less motion: the rows are simply there, once whatever makes room for them is.
    const showAtOnce = (el: HTMLElement, pressedOpen: boolean): void => {
        cancelAnimationFrame(frame);
        frame = requestAnimationFrame(() => {
            frame = requestAnimationFrame(() => {
                if (pressedOpen && el.isConnected) {
                    keepInSight(el, `instant`);
                }
                letGo();
            });
        });
    };
    const read = (el: HTMLElement): FoldBefore => {
        const running = sizing;
        const height = el.offsetHeight;
        const rows = new Map(
            rowsOf(el).map((row) => {
                const [laid, laidX] = [row.offsetTop, row.offsetLeft];
                const [at, atX] = running === undefined ? [laid, laidX] : [laid + drawnY(row), laidX + drawnX(row)];
                return [row, { laid, at, laidX, atX, width: row.offsetWidth, height: row.offsetHeight, opacity: running === undefined ? 1 : opacityOf(row) }];
            }),
        );
        const returning = leaving === undefined ? 0 : opacityOf(leaving);
        const following = followed;
        if (running !== undefined) {
            for (const row of rows.keys()) {
                stopSlide(row);
                stopVeil(row);
            }
            rest(el);
            running.cancel();
        }
        return { height, rows, returning, followed: following, picture: el.cloneNode(true) as HTMLElement };
    };
    const play = (el: HTMLElement, was: FoldBefore, brought: boolean): void => {
        const to = el.offsetHeight;
        const played = playRows(el, was);
        el.setAttribute(FOLDS_TO, String(to));
        el.style.overflowY = `clip`;
        const run = el.animate([{ height: `${was.height}px` }, { height: `${to}px` }], TIMING);
        held.back();
        ({ leaving, settle } = played);
        sizing = run;
        // Called off from outside (its page put away) it is as over as one that played.
        const ended = (): void => {
            if (sizing === run) {
                rest(el);
                letGo();
            }
        };
        run.finished.then(ended, ended);
        followed = brought;
        if (brought) {
            follow(el, to, run);
        }
    };

    if (getCurrentScope() !== undefined) {
        onScopeDispose(() => {
            cancelAnimationFrame(frame);
            letGo();
            sizing?.cancel();
            sizing = undefined;
        });
    }

    watch(
        [state.open, state.drawn],
        () => {
            const el = box.value;
            before = undefined;
            if (canAnimate(el)) {
                letGo();
                held = holdScroll(el);
                before = lessMotion() ? undefined : read(el);
            }
        },
        { flush: `pre` },
    );
    watch(
        [state.open, state.drawn],
        ([open], [wasOpen]) => {
            const el = box.value;
            const was = before;
            before = undefined;
            if (!canAnimate(el)) {
                return;
            }
            const pressedOpen = open && !wasOpen;
            if (was === undefined) {
                showAtOnce(el, pressedOpen);
            } else {
                play(el, was, pressedOpen || (open && was.followed));
            }
        },
        { flush: `post` },
    );
};
