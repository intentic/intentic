import { onMounted, onUnmounted, type Ref } from "vue";

// WHAT INTENTIC OS'S BAR TAKES FROM THE PAGE UNDER IT (docs/architecture/os.md "The screen"). The bar has no ground of its
// own: it lies over the top of the sandbox's columns, so the open view's own surface (the board's wallpaper, the chat's
// surface, a settings index's card) runs up under it the way a desktop's picture runs under a menu bar. What the view
// keeps clear is measured rather than declared, as the desktop window's buttons do with their corner
// (workbench/window/controlsReserve.ts): every row the bar lies over gives up the bar's height at its top, drawn as a
// transparent border so the row's own fill runs on under it and none of its own padding is overridden (styles.css
// `[data-os-band]`):
//   - a column's top row (`.view-header`), which every full-height column starts with;
//   - a surface with no row along its top (`[data-window-band]`, the wide chat panel), handed the height as its
//     `--window-band`, which it already keeps clear;
//   - a page that starts at the top of its column with no row of its own (`[data-os-room]`, a settings index's body).

/** Every row or surface the bar can lie over, as one selector. */
const BAND_OCCUPANT = `.view-header, [data-window-band], [data-os-room]`;

/** The attribute a row wears while the bar lies over it; its room is the inline `--os-band-room`. */
const BAND_MARK = `data-os-band`;
const ROOM = `--os-band-room`;

export interface BandEdges {
    readonly top: number;
    readonly bottom: number;
    readonly left: number;
    readonly right: number;
}

/**
 * How much of its top each row gives up: the rows starting inside the bar's band and reaching across its span, each by
 * as much of the band as lies below its top. A row already giving room keeps it while it is on screen, even scrolled
 * up past the band's top (a page scrolling in its column), so scrolling never makes the page jump; it is given up only
 * once the row is out of the bar's span, out of sight, or laid out below the band. A surface holding a row that gives
 * room gives none itself (the chat panel under its own tab row): the row is its top, as with the window's buttons. Pure.
 */
export const bandRooms = <Box>(
    boxes: readonly Box[],
    edgesOf: (box: Box) => BandEdges,
    band: BandEdges,
    held: ReadonlyMap<Box, number>,
    holds: (outer: Box, inner: Box) => boolean,
): Map<Box, number> => {
    const rooms = new Map<Box, number>();
    for (const box of boxes) {
        const edges = edgesOf(box);
        const shown = edges.bottom > edges.top && edges.right > edges.left;
        const across = edges.right > band.left && edges.left < band.right;
        if (!shown || !across || edges.top >= band.bottom) {
            continue;
        }
        const kept = held.get(box);
        if (edges.top < band.top - 1) {
            // Scrolled up past the band: what it gave while it stood there, never a share measured from where it is now.
            if (kept !== undefined) {
                rooms.set(box, kept);
            }
            continue;
        }
        rooms.set(box, Math.round(band.bottom - Math.max(edges.top, band.top)));
    }
    const given = [...rooms.keys()];
    for (const outer of given) {
        if (given.some((inner) => inner !== outer && holds(outer, inner))) {
            rooms.delete(outer);
        }
    }
    return rooms;
};

/** Whether a batch of DOM records put a row the bar can lie over into the page or took one out of it. */
const occupantsChanged = (records: readonly MutationRecord[]): boolean =>
    records.some((record) =>
        [...record.addedNodes, ...record.removedNodes].some(
            (node) => node instanceof Element && (node.matches(BAND_OCCUPANT) || node.querySelector(BAND_OCCUPANT) !== null),
        ),
    );

interface RowWatch {
    /** The rows to watch for resizing from now on: every one the last measure found. */
    readonly rows: (boxes: readonly HTMLElement[]) => void;
    readonly stop: () => void;
}

/** Calls `changed` whenever something may have moved a row under `bar` (and `now` when a row arrives or leaves), until stopped. */
const watchRows = (bar: HTMLElement, shell: HTMLElement, changed: () => void, now: () => void): RowWatch => {
    const watched = new Set<HTMLElement>();
    const resizes = new ResizeObserver(changed);
    resizes.observe(bar);
    // A view mounts its rows through a dynamic import, after every event below: measured at the microtask checkpoint
    // after the patch that inserted them, still before it is painted, so no frame shows a row under the bar.
    const arrivals = new MutationObserver((records) => {
        if (occupantsChanged(records)) {
            now();
        }
    });
    arrivals.observe(shell, { childList: true, subtree: true });
    window.addEventListener(`resize`, changed);
    // A column shown or hidden (the chat folded away, the opened tabs tucked) moves no row's size, only its place.
    window.addEventListener(`click`, changed, true);
    window.addEventListener(`keyup`, changed, true);
    return {
        stop: (): void => {
            resizes.disconnect();
            arrivals.disconnect();
            watched.clear();
            window.removeEventListener(`resize`, changed);
            window.removeEventListener(`click`, changed, true);
            window.removeEventListener(`keyup`, changed, true);
        },
        rows: (boxes) => {
            for (const box of watched) {
                if (!boxes.includes(box)) {
                    resizes.unobserve(box);
                    watched.delete(box);
                }
            }
            for (const box of boxes) {
                if (!watched.has(box)) {
                    resizes.observe(box);
                    watched.add(box);
                }
            }
        },
    };
};

/**
 * Keeps the rows under `bar` clear of it while the calling component lives: the bar's own element, whose parent is the
 * shell whose columns it lies over (overlays, which portal to the body, are never under it).
 */
export function useOsBand(bar: Readonly<Ref<HTMLElement | null>>): void {
    let held = new Map<HTMLElement, number>();
    let scheduled = 0;
    let watching: RowWatch | undefined;

    const release = (box: HTMLElement): void => {
        box.style.removeProperty(ROOM);
        box.removeAttribute(BAND_MARK);
    };

    const measure = (): void => {
        scheduled = 0;
        const shell = bar.value?.parentElement ?? null;
        if (bar.value === null || shell === null) {
            return;
        }
        const band = bar.value.getBoundingClientRect();
        const boxes = [...shell.querySelectorAll<HTMLElement>(BAND_OCCUPANT)];
        watching?.rows(boxes);
        // One box each, read once: `getBoundingClientRect` is a layout flush, and this runs on resize frames.
        const edges = new Map(boxes.map((box) => [box, box.getBoundingClientRect()]));
        const next = bandRooms(boxes, (box) => edges.get(box) ?? band, band, held, (outer, inner) => outer.contains(inner));
        for (const box of held.keys()) {
            if (!next.has(box)) {
                release(box);
            }
        }
        for (const [box, room] of next) {
            if (held.get(box) !== room) {
                box.style.setProperty(ROOM, `${room}px`);
                box.setAttribute(BAND_MARK, ``);
            }
        }
        held = next;
    };
    const schedule = (): void => {
        if (scheduled === 0) {
            scheduled = requestAnimationFrame(measure);
        }
    };
    const now = (): void => {
        if (scheduled !== 0) {
            cancelAnimationFrame(scheduled);
        }
        measure();
    };

    onMounted(() => {
        const shell = bar.value?.parentElement ?? null;
        if (bar.value !== null && shell !== null) {
            watching = watchRows(bar.value, shell, schedule, now);
        }
        measure();
    });
    onUnmounted(() => {
        watching?.stop();
        if (scheduled !== 0) {
            cancelAnimationFrame(scheduled);
        }
        for (const box of held.keys()) {
            release(box);
        }
        held = new Map();
    });
}
