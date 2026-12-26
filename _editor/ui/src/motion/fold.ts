import { getCurrentScope, onScopeDispose, type Ref, watch } from "vue";
import { lessMotion } from "./choice.js";

// HOW A TRAY FOLDS, AND HOW WHAT STANDS BELOW IT MAKES ROOM. Only transform-family properties and opacity animate off the
// main thread (Chromium's compositable properties); `height` and `grid-template-rows` re-lay the column out every frame,
// on the thread the press's own render is busy on, which is when a fold starts, since pressing a card is what folds it:
// the chat switching transcripts held the fold's frames, and it arrived late, half done, and stuttering. So a fold
// commits its final layout at once and plays the difference back as motion the compositor runs on its own (FLIP): the
// rows slide out from under their card inside a clip that does not move, and everything below slides by the same
// distance, on one duration and curve, started in the same frame, so the gap between them never opens or shuts mid-way.

export const FOLD_MS = 220;
export const FOLD_EASE = `cubic-bezier(0.2, 0, 0, 1)`;
// Tags this module's slides among an element's animations, so a fold stops its own and nothing else.
const SLIDE = `fold-slide`;

// A page without the Web Animations API (a test DOM) moves nothing and folds at once.
export const canAnimate = (el: Element | null | undefined): el is HTMLElement => el instanceof HTMLElement && typeof el.animate === `function`;


// Slides an element from `dy` back to where it stands, on the individual `translate` property: a `transform` animation of
// its own (a lane's scale-in, a card's flight) keeps running beside it, where a second `transform` would take both off
// the compositor.
export const slideFrom = (el: HTMLElement, dy: number): void => {
    el.animate([{ translate: `0 ${dy}px` }, { translate: `0 0` }], { duration: FOLD_MS, easing: FOLD_EASE, id: SLIDE });
    // A picture pinned to the window comes loose under what moves, so whatever paints one (the Sunset skin's cards) goes
    // without for as long. An animation of its own: the slide stays the compositor's.
    el.animate([{ "--pinned-picture": `none` }, { "--pinned-picture": `none` }], { duration: FOLD_MS, id: SLIDE });
};

// Drops an element's slide where it stands. Read its place first: a slide cut short restarts from where it was on screen.
export const stopSlide = (el: HTMLElement): void => {
    for (const run of el.getAnimations?.() ?? []) {
        if (run.id === SLIDE) {
            run.cancel();
        }
    }
};

// The vertical offset an element is drawn at by its own `translate`, mid-slide included (0 at rest).
const drawnY = (el: HTMLElement): number => Number.parseFloat((getComputedStyle(el).translate ?? ``).split(` `)[1] ?? ``) || 0;

/** Where an element stands in the page's layout, whatever slides it (a fold's own motion included) or scrolls it. */
export const layoutTop = (el: HTMLElement): number => {
    let top = 0;
    for (let at: HTMLElement | null = el; at !== null; ) {
        const host: Element | null = at.offsetParent;
        top += at.offsetTop;
        at = host instanceof HTMLElement ? host : null;
        top += at?.clientTop ?? 0;
    }
    return top;
};

const scrollPort = (el: HTMLElement): HTMLElement | undefined => {
    for (let at = el.parentElement; at !== null; at = at.parentElement) {
        if ([`auto`, `scroll`].includes(getComputedStyle(at).overflowY)) {
            return at;
        }
    }
    return undefined;
};

// How much of what folds open must end up in sight (px): some six rows, enough to read what it holds.
const PEEK_PX = 190;

// WHAT A PRESS OPENS IS SEEN. At the foot of what scrolls it, a tray or a list would unfold out of sight and the press read
// as dead, so its first rows are kept above the scroller's foot by scrolling it, never past the card they open under. The
// scroller's `scroll-padding` is the room it wants kept clear. `height` is what the box opens to and `share` how much of
// that is open yet: asked as it opens, a scroller growing as fast as the box is left where it is.
const keepInSight = (opened: HTMLElement, behavior: ScrollBehavior, height = opened.offsetHeight, share = 1): void => {
    const port = scrollPort(opened);
    if (port === undefined) {
        return;
    }
    const { scrollPaddingTop, scrollPaddingBottom } = getComputedStyle(port);
    const topIn = (el: HTMLElement): number => layoutTop(el) - layoutTop(port) - port.clientTop - port.scrollTop;
    const over = topIn(opened) + (Math.min(height, PEEK_PX) + (Number.parseFloat(scrollPaddingBottom) || 0)) * share - port.clientHeight;
    const card = opened.closest<HTMLElement>(`[data-fold-unit]`) ?? opened;
    const by = Math.min(over, topIn(card) - (Number.parseFloat(scrollPaddingTop) || 0));
    if (by >= 1) {
        port.scrollBy({ top: by, behavior });
    }
};

// THE TRAY'S OWN FOLD, as Vue <Transition> hooks on the box that opens and shuts, whose first child holds the rows.
// Opening, the box takes its full height at once and the rows slide down out of its top edge, the card's foot; the rows
// below the box are the host's to slide (useFoldFlip, the board's laneMotion). Shutting, the box leaves the flow in the
// same render, pinned where it stood, so the column closes up at once and what stood below slides up over it while its
// rows slide back under the card. The box's parent is its containing block (`relative`).
//
// `enter` is a tray the reader pressed open, brought into sight. `arrive` is one that opened for another reason (a query
// matching rows in it), and leaves the reader where they are: a phone's board scrolled 706px down its own results, the
// three trays opening for the first match each asking to be seen (2026-12-24).
const trayOpens =
    (pressed: boolean) =>
    (box: Element, done: () => void): void => {
        const rows = box.firstElementChild;
        if (!canAnimate(box) || !canAnimate(rows)) {
            done();
            return;
        }
        if (pressed) {
            keepInSight(box, lessMotion() ? `instant` : `smooth`);
        }
        // A reader who asked for less motion gets the rows faded in where they stand: the column made room at once.
        const frames = lessMotion()
            ? [{ opacity: 0 }, { opacity: 1 }]
            : [
                  { translate: `0 ${-box.offsetHeight}px`, opacity: 0 },
                  { translate: `0 0`, opacity: 1 },
              ];
        box.style.overflow = `clip`;
        const run = rows.animate(frames, { duration: FOLD_MS, easing: FOLD_EASE });
        // Cancelled only by the fold shutting mid-way, whose styles are then the box's: leave them alone.
        run.finished.then(
            () => {
                box.style.overflow = ``;
                done();
            },
            () => {},
        );
    };
export const trayFold = {
    enter: trayOpens(true),
    arrive: trayOpens(false),
    leave: (box: Element, done: () => void): void => {
        const rows = box.firstElementChild;
        // With less motion nothing below slides, so rows lingering there would be drawn over what closed up on them.
        if (!canAnimate(box) || !canAnimate(rows) || lessMotion()) {
            done();
            return;
        }
        // From wherever an opening fold had the rows, rather than from fully open.
        const fromY = drawnY(rows);
        const fromOpacity = Number(getComputedStyle(rows).opacity || 1);
        for (const run of rows.getAnimations?.() ?? []) {
            run.cancel();
        }
        const { offsetTop, offsetHeight } = box;
        Object.assign(box.style, { position: `absolute`, top: `${offsetTop}px`, left: `0`, right: `0`, overflow: `clip`, pointerEvents: `none` });
        const run = rows.animate(
            [
                { translate: `0 ${fromY}px`, opacity: fromOpacity },
                { translate: `0 ${-offsetHeight}px`, opacity: 0 },
            ],
            { duration: FOLD_MS, easing: FOLD_EASE, fill: `forwards` },
        );
        run.finished.then(done, done);
    },
};

const rowsOf = (list: HTMLElement): HTMLElement[] => [...list.children].filter((row): row is HTMLElement => row instanceof HTMLElement);

// What a list looked like in the last frame before its fold was pressed.
interface ListBefore {
    readonly height: number;
    readonly tops: ReadonlyMap<HTMLElement, number>;
    // How far up its rows were still drawn, sliding out as it was pressed again (0 at rest).
    readonly slid: number;
    // Its rows as a copy, for a list shutting: the rows themselves leave the page with the render that shuts it.
    readonly picture: HTMLElement;
}

/**
 * The height a box on its way to another one will come to rest at, worn while it travels (a list folding open or shut,
 * Usage left): what measures the page then (the board's lane fit, cornerFit.ts) reads where things will stand, not where
 * they pass.
 */
export const FOLDS_TO = `data-folds-to`;
const PICTURE = `data-fold-picture`;

/** What the boxes travelling under `root` stand taller (or shorter, below 0) than they will come to rest. */
export const foldingBy = (root: HTMLElement): number =>
    [...root.querySelectorAll<HTMLElement>(`[${FOLDS_TO}]`)].reduce((sum, list) => sum + list.offsetHeight - Number(list.getAttribute(FOLDS_TO)), 0);

// The picture of a shut list's rows where they stood, sliding back up behind its top edge as it closes. A row still drawn
// is left out of it.
const slideAway = (list: HTMLElement, was: ListBefore, kept: ReadonlySet<HTMLElement>, timing: KeyframeAnimationOptions): void => {
    const pictured = rowsOf(was.picture);
    [...was.tops.keys()].forEach((row, at) => {
        if (kept.has(row)) {
            pictured[at]?.style.setProperty(`visibility`, `hidden`);
        }
    });
    const { picture } = was;
    picture.setAttribute(PICTURE, ``);
    picture.setAttribute(`aria-hidden`, `true`);
    picture.inert = true;
    Object.assign(picture.style, { position: `absolute`, top: `0`, left: `0`, right: `0`, height: ``, pointerEvents: `none` });
    list.append(picture);
    picture.animate(
        [
            { translate: `0 ${was.slid}px`, opacity: 1 },
            { translate: `0 ${-picture.offsetHeight}px`, opacity: 0 },
        ],
        timing,
    );
};

// A LIST THAT FOLDS TO FEWER ROWS, OR TO NONE, where trayFold's box comes and goes whole: the rows of `list` (its direct
// children) are the reader's to open and shut, and one may stay drawn either way (the run whose chat is on screen). They
// slide out from behind the list's top edge, the row that was pressed, and back behind it; a row drawn both ways slides
// from its one place to its other.
//
// The list's `height` travels with them, which a tray's fold must not do (above): nothing but the fold happens at this
// press, so the main thread is free to lay the frames out, and in return the plate the list stands on, what stands below
// it and what gives it the room (Usage left folding under the board's Finished lane) all keep to one edge, both ways. A
// list at its full height from the first frame flashed a scrollbar on the way open, and left its rows over the bare
// picture on the way shut. The list is `relative`.
export const useListFold = (list: Readonly<Ref<HTMLElement | null | undefined>>, open: () => boolean): void => {
    let before: ListBefore | undefined;
    let sizing: Animation | undefined;
    let followFrame = 0;
    const lifted: HTMLElement[] = [];
    const clearFollow = (): void => {
        if (followFrame !== 0) {
            cancelAnimationFrame(followFrame);
            followFrame = 0;
        }
    };
    const rest = (el: HTMLElement): void => {
        sizing = undefined;
        clearFollow();
        el.style.overflow = ``;
        el.removeAttribute(FOLDS_TO);
        el.querySelector(`:scope > [${PICTURE}]`)?.remove();
        for (const row of lifted.splice(0)) {
            row.style.position = ``;
            row.style.zIndex = ``;
        }
    };
    const follow = (el: HTMLElement, to: number, run: Animation): void => {
        followFrame = requestAnimationFrame(() => {
            followFrame = 0;
            if (sizing !== run || !el.isConnected) {
                if (sizing === run) {
                    rest(el);
                }
                return;
            }
            keepInSight(el, `instant`, to, to === 0 ? 1 : el.offsetHeight / to);
            if (sizing === run) {
                follow(el, to, run);
            }
        });
    };

    if (getCurrentScope() !== undefined) {
        onScopeDispose(() => {
            clearFollow();
            const run = sizing;
            const el = list.value;
            sizing = undefined;
            if (canAnimate(el)) {
                rest(el);
            }
            run?.cancel();
        });
    }

    watch(
        open,
        () => {
            const el = list.value;
            before = undefined;
            if (!canAnimate(el) || lessMotion()) {
                return;
            }
            // Pressed again on the way: from where the list and its rows were drawn.
            const height = el.offsetHeight;
            const running = sizing;
            const last = rowsOf(el).findLast((row) => !row.hasAttribute(PICTURE));
            const slid = last === undefined ? 0 : drawnY(last);
            rest(el);
            running?.cancel();
            before = {
                height,
                tops: new Map(rowsOf(el).map((row) => [row, row.offsetTop])),
                slid,
                picture: el.cloneNode(true) as HTMLElement,
            };
        },
        { flush: `pre` },
    );
    watch(
        open,
        (opened) => {
            const el = list.value;
            const was = before;
            before = undefined;
            if (!canAnimate(el)) {
                return;
            }
            if (was === undefined) {
                // Less motion: the rows are simply there, once whatever makes room for them is.
                followFrame = requestAnimationFrame(() => {
                    followFrame = requestAnimationFrame(() => {
                        followFrame = 0;
                        if (opened && el.isConnected) {
                            keepInSight(el, `instant`);
                        }
                    });
                });
                return;
            }
            const timing = { duration: FOLD_MS, easing: FOLD_EASE };
            const rows = rowsOf(el);
            const kept = new Set(rows.filter((row) => was.tops.has(row)));
            const to = el.offsetHeight;
            for (const row of rows) {
                const from = was.tops.get(row);
                if (from === undefined) {
                    // Reveal from the head: new rows fade in from slightly tucked behind their own top edge without
                    // shifting the tail into the opening slice or painting over kept rows.
                    const shift = Math.min(0, -Math.min(row.offsetHeight, Math.max(0, to - was.height)));
                    row.animate([{ translate: `0 ${shift}px`, opacity: 0 }, { translate: `0 0`, opacity: 1 }], timing);
                } else {
                    // Keep already-visible rows painted above newly revealed siblings while sliding into place.
                    row.style.position = `relative`;
                    row.style.zIndex = `1`;
                    lifted.push(row);
                    if (from !== row.offsetTop) {
                        slideFrom(row, from - row.offsetTop);
                    }
                }
            }
            el.setAttribute(FOLDS_TO, String(to));
            el.style.overflow = `clip`;
            const run = el.animate([{ height: `${was.height}px` }, { height: `${to}px` }], timing);
            sizing = run;
            run.finished.then(
                () => {
                    if (sizing === run) {
                        rest(el);
                    }
                },
                // Pressed again on the way already cleared `sizing`; external cancel (detach) still cleans up here.
                () => {
                    if (sizing === run) {
                        rest(el);
                    }
                },
            );
            if (opened) {
                follow(el, to, run);
            } else {
                slideAway(el, was, kept, { ...timing, fill: `forwards` });
            }
        },
        { flush: `post` },
    );
};

// Where each unit under `root` stands, against the root's content box, so a scroll between two reads moves nothing.
const unitTops = (root: HTMLElement): Map<HTMLElement, number> => {
    const origin = root.getBoundingClientRect().top - root.scrollTop;
    return new Map([...root.querySelectorAll<HTMLElement>(`[data-fold-unit]`)].map((unit) => [unit, unit.getBoundingClientRect().top - origin]));
};

// A COLUMN THAT MAKES ROOM FOR ITS TRAYS: every `[data-fold-unit]` under `root` slides from where it stood before the
// render that `key` changing brings to where it stands after it. Measured in a pre-flush watcher, before any component
// of this render has touched the DOM, and played in a post-flush one, after all of them have. A unit inside another
// slides only by what its own move exceeds its outer unit's (a lane that slid carries its rows along).
export const useFoldFlip = (root: Readonly<Ref<HTMLElement | null | undefined>>, key: () => unknown): void => {
    let before: Map<HTMLElement, number> | undefined;
    watch(
        key,
        () => {
            before = root.value && !lessMotion() ? unitTops(root.value) : undefined;
        },
        { flush: `pre` },
    );
    watch(
        key,
        () => {
            const column = root.value;
            const was = before;
            before = undefined;
            if (!column || !was || !canAnimate(column)) {
                return;
            }
            // Stops first, then reads, then plays, so the column is laid out once.
            for (const unit of was.keys()) {
                stopSlide(unit);
            }
            const moved = new Map<HTMLElement, number>();
            for (const [unit, top] of unitTops(column)) {
                const from = was.get(unit);
                if (from !== undefined && from !== top) {
                    moved.set(unit, from - top);
                }
            }
            for (const [unit, dy] of moved) {
                const outer = unit.parentElement?.closest<HTMLElement>(`[data-fold-unit]`);
                const own = dy - (outer ? (moved.get(outer) ?? 0) : 0);
                if (Math.abs(own) >= 0.5) {
                    slideFrom(unit, own);
                }
            }
        },
        { flush: `post` },
    );
};
