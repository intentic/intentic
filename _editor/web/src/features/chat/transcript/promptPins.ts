// WHICH PROMPTS STAND AS THE TITLE OF THEIR TURN: the ones whose bubble has rolled up behind the transcript's top edge while
// their answer is still on screen. The rolling is CSS alone (chat.css `.chat-prompt-fold`), and the title lies over the turn
// (ChatPromptTitle.vue), so nothing this answers moves a row: a title that comes or goes leaves the scroll where it was.
// One IntersectionObserver, one ResizeObserver and one scroll listener per scroller; a pass does its reads before its writes.

export interface PinnedPrompt {
    // Where the prompt stands, as far as anything in the pane is concerned: its turn, top to bottom.
    readonly turn: HTMLElement;
    // The line that crosses the edge as the bubble above it has rolled up (chat.css `.chat-prompt-mark`).
    readonly mark: HTMLElement;
    readonly pinned: (value: boolean) => void;
}

interface Row extends PinnedPrompt {
    // Whether its turn is near the screen, per the group's IntersectionObserver.
    near: boolean;
}

interface Group {
    readonly scroller: HTMLElement;
    readonly rows: Map<Element, Row>;
    readonly intersection: IntersectionObserver;
    readonly resize: ResizeObserver;
    readonly onScroll: () => void;
    // Rows to measure on the next pass whether or not they are near: just registered, or just gone off.
    readonly dirty: Set<Row>;
    queued: boolean;
    // How far below the edge the topmost prompt in view started at the last pass (`watchLine`).
    top: number;
}

// How far above the edge a turn may end and have its title: drawn before it is scrolled back to, it comes in with its turn
// instead of fading in over it.
const AHEAD = 160;

const groups = new WeakMap<HTMLElement, Group>();

// Who asks how near a scroller's top edge its topmost prompt stands (panel/line/barLine.ts), told on every pass.
const lines = new WeakMap<HTMLElement, (top: number) => void>();

const tellLine = (group: Group, top: number): void => {
    group.top = top;
    lines.get(group.scroller)?.(top);
};

const measure = (group: Group): void => {
    const rows = [...group.rows.values()].filter((row) => row.near || group.dirty.has(row));
    group.dirty.clear();
    if (rows.length === 0) {
        tellLine(group, Number.POSITIVE_INFINITY);
        return;
    }
    const edge = group.scroller.getBoundingClientRect().top + group.scroller.clientTop;
    const readings = rows.map((row) => {
        const turn = row.turn.getBoundingClientRect();
        // Half a pixel, so a turn lying exactly on the edge does not depend on how its place was rounded.
        const rolled = row.mark.getBoundingClientRect().top < edge - 0.5;
        const pinned = rolled && turn.bottom > edge - AHEAD;
        // Rolling up but not yet a title, it is on its way to the line and does not have it.
        const top = turn.bottom <= edge ? Number.POSITIVE_INFINITY : pinned ? 0 : Math.max(1, turn.top - edge);
        return { row, pinned, top };
    });
    for (const { row, pinned } of readings) {
        row.pinned(pinned);
    }
    // At the very top nothing was scrolled onto the edge: a prompt there is where the transcript begins.
    tellLine(group, group.scroller.scrollTop <= 0 ? Number.POSITIVE_INFINITY : Math.min(...readings.map((reading) => reading.top)));
};

// Several prompts mount in one render; they are measured together once it is done, not one layout each.
const queue = (group: Group): void => {
    if (group.queued) {
        return;
    }
    group.queued = true;
    queueMicrotask(() => {
        group.queued = false;
        measure(group);
    });
};

const groupOf = (scroller: HTMLElement): Group => {
    const existing = groups.get(scroller);
    if (existing !== undefined) {
        return existing;
    }
    const rows = new Map<Element, Row>();
    const dirty = new Set<Row>();
    // The callbacks below reach the group only once the observers report, by which time it exists.
    const group: Group = {
        scroller,
        rows,
        dirty,
        queued: false,
        top: Number.POSITIVE_INFINITY,
        intersection: new IntersectionObserver(
            (entries) => {
                for (const entry of entries) {
                    const row = rows.get(entry.target);
                    if (row !== undefined) {
                        row.near = entry.isIntersecting;
                        // Measured on the way out too, or a turn scrolled off keeps the title it had.
                        dirty.add(row);
                    }
                }
                measure(group);
            },
            { root: scroller, rootMargin: `${AHEAD}px 0px 0px` },
        ),
        resize: new ResizeObserver(() => measure(group)),
        onScroll: () => measure(group),
    };
    const { resize, onScroll } = group;
    // A prompt crosses the edge with nothing scrolled, too: the pane or the window resized the scroller, or something above
    // it in the content (ChatPane's `content`, which grows as the turns do) changed height.
    resize.observe(scroller);
    if (scroller.firstElementChild !== null) {
        resize.observe(scroller.firstElementChild);
    }
    scroller.addEventListener(`scroll`, onScroll, { passive: true });
    groups.set(scroller, group);
    return group;
};

const release = (group: Group, row: Row): void => {
    group.rows.delete(row.turn);
    group.dirty.delete(row);
    group.intersection.unobserve(row.turn);
    if (group.rows.size === 0) {
        group.intersection.disconnect();
        group.resize.disconnect();
        group.scroller.removeEventListener(`scroll`, group.onScroll);
        groups.delete(group.scroller);
        tellLine(group, Number.POSITIVE_INFINITY);
    }
};

// Watches one prompt in its scroller until the returned release is called (the row unmounted, stopped being a prompt).
// Measured once the render that mounted it is done, so a transcript restored at the bottom starts out with its title.
export const pinPrompt = (scroller: HTMLElement, prompt: PinnedPrompt): (() => void) => {
    const group = groupOf(scroller);
    // Taken to be near until the IntersectionObserver first says otherwise, as a scroll or resize landing before its first
    // report must still measure it.
    const row: Row = { ...prompt, near: true };
    group.rows.set(prompt.turn, row);
    group.intersection.observe(prompt.turn);
    group.dirty.add(row);
    queue(group);
    return () => release(group, row);
};

/**
 * Tells `tell` how far below the scroller's top edge its topmost prompt in view starts, in pixels: 0 for one standing there
 * as its turn's title, Infinity with none in view or nothing scrolled. Told at once, then on every pass, until the returned
 * release.
 */
export const watchLine = (scroller: HTMLElement, tell: (top: number) => void): (() => void) => {
    lines.set(scroller, tell);
    tell(groups.get(scroller)?.top ?? Number.POSITIVE_INFINITY);
    return () => {
        if (lines.get(scroller) === tell) {
            lines.delete(scroller);
        }
    };
};
