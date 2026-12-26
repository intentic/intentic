import type { Directive } from "vue";
import { emptyImprint } from "./imprintModel.js";
import { readImprint, rendersNothing } from "./skeletonImprint.js";
import { holdsImprint, rememberImprint, skeletonScope } from "./skeletonStore.js";
import { readStyledAttributes } from "./styledAttributes.js";

// `v-skeleton-source="name"` on the element a loading placeholder stands in for: once that element has settled (no
// resize and no change inside it for a moment, then idle time), what it shows is taken as `name`'s imprint in the
// current scope, for the `<SkeletonSnapshot of="name">` drawn there next time. With `.empty`, on an element that is only
// ever drawn with its answer (<Await>'s), one that shows nothing at all (a section that turned out empty) is remembered
// as nothing, so its next wait does not promise what is no longer there. A later resize or change (rows arriving,
// an editor filling a pane of fixed size, a reply streaming in) takes it again once things are quiet. The name may
// carry a variant (`diff:${path}`); changing it re-arms the capture under the new one. With `.end`, an element that opens
// on its last screens (a transcript) is taken from there, and every other from its top, wherever it is scrolled to.
//
// A LOOK ALREADY HELD GIVES WAY ONLY TO A WHOLE ONE (2026-12-23). What is on screen is not always what the next visit
// opens on: part of it may still be a placeholder, or the reader may be typing into its filter, with eleven of its
// twelve rows gone. Each of those took the look's place, and the next wait drew it. A walk the clock cut short, on a
// busy page, is taken again with twice the time, and what it had is kept only until then.

// Long enough for a list to finish arriving and its reveal to play; short enough that a quick visit still counts.
const SETTLE_MS = 500;
const IDLE_TIMEOUT_MS = 2_000;
// The time each walk of one settled page may take: the second only when the first ran out.
const WALK_BUDGETS_MS = [24, 48] as const;
// The most one idle moment gives the page's stylesheets, which the first walk of all reads (styledAttributes.ts).
const SHEETS_BUDGET_MS = 8;

interface Source {
    name: string | undefined;
    /** Showing nothing is an answer worth remembering (`.empty`). */
    readonly empty: boolean;
    /** It opens on its end (`.end`). */
    readonly end: boolean;
    timer: ReturnType<typeof setTimeout> | undefined;
    idle: number | undefined;
    /** What the observer watches: the element, or its parent when the element is `display: contents` and has no box. */
    watched: Element;
    /** Changes inside the element that leave its size alone: a pane of fixed size whose content arrives late. */
    readonly changes: MutationObserver | undefined;
}

const sources = new WeakMap<Element, Source>();
// The sources each watched element stands for: usually itself, or the boxless sources inside it.
const watchers = new WeakMap<Element, Set<Element>>();

const cancel = (source: Source): void => {
    clearTimeout(source.timer);
    source.timer = undefined;
    if (source.idle !== undefined && `cancelIdleCallback` in globalThis) {
        cancelIdleCallback(source.idle);
    }
    source.idle = undefined;
};

const TYPED_INTO = `input:not([type="checkbox"], [type="radio"], [type="range"]), textarea`;
const filtering = (element: Element): boolean => {
    const focused = element.ownerDocument.activeElement;
    if (!(focused instanceof HTMLInputElement || focused instanceof HTMLTextAreaElement)) {
        return false;
    }
    return focused.value !== `` && focused.matches(TYPED_INTO) && element.contains(focused);
};
// Any bar standing in it: a region inside that still waits, whether it draws a fallback or its own remembered look.
const waitingInside = (element: Element): boolean => element.querySelector(`.skeleton`) !== null;

const whenIdle = (source: Source, task: () => void): void => {
    if (`requestIdleCallback` in globalThis) {
        source.idle = requestIdleCallback(task, { timeout: IDLE_TIMEOUT_MS });
        return;
    }
    task();
};

const capture = (element: Element, source: Source, scope: string, walk = 0): void => {
    source.idle = undefined;
    const name = source.name;
    // A scope that changed while this waited has already redrawn the element for another sandbox, or is about to.
    if (name === undefined || name === `` || scope !== skeletonScope()) {
        return;
    }
    const held = holdsImprint(scope, name);
    if (held && (waitingInside(element) || filtering(element))) {
        return;
    }
    if (!readStyledAttributes(SHEETS_BUDGET_MS)) {
        whenIdle(source, () => capture(element, source, scope, walk));
        return;
    }
    const taken = readImprint(element, { from: source.end ? `end` : `top`, budgetMs: WALK_BUDGETS_MS[walk] });
    const again = taken?.cut === true && walk + 1 < WALK_BUDGETS_MS.length;
    const imprint = taken?.imprint ?? (source.empty && rendersNothing(element) ? emptyImprint() : undefined);
    if (imprint !== undefined && !(again && held)) {
        rememberImprint(scope, name, imprint);
    }
    if (again) {
        whenIdle(source, () => capture(element, source, scope, walk + 1));
    }
};

const schedule = (element: Element): void => {
    const source = sources.get(element);
    if (source === undefined) {
        return;
    }
    cancel(source);
    // A source with no name records nothing (most <Await> answers): arming a wait for it only wakes the page, as each
    // change inside it (a board header's clock turning) would.
    if (source.name === undefined || source.name === ``) {
        return;
    }
    const scope = skeletonScope();
    source.timer = setTimeout(() => {
        source.timer = undefined;
        whenIdle(source, () => capture(element, source, scope));
    }, SETTLE_MS);
};

// One observer for every source on the page. Its first report for an element is that element's size on observe, so
// a view that never resizes is still captured once.
let observer: ResizeObserver | undefined;
const observing = (): ResizeObserver | undefined => {
    if (observer === undefined && `ResizeObserver` in globalThis) {
        observer = new ResizeObserver((entries) => {
            for (const entry of entries) {
                for (const element of watchers.get(entry.target) ?? []) {
                    schedule(element);
                }
            }
        });
    }
    return observer;
};

// Starts watching a mounted source: its own box, or its parent's when it has none.
const watch = (element: HTMLElement, watcher: ResizeObserver): void => {
    const source = sources.get(element);
    if (source === undefined) {
        return;
    }
    const watched = getComputedStyle(element).display === `contents` ? (element.parentElement ?? element) : element;
    source.watched = watched;
    const standing = watchers.get(watched) ?? new Set();
    standing.add(element);
    watchers.set(watched, standing);
    watcher.observe(watched);
};

// WHICH BOX TO WATCH IS LOOKED UP ONCE A FRAME, NOT AS EACH SOURCE MOUNTS. Reading a computed style in `mounted` made the
// browser recompute the styles of everything just inserted, there and then, in the middle of drawing the rest: every
// <Await> answer is a source (and `display: contents`), and on a returning start those reads came to ~22 ms of the
// main thread between the sandbox list and the first view (CPU profiles, 2026-11-18). Read in an animation frame, the
// styles are the ones that frame computes anyway, once for every source mounted since the last. Nothing is taken
// before an element has been quiet for SETTLE_MS, so starting to watch a frame later changes no capture.
const unwatched = new Set<HTMLElement>();
let watching: number | undefined;
const watchUnwatched = (watcher: ResizeObserver): void => {
    watching = undefined;
    for (const element of unwatched) {
        watch(element, watcher);
    }
    unwatched.clear();
};

export const vSkeletonSource: Directive<HTMLElement, string | undefined> = {
    mounted(element, { value, modifiers }) {
        const changes = `MutationObserver` in globalThis ? new MutationObserver(() => schedule(element)) : undefined;
        changes?.observe(element, { childList: true, subtree: true, characterData: true });
        sources.set(element, {
            name: value,
            empty: modifiers[`empty`] === true,
            end: modifiers[`end`] === true,
            timer: undefined,
            idle: undefined,
            watched: element,
            changes,
        });
        const watcher = observing();
        if (watcher === undefined) {
            schedule(element);
            return;
        }
        if (!(`requestAnimationFrame` in globalThis)) {
            watch(element, watcher);
            return;
        }
        unwatched.add(element);
        watching ??= requestAnimationFrame(() => watchUnwatched(watcher));
    },
    updated(element, { value, oldValue }) {
        const source = sources.get(element);
        if (source === undefined || value === oldValue) {
            return;
        }
        source.name = value;
        schedule(element);
    },
    beforeUnmount(element) {
        unwatched.delete(element);
        const source = sources.get(element);
        if (source === undefined) {
            return;
        }
        cancel(source);
        source.changes?.disconnect();
        sources.delete(element);
        const standing = watchers.get(source.watched);
        standing?.delete(element);
        if (standing?.size === 0) {
            watchers.delete(source.watched);
            observer?.unobserve(source.watched);
        }
    },
};
