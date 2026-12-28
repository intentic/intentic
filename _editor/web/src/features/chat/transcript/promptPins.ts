// Measures which .chat-prompt rows are stuck against the scroller's top, sharing observers and a scroll listener per scroller.
// One IntersectionObserver tracks visible prompts; one ResizeObserver watches prompts, content and the scroller.
// Each pass measures visible prompts with all reads before writes, avoiding per-prompt forced layouts during streaming.

export interface PinnedPrompt {
    // The prompt row, which is `position: sticky` (chat.css).
    readonly element: HTMLElement;
    // Its turn, which carries `--chat-pin` for anything else sticky inside it (an open mark bar parks below the prompt).
    readonly host: HTMLElement | null;
    // Told whether the prompt is stuck; the row wears `.chat-prompt-pinned` from it.
    readonly pinned: (value: boolean) => void;
}

interface Row extends PinnedPrompt {
    // On screen, per the group's IntersectionObserver.
    visible: boolean;
    // The row's height while it wraps, remembered because a collapsed row cannot be asked what it would grow back to.
    loose: number;
    // What was last written as `--chat-pin`, so an unchanged height writes nothing. Written while the prompt is stuck in
    // view and left standing after: nothing in its turn reads it until then, and every write restyles the whole turn. Told
    // to every turn above the view as well, it restyled a long chat whole, twice, as it opened (2026-12-22).
    published: string | undefined;
}

interface Group {
    readonly scroller: HTMLElement;
    readonly rows: Map<Element, Row>;
    readonly intersection: IntersectionObserver;
    readonly resize: ResizeObserver;
    readonly onScroll: () => void;
    // Rows to measure on the next pass whether or not they are on screen: just registered, just crossed the edge of the
    // view, or just resized.
    readonly dirty: Set<Row>;
    // How tall a stuck prompt drew last. They are one line each, so it is what the next one will cover before it has drawn
    // that, and its turn is told once rather than at both heights.
    title: number | undefined;
    queued: boolean;
    // Whether the scroller's `overflow-anchor` is held off, for a collapse drawn near the top (`lifts`, below).
    anchorOff: boolean;
    // How far below the edge the topmost prompt in view started at the last pass (`watchLine`).
    top: number;
}

const groups = new WeakMap<HTMLElement, Group>();

// One measurement over the rows that can be stuck (on screen) and the ones owed a look (dirty). Reads first — the
// scroller's edge once, then each row — and writes after, so the whole pass is one layout.
//
// PINNING SHORTENS THE TRANSCRIPT BY WHAT THE ONE-LINE TITLE FREES, so the pin cannot be measured without hysteresis worth
// that much: parked at the foot of the scroller there is no scroll left below to absorb the loss, the browser clamps
// scrollTop to the smaller maximum, and the row's own flow position drops by the freed px — past the edge, which unpins
// it, which restores the height, which pins it again, at frame rate, for as long as the reader stays at the foot of a
// turn whose remaining content is within one collapse of filling the pane. Below the edge by less than its own collapse
// freed, plus PIN_SLACK, a row is still the pinned one. Compared against the midpoint of the row's 1px sticky offset
// (`top: -1px`).
//
// WITHOUT THE SLACK THAT HYSTERESIS HAS NO WIDTH: "freed" exactly cancels the drop, so pinned and loose ask the same
// question of the same scroll position, and the answer is only stable if the two agree to the pixel. They do not: the
// clamped scroll position is snapped to whole pixels, so a collapse that freed 97.5px drops the row 97 or 98, and a
// reader parked inside that pixel saw the prompt open and shut at frame rate, indefinitely, while an idle turn left the
// transcript still (2026-11-25, two wake prompts in a row at the foot of a waiting turn). The slack gives the band a
// width the rounding cannot cross; heights are read fractional so it is the scroll snap alone that slack has to cover.
const PIN_SLACK = 2;

// SCROLLED TO THE TOP OF A TRANSCRIPT TALLER THAN THE PANE, NOTHING CAN CARRY A ROW BACK OVER THE EDGE, so there is no
// hold. What does is the foot: the clamp, and stick-to-bottom following the regrown row down. A reader at the top of an
// overflowing transcript is not at its foot, and the browser does not anchor a scroller at offset 0. Without this, a long
// first prompt pinned at the foot never let go: scrolled all the way up it still sat within its own collapse of the edge,
// one line over the Context figure in the seam above it (ChatSystemPrompt).
const atTop = (scroller: HTMLElement): boolean => scroller.scrollTop <= 0 && scroller.scrollHeight > scroller.clientHeight;

// A ROW COLLAPSING NEAR THE TOP WOULD SCROLL THE READER BACK TO THE TOP, so the frame that draws it has no scroll
// anchoring. Anchoring keeps the words under the row still by scrolling back up by what the collapse freed, which is what
// the hold above is built around mid-transcript. Scrolled down by less than that, it can only scroll back to 0, where
// `atTop` opens the row again: every wheel step shorter than the collapse came to nothing, the prompt shutting and opening
// as it went, and only a step that cleared it at once got through (2026-12-14: a first prompt 195px tall, 86px down,
// freeing 132). Without anchoring the reader stays where they scrolled and the words move up into the room the title
// freed. A row's open height bounds what its collapse can free, so anchoring is off while a row about to collapse is
// fewer pixels down than that, and back on at the next scroll. Not as soon as the collapse is drawn: Chromium keeps the
// spot it was anchoring on while anchoring is off, and makes up the whole collapse the moment it is on again, so the
// reader went back to the top all the same (2026-12-28). A scroll is what drops that spot.
const holdAnchor = (group: Group, off: boolean): void => {
    if (off === group.anchorOff) {
        return;
    }
    group.anchorOff = off;
    if (off) {
        group.scroller.style.setProperty(`overflow-anchor`, `none`);
    } else {
        group.scroller.style.removeProperty(`overflow-anchor`);
    }
};

// Who asks how near a scroller's top edge its topmost prompt stands (panel/line/barLine.ts), told on every pass.
const lines = new WeakMap<HTMLElement, (top: number) => void>();

const tellLine = (group: Group, top: number): void => {
    group.top = top;
    lines.get(group.scroller)?.(top);
};

// `moved`: the pass is a scroll's own, the only kind that may turn anchoring back on (`holdAnchor`).
const measure = (group: Group, moved = false): void => {
    const rows = [...group.rows.values()].filter((row) => row.visible || group.dirty.has(row));
    group.dirty.clear();
    if (rows.length === 0) {
        holdAnchor(group, group.anchorOff && !moved);
        tellLine(group, Number.POSITIVE_INFINITY);
        return;
    }
    const edge = group.scroller.getBoundingClientRect().top + group.scroller.clientTop;
    const top = atTop(group.scroller);
    const scrolled = group.scroller.scrollTop;
    const readings = rows.map((row) => {
        // Read off the row rather than off its `pinned` state, which leads the DOM by a render: the next measurement has
        // to account for the geometry on screen, not the intent.
        const collapsed = row.element.classList.contains(`chat-prompt-pinned`);
        const box = row.element.getBoundingClientRect();
        if (!collapsed) {
            row.loose = box.height;
        }
        if (collapsed && !row.element.classList.contains(`chat-prompt-open`)) {
            group.title = box.height;
        }
        const hold = collapsed && !top ? Math.max(0, row.loose - box.height) + PIN_SLACK : 0;
        const stuck = box.top < edge - 0.5 + hold;
        // A prompt its turn carried off the top is stuck too, with nothing of that turn left on screen to tell.
        const shown = stuck && box.top + box.height > edge;
        return {
            row,
            height: collapsed ? box.height : Math.min(box.height, group.title ?? box.height),
            stuck,
            shown,
            // One kept pinned a little below the edge (`hold`, above) is stuck all the same.
            top: shown ? 0 : box.top + box.height > edge ? box.top - edge : Number.POSITIVE_INFINITY,
            lifts: stuck && !collapsed && scrolled < row.loose,
        };
    });
    const lifting = readings.some(({ lifts }) => lifts);
    holdAnchor(group, lifting || (group.anchorOff && !moved));
    for (const { row, height, stuck, shown } of readings) {
        // What this row covers while pinned: the row's last pixel sits 1px above the scroller's edge (`top: -1px`).
        const cover = `${height - 1}px`;
        if (shown && cover !== row.published) {
            row.published = cover;
            row.host?.style.setProperty(`--chat-pin`, cover);
        }
        row.pinned(stuck);
    }
    // At the very top nothing was scrolled onto the edge: a prompt there is where the transcript begins.
    tellLine(group, scrolled <= 0 ? Number.POSITIVE_INFINITY : Math.min(...readings.map((reading) => reading.top)));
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
        title: undefined,
        queued: false,
        anchorOff: false,
        top: Number.POSITIVE_INFINITY,
        intersection: new IntersectionObserver(
            (entries) => {
                for (const entry of entries) {
                    const row = rows.get(entry.target);
                    if (row !== undefined) {
                        row.visible = entry.isIntersecting;
                        // Measured on the way out too: a row carried off the top by its turn is left saying so.
                        dirty.add(row);
                    }
                }
                measure(group);
            },
            { root: scroller },
        ),
        resize: new ResizeObserver((entries) => {
            for (const entry of entries) {
                const row = rows.get(entry.target);
                if (row !== undefined) {
                    // A prompt that grew or shrank (a clamped prompt opened) owes its turn a new `--chat-pin`.
                    dirty.add(row);
                }
            }
            measure(group);
        }),
        onScroll: () => measure(group, true),
    };
    const { resize, onScroll } = group;
    // A row crosses the edge with nothing scrolled, too: content above it changes height or the box around it resizes.
    // Scroll anchoring hides most of that, but it is suppressed on any frame that changes a computed style on the
    // anchor's ancestors, which is what folding a row is, so both boxes are watched: the scroller's own (the pane or
    // window resized it) and the wrapper inside it (ChatPane's `content`, which grows as the turn does).
    resize.observe(scroller);
    if (scroller.firstElementChild !== null) {
        resize.observe(scroller.firstElementChild);
    }
    scroller.addEventListener(`scroll`, onScroll, { passive: true });
    groups.set(scroller, group);
    return group;
};

const release = (group: Group, row: Row): void => {
    group.rows.delete(row.element);
    group.dirty.delete(row);
    group.intersection.unobserve(row.element);
    group.resize.unobserve(row.element);
    row.host?.style.removeProperty(`--chat-pin`);
    if (group.rows.size === 0) {
        holdAnchor(group, false);
        group.intersection.disconnect();
        group.resize.disconnect();
        group.scroller.removeEventListener(`scroll`, group.onScroll);
        groups.delete(group.scroller);
        tellLine(group, Number.POSITIVE_INFINITY);
    }
};

// Watches one prompt in its scroller until the returned release is called (the row unmounted, stopped being a prompt).
// Measured once the render that mounted it is done, so a prompt already stuck (a transcript restored at the bottom)
// starts out pinned.
export const pinPrompt = (scroller: HTMLElement, prompt: PinnedPrompt): (() => void) => {
    const group = groupOf(scroller);
    // Taken to be on screen until the IntersectionObserver first says otherwise, as a scroll or resize landing before
    // its first report must still measure a row that mounted already stuck.
    const row: Row = { ...prompt, visible: true, loose: 0, published: undefined };
    group.rows.set(prompt.element, row);
    group.intersection.observe(prompt.element);
    group.resize.observe(prompt.element);
    group.dirty.add(row);
    queue(group);
    return () => release(group, row);
};

/**
 * Tells `tell` how far below the scroller's top edge its topmost prompt in view starts, in pixels: 0 for one stuck there,
 * Infinity with none in view or nothing scrolled. Told at once, then on every pass, until the returned release.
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
