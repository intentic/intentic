import { onBeforeUnmount, onMounted, onUpdated, type ShallowRef, shallowRef, type TemplateRef } from "vue";

// WHAT A CARD'S FACTS LINE GIVES UP WHEN IT RUNS SHORT, AND IN WHAT ORDER (CardFacts, and the clock closing its row). Each
// fact goes whole or falls back to its glyph, one after another from the least missed, until the rest fits: an ellipsis on
// every fact at once left "Opu…" and a bare person glyph beside a branch drawn in full (2026-12-25). The login goes last,
// since whose account paid is what tells a lane of cards apart, and like the rest it goes whole: "Clau…" beside a press
// named no account at all (2026-12-27, the owner). The card's peek still says it.
//
// Read off the drawn line, never estimated. Both forms of a fact stay laid out, the one not shown out of the flow
// (CutFact), so one read knows what every step would save, and what giving it back would cost.

export const CUT_ORDER = [
    // Where the branch was started from: the land press names it too.
    `from`,
    // The card's menu copies it and its own page spells it whole.
    `branch`,
    // The name of the sandbox's only API key, down to the key glyph: with no second key there is nothing to tell apart.
    `key`,
    // "Warm until 01:00" down to its sun and "01:00".
    `clock`,
    // Down to the desktop glyph.
    `machine`,
    // Down to its provider's mark and its tier (ModelMark).
    `model`,
    `metrics`,
    // Another sandbox's name, down to its logo.
    `sandbox`,
    `diff`,
    // How many agents it started: only the peek says it once this goes.
    `agents`,
    `login`,
] as const;
export type FactCut = (typeof CUT_ORDER)[number];

/** The steps a line has taken, as the ref itself: read by the facts and the clock that change with it, never by the card. */
export interface FactCuts {
    readonly taken: ShallowRef<ReadonlySet<FactCut>>;
}

const NONE: ReadonlySet<FactCut> = new Set();
export const createFactCuts = (): FactCuts => ({ taken: shallowRef(NONE) });

/** The steps a line takes, in order, until what is left of `need` fits `room`. One that saves nothing is passed over. */
export const cutsFor = (need: number, room: number, savings: ReadonlyMap<FactCut, number>): ReadonlySet<FactCut> => {
    const taken = new Set<FactCut>();
    let over = need - room;
    for (const cut of CUT_ORDER) {
        if (over <= 0) {
            break;
        }
        const saved = savings.get(cut) ?? 0;
        if (saved > 0) {
            taken.add(cut);
            over -= saved;
        }
    }
    return taken;
};

// A name's natural width comes rounded to whole pixels, and one lost to rounding is an ellipsis.
const ROUNDING_PX = 1;
// What a watch's words ask for beside the facts, and the glyph they fall back to (AgentCardClock `data-line-rest`).
const REST_REM = 6;
const REST_GLYPH_REM = 1;

const widthOf = (element: Element): number => element.getBoundingClientRect().width;
// What a box leaves for what is in it: the card's body stands in under its title by a padding of its own.
const roomIn = (box: Element): number => {
    const { paddingLeft, paddingRight } = getComputedStyle(box);
    return Math.max(0, widthOf(box) - (Number.parseFloat(paddingLeft) || 0) - (Number.parseFloat(paddingRight) || 0));
};
const gapOf = (element: Element): number => Number.parseFloat(getComputedStyle(element).columnGap) || 0;
const isOut = (element: Element): boolean => element.hasAttribute(`data-cut-out`);
const all = (within: Element, selector: string): HTMLElement[] => [...within.querySelectorAll<HTMLElement>(selector)];

// What a box asks for: its own width, with each name in it counted as it would read uncut and each filler at its floor.
const askedBy = (box: Element, rem: number): number =>
    widthOf(box) +
    all(box, `[data-line-name]`).reduce((sum, name) => sum + name.scrollWidth - name.clientWidth, 0) +
    all(box, `[data-line-rest]`).reduce((sum, rest) => sum + REST_REM * rem - widthOf(rest), 0);

// Asked and not measured decides what is on the line, since a name squeezed to nothing still wants its place.
const askedInRow = (boxes: readonly Element[], gap: number, rem: number): number => {
    const asked = boxes.flatMap((box) => (isOut(box) ? [] : [askedBy(box, rem)])).filter((width) => width > 0);
    return asked.reduce((sum, width) => sum + width, gap * Math.max(0, asked.length - 1));
};

// A step saves the difference between its two forms, or where it has one form, that and the gap before it.
const savedBy = (long: HTMLElement): number => {
    const width = widthOf(long);
    if (width === 0) {
        return 0;
    }
    const short = long.nextElementSibling;
    return short?.hasAttribute(`data-cut-short`) === true ? width - widthOf(short) : width + gapOf(long.parentElement ?? long);
};

const FOOTER = `[data-card-footer]`;

// The facts share the card's footer with its closing corner, or have a line to themselves. Either way the room is their
// container's, which nothing drawn on the line can change.
const readCuts = (line: HTMLElement, rem: number): ReadonlySet<FactCut> | undefined => {
    const row = line.closest<HTMLElement>(FOOTER) ?? line;
    const room = row.parentElement === null ? 0 : roomIn(row.parentElement);
    // Not laid out: a lane folded away, a component test.
    if (room === 0) {
        return undefined;
    }
    const facts = askedInRow([...line.children], gapOf(line), rem);
    const rest = row === line ? [] : [...row.children].filter((child) => child !== line && widthOf(child) > 0);
    const beside = rest.reduce((sum, child) => sum + askedBy(child, rem) + (facts > 0 ? gapOf(row) : 0), 0);
    const savings = new Map<FactCut, number>();
    let given = 0;
    for (const long of all(row, `[data-cut]`)) {
        const saved = savedBy(long);
        // SAFETY: CutFact is the only writer of `data-cut`, and its step is a FactCut.
        savings.set(long.dataset[`cut`] as FactCut, saved);
        given += isOut(long) ? saved : 0;
    }
    if (row.querySelector(`[data-line-rest]`) !== null) {
        savings.set(`clock`, (REST_REM - REST_GLYPH_REM) * rem);
    }
    return cutsFor(facts + beside + given + ROUNDING_PX, room, savings);
};

interface WatchedLine {
    readonly cuts: FactCuts;
    readonly watched: Set<Element>;
}

const lines = new Map<HTMLElement, WatchedLine>();
const lineOf = new WeakMap<Element, HTMLElement>();

// Every line due is read before any is written, so a board of cards costs one layout and not one a card.
const fit = (due: Iterable<HTMLElement>): void => {
    const rem = Number.parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
    const read = [...due].flatMap((line) => {
        const cuts = lines.get(line)?.cuts;
        const taken = cuts === undefined ? undefined : readCuts(line, rem);
        return cuts === undefined || taken === undefined ? [] : [{ cuts, taken }];
    });
    for (const { cuts, taken } of read) {
        const was = cuts.taken.value;
        if (was.size !== taken.size || [...taken].some((cut) => !was.has(cut))) {
            cuts.taken.value = taken;
        }
    }
};

// Made on the first line, since a module is read where there is no ResizeObserver (a component test's DOM).
let observer: ResizeObserver | undefined;
const observing = (): ResizeObserver | undefined => {
    if (observer === undefined && typeof ResizeObserver !== `undefined`) {
        // Fitted inside the callback, before the frame paints: the container and both forms of each fact keep their widths
        // whatever is cut, so what is observed is not moved by the answer.
        observer = new ResizeObserver((entries) => fit(new Set(entries.flatMap(({ target }) => lineOf.get(target) ?? []))));
    }
    return observer;
};

// A redraw can add a fact or reword a name in place, neither of which an observed box need show; read on the next frame.
const redrawn = new Set<HTMLElement>();
let frame = 0;
const fitOnFrame = (line: HTMLElement): void => {
    redrawn.add(line);
    frame ||= requestAnimationFrame(() => {
        frame = 0;
        const due = [...redrawn];
        redrawn.clear();
        fit(due);
    });
};

const watchLine = (line: HTMLElement): void => {
    const sizes = observing();
    const entry = lines.get(line);
    if (sizes === undefined || entry === undefined) {
        return;
    }
    const row = line.closest(FOOTER) ?? line;
    const now = new Set<Element>([line, ...(row.parentElement === null ? [] : [row.parentElement]), ...all(line, `[data-cut]`)]);
    for (const gone of [...entry.watched].filter((element) => !now.has(element))) {
        sizes.unobserve(gone);
        entry.watched.delete(gone);
    }
    for (const added of [...now].filter((element) => !entry.watched.has(element))) {
        entry.watched.add(added);
        lineOf.set(added, line);
        sizes.observe(added);
    }
};

/** Keeps `cuts` to what the drawn line has room for, for as long as the component drawing it is mounted. */
export const useFactFit = (lineEl: TemplateRef<HTMLElement>, cuts: FactCuts): void => {
    let line: HTMLElement | undefined;
    onMounted(() => {
        line = lineEl.value ?? undefined;
        if (line !== undefined) {
            lines.set(line, { cuts, watched: new Set() });
            watchLine(line);
        }
    });
    onUpdated(() => {
        if (line !== undefined) {
            watchLine(line);
            fitOnFrame(line);
        }
    });
    onBeforeUnmount(() => {
        if (line === undefined) {
            return;
        }
        for (const element of lines.get(line)?.watched ?? []) {
            observer?.unobserve(element);
        }
        lines.delete(line);
        redrawn.delete(line);
        // The closing clock outlives the facts line, which moves above the footer when a press takes its place there.
        cuts.taken.value = NONE;
    });
};
