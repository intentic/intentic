import { canAnimate, FOLD_EASE, FOLD_MS, FOLDS_TO, lessMotion, rowsUnder, slideFrom, stopSlide } from "@intentic/ui/motion";
import { nextTick, type Ref, watch } from "vue";

// USAGE LEFT SHRINKS AND GROWS in the board's corner: between its one row and its whole column, as Vue <Transition> hooks
// on the two, and by the rows its column holds. Its foot stands still and its top edge travels: what it draws is pinned to
// the foot at its own height while it does, so no figure moves or rewraps on the way. Folding, one drawing fades out as the
// other fades in. Until 2026-12-22 it swapped in one frame.
//
// This one animates `height`, where a tray's fold only slides (motion/fold.ts): the panel is a rounded pane of glass, and
// scaling or clipping it would bend or lose its edge. The box of the cards above takes up the difference frame by frame,
// so its foot rides the panel's edge both ways, and what a tray unfolded there slides out and back in step with it. Which
// cards that box draws is decided against where the panel will stand, once, which the panel says as it sets off
// (`data-folds-to`, cornerHeight.ts).
export interface CapacityFoldHost {
    readonly panel: Readonly<Ref<HTMLElement | undefined>>;
    // The rows' own column, while it is drawn, and what changes when it holds others.
    readonly column: Readonly<Ref<HTMLElement | null | undefined>>;
    readonly rows: () => string;
}

// A row as it was last drawn: how far its top edge stood above the panel's foot, and its box.
interface RowStood {
    readonly up: number;
    readonly box: DOMRect;
    // The widths its cells stood at, which are the column's (a row is a subgrid of it) and are lost to a row taken out of it.
    readonly tracks: string;
}
interface PanelStood {
    readonly foot: number;
    readonly height: number;
    readonly rows: ReadonlyMap<HTMLElement, RowStood>;
}

const pin = (view: HTMLElement, height: number): void => {
    Object.assign(view.style, { position: `absolute`, insetInline: `0`, bottom: `0`, height: `${height}px` });
};
const unpin = (view: HTMLElement): void => {
    Object.assign(view.style, { position: ``, insetInline: ``, bottom: ``, height: `` });
};

const rowsOf = (column: HTMLElement, foot: number): Map<HTMLElement, RowStood> =>
    new Map(
        rowsUnder(column)
            .flat()
            .filter(canAnimate)
            .map((row) => {
                const box = row.getBoundingClientRect();
                const tracks = row.parentElement === null ? `` : getComputedStyle(row.parentElement).gridTemplateColumns;
                return [row, { up: foot - box.top, box, tracks }];
            }),
    );

// A row that has left the column, drawn where it stood while it fades. It is Vue's no longer, so nothing else moves it.
const fadeRow = (row: HTMLElement, { up, box, tracks }: RowStood, view: HTMLElement): void => {
    row.setAttribute(`aria-hidden`, `true`);
    row.inert = true;
    Object.assign(row.style, {
        position: `absolute`,
        margin: `0`,
        bottom: `${up - box.height}px`,
        left: `${box.left - view.getBoundingClientRect().left}px`,
        width: `${box.width}px`,
        gridTemplateColumns: tracks,
    });
    view.append(row);
    row.animate([{ opacity: 0 }], { duration: FOLD_MS / 2, easing: `ease-out`, fill: `forwards` });
};

// THE PANEL FROM ONE HEIGHT TO ANOTHER, saying which it is on its way to. One move at a time, a fold's or its rows'.
const panelTravel = () => {
    let sizing: Animation | undefined;
    // Puts back what the move under way holds in place.
    let rest = (): void => {};
    return {
        // `landed` puts back what was held in place for this move.
        start: (box: HTMLElement, from: number, to: number, landed: () => void): void => {
            Object.assign(box.style, { overflow: `clip`, flexShrink: `0` });
            const run = box.animate([{ height: `${from}px` }, { height: `${to}px` }], { duration: FOLD_MS, easing: FOLD_EASE });
            sizing = run;
            box.setAttribute(FOLDS_TO, String(to));
            rest = () => {
                rest = () => {};
                Object.assign(box.style, { overflow: ``, flexShrink: `` });
                box.removeAttribute(FOLDS_TO);
                landed();
            };
            run.finished.then(
                () => sizing === run && rest(),
                // Cut short by the next move, which has the panel's styles now.
                () => {},
            );
        },
        // Stops it where it is, for a move that takes over what it held.
        cut: (): void => sizing?.cancel(),
        // Stops it and puts back what it held, so the panel can be measured at its own height.
        settle: (): void => {
            sizing?.cancel();
            rest();
        },
    };
};

// Slides the rows that stay from where they stood and fades the ones that left there; answers what takes the latter away.
const playRows = (was: PanelStood, list: HTMLElement, foot: number, view: HTMLElement): (() => void) => {
    for (const [row, { up }] of rowsOf(list, foot)) {
        const dy = up - (was.rows.get(row)?.up ?? up);
        if (Math.abs(dy) >= 0.5) {
            slideFrom(row, dy);
        }
    }
    const gone = [...was.rows].filter(([row]) => !row.isConnected);
    for (const [row, place] of gone) {
        fadeRow(row, place, view);
    }
    return () => gone.forEach(([row]) => row.remove());
};

// THE CHAT BESIDE IT DECIDES WHICH ROWS IT DRAWS (chatCapacity.ts `drawnRows`: its own account, whatever is left on it), so
// reading the next chat adds or takes one. The rows that stay slide from where they stood, one that leaves fades there, and
// one that arrives plays in on its own (useRowReveal). Until 2026-12-24 the panel was a row taller in one frame.
const useRowGlide = ({ panel, column, rows }: CapacityFoldHost, travel: ReturnType<typeof panelTravel>, folding: () => boolean): void => {
    let stood: PanelStood | undefined;
    const glide = (was: PanelStood, box: HTMLElement, list: HTMLElement): void => {
        const view = [...box.children].find((child) => child.contains(list));
        if (!canAnimate(view)) {
            return;
        }
        travel.settle();
        for (const row of was.rows.keys()) {
            stopSlide(row);
        }
        const foot = box.getBoundingClientRect().bottom;
        const to = box.offsetHeight;
        // In the chat's own rail it hangs from its top edge instead, and the whole chat has changed beside it.
        if (Math.abs(to - was.height) < 1 || Math.abs(foot - was.foot) >= 1) {
            return;
        }
        const scrolls = list.scrollHeight > list.clientHeight;
        pin(view, view.offsetHeight);
        // A row sliding past the column's edge is still in the panel, and must not flash a scrollbar in it.
        list.style.overflow = scrolls ? `` : `visible`;
        const clear = playRows(was, list, foot, view);
        travel.start(box, was.height, to, () => {
            unpin(view);
            list.style.overflow = ``;
            clear();
        });
    };
    watch(
        rows,
        () => {
            const box = panel.value;
            const list = column.value;
            stood = undefined;
            if (!folding() && !lessMotion() && canAnimate(box) && canAnimate(list)) {
                const foot = box.getBoundingClientRect().bottom;
                stood = { foot, height: box.offsetHeight, rows: rowsOf(list, foot) };
            }
        },
        { flush: `pre` },
    );
    watch(
        rows,
        () => {
            const was = stood;
            stood = undefined;
            if (was !== undefined && canAnimate(panel.value) && canAnimate(column.value)) {
                glide(was, panel.value, column.value);
            }
        },
        { flush: `post` },
    );
};

export const useCapacityFold = (host: CapacityFoldHost) => {
    const { panel } = host;
    let from = 0;
    let folding = false;
    const travel = panelTravel();
    useRowGlide(host, travel, () => folding);

    const still = (view: Element): boolean => lessMotion() || !canAnimate(view) || !canAnimate(panel.value);

    return {
        // Read before anything is pinned: mid-way through a fold, that is the height it has reached.
        beforeLeave: (view: Element): void => {
            if (still(view) || !(view instanceof HTMLElement) || panel.value === undefined) {
                return;
            }
            folding = true;
            from = panel.value.offsetHeight;
            pin(view, view.offsetHeight);
            view.style.pointerEvents = `none`;
        },
        leave: (view: Element, done: () => void): void => {
            if (still(view)) {
                done();
                return;
            }
            const fade = view.animate([{ opacity: 0 }], { duration: FOLD_MS / 2, easing: `ease-out`, fill: `forwards` });
            fade.finished.then(done, done);
        },
        enter: async (view: Element, done: () => void): Promise<void> => {
            if (still(view)) {
                done();
                return;
            }
            // The column shows its insides in a render of its own (Await), still before this frame paints.
            await nextTick();
            const box = panel.value;
            if (!canAnimate(box) || !canAnimate(view) || !view.isConnected) {
                folding = false;
                done();
                return;
            }
            travel.cut();
            const to = box.offsetHeight;
            pin(view, view.offsetHeight);
            view.animate([{ opacity: 0 }, { opacity: 1 }], { duration: FOLD_MS, easing: FOLD_EASE });
            travel.start(box, from, to, () => {
                folding = false;
                unpin(view);
                done();
            });
        },
    };
};
