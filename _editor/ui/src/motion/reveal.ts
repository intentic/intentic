import { onBeforeUnmount, onMounted, type Ref, watch } from "vue";
import { canAnimate } from "./fold.js";
import { lessMotion } from "./choice.js";

// Reveals a rail's rows top to bottom; headings and empty-lane notes stay still. For rows that are boxes of their own or
// words on a surface already standing: rows that are pieces of one sheet come apart in it (the agents board, boardOpening.ts).
// Delays cap at the eighth row so even long lists finish in under half a second. Skipped when motion is off.
// Compositor-only translate/opacity animations preserve a card's own transform, hold the first frame during delay
// (backwards fill), and leave no animation on a row at rest.

/** How long one row takes to arrive. */
export const REVEAL_MS = 240;
/** The step between one row and the next. */
export const REVEAL_STEP_MS = 32;
/** Rows past this one start with it. */
export const REVEAL_ROWS = 8;
/** How far a row rises into its place. */
export const REVEAL_RISE_PX = 8;
// The house curve (motion.css `--ease-smooth`): most of the way there in the first frames, then a long settle.
const REVEAL_EASE = `cubic-bezier(0.22, 1, 0.36, 1)`;
// Tags this module's animations among an element's, so nothing else's is mistaken for one.
const REVEAL = `row-reveal`;

const ROW = `[data-reveal]`;

/**
 * The rows (`[data-reveal]`) under `root`, in their order. One nested in another (a card's children) travels with its card
 * rather than arriving again on its own.
 */
export const rowsUnder = (root: Element): Element[] =>
    [...root.querySelectorAll(ROW)].filter((row) => {
        const owner = row.parentElement?.closest(ROW) ?? null;
        return owner === null || !root.contains(owner);
    });

const playRow = (row: Element, delay: number): void => {
    if (!canAnimate(row)) {
        return;
    }
    row.animate(
        [
            { opacity: 0, translate: `0 ${REVEAL_RISE_PX}px` },
            { opacity: 1, translate: `0 0` },
        ],
        { duration: REVEAL_MS, delay, easing: REVEAL_EASE, fill: `backwards`, id: REVEAL },
    );
};
const delayOf = (place: number): number => Math.min(place, REVEAL_ROWS - 1) * REVEAL_STEP_MS;

/** Plays rows into place: row `i` starts `i` steps after the first (capped at REVEAL_ROWS). */
export const revealRows = (rows: readonly Element[]): void => {
    if (!lessMotion()) {
        rows.forEach((row, place) => playRow(row, delayOf(place)));
    }
};

export interface RowRevealOptions {
    /** What changes when rows come and go: a render that changes it is when new rows are looked for. */
    readonly key: () => string;
    /**
     * How long after mounting the first rows may still turn up and be played in as the list's opening (ms), for a list
     * whose rows are read after it mounts. Past it, an empty list simply fills. Default 1500.
     */
    readonly wait?: number;
    /**
     * Whether a row that arrives after the opening plays in too, on its own (several at once in their order): a new
     * item on a checklist, a chat starting in a lane, a whole role's lanes swapped in. Off, later rows simply appear.
     */
    readonly arrivals?: boolean;
    /** Whether the opening plays at all. Off, for a list shown with a whole that arrives as one, its first rows are simply there. */
    readonly opening?: boolean;
}

/** Plays the rows under `root` in as the list opens, and (with `arrivals`) each row that arrives later. */
export const useRowReveal = (root: Readonly<Ref<Element | null | undefined>>, { key, wait = 1500, arrivals = false, opening = true }: RowRevealOptions): void => {
    const seen = new WeakSet<Element>();
    // The opening has played, or had nothing to play: from here on a row that arrives is news.
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    // The rows that have not been drawn before, in their order; each is told once.
    const fresh = (): Element[] => {
        const rows = root.value ? rowsUnder(root.value).filter((row) => !seen.has(row)) : [];
        rows.forEach((row) => seen.add(row));
        return rows;
    };
    const settle = (): void => {
        clearTimeout(timer);
        fresh();
        settled = true;
    };
    const look = (): void => {
        const rows = fresh();
        if (rows.length === 0) {
            return;
        }
        if (settled ? arrivals : opening) {
            revealRows(rows);
        }
        if (!settled) {
            // The next frame, so a row the opening render is still drawing counts as part of it.
            requestAnimationFrame(settle);
        }
    };

    onMounted(() => {
        look();
        timer = setTimeout(settle, wait);
    });
    watch(key, look, { flush: `post` });
    onBeforeUnmount(() => clearTimeout(timer));
};

// ROWS LEAVING, THE REVEAL PLAYED BACK. When a press takes a run of rows away together (the chat rail's Clear), they go
// in the order they arrived: top to bottom, each fading as it settles back to the board's leaving scale, so the reader
// sees what was taken before the column closes up over it. Quicker than the arrival, as an exit should be: each row on
// the house `--motion-quick`, half the arrival's step, the same cap, so a full lane is gone in about a quarter second. The rows hold their last
// frame (`forwards`) until whoever removes them does; the caller removes them once the promise settles, and cancels
// what it plays on any that stay (`settleDismissed`). With motion off it settles at once, having played nothing.

/** How long one row takes to leave. */
export const DISMISS_MS = 150;
/** The step between one row leaving and the next. */
export const DISMISS_STEP_MS = REVEAL_STEP_MS / 2;
/** The scale a leaving row settles to: the board's own leave (cardComings.ts). */
const DISMISS_SCALE = 0.95;
// Tags this module's exits among an element's animations, so `settleDismissed` cancels only its own.
const DISMISS = `row-dismiss`;

/** Plays rows out in reading order; resolves once the last has left, or at once with motion off. */
export const dismissRows = async (rows: readonly Element[]): Promise<void> => {
    if (lessMotion()) {
        return;
    }
    const runs = rows.filter(canAnimate).map((row, index) =>
        row.animate(
            [
                { opacity: 1, scale: `1` },
                { opacity: 0, scale: `${DISMISS_SCALE}` },
            ],
            { duration: DISMISS_MS, delay: Math.min(index, REVEAL_ROWS - 1) * DISMISS_STEP_MS, easing: `ease-in`, fill: `forwards`, id: DISMISS },
        ),
    );
    // A run cancelled under it (its row removed early, the view unmounting) counts as gone.
    // `finished` only rejects with the AbortError of a cancelled animation, which is the "gone" above.
    await Promise.all(runs.map((run) => run.finished.catch(() => undefined)));
};

/** Drops the exits `dismissRows` left holding, so a row that survived the removal it was played for is drawn again. */
export const settleDismissed = (rows: readonly Element[]): void => {
    for (const row of rows) {
        for (const run of row.getAnimations?.() ?? []) {
            if (run.id === DISMISS) {
                run.cancel();
            }
        }
    }
};
