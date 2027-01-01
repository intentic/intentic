// WHAT OF THE SCREEN IS STILL ON ITS WAY, for what holds the last one until then (../../motion/stage.ts, turn.ts): a region waiting for its
// answer (<Await>, which every route's view, hub section and extension's view is drawn by, and every read made in one joins),
// lazy code asked for by something on screen (../../lib/loadChunk.ts), and a screen that puts itself together over a few
// frames (../../composables/screenWait.ts). One already out before a press is nobody's to wait for after it.

/** What a turn can ask of a region while it is out. */
export interface Waiting {
    /** The box it is drawn in, where it has one: out of sight, nobody is held for it. */
    readonly at?: () => Element | null | undefined;
    /** Whether it is a page with nothing at all to show meanwhile, not so much as a placeholder. */
    readonly isEmpty?: () => boolean;
}

const out = new Map<object, Waiting>();
const listeners = new Set<() => void>();

/** Said by a region as it starts waiting and as it is answered, or taken away. */
export const regionWaits = (region: object, waiting: boolean, how: Waiting = {}): void => {
    if (waiting === out.has(region)) {
        return;
    }
    if (waiting) {
        out.set(region, how);
    } else {
        out.delete(region);
    }
    listeners.forEach((heard) => heard());
};

export const regionsOut = (): ReadonlySet<object> => new Set(out.keys());

// What nobody can see yet holds nobody: a region under the fold, or in a part of the page that is shut.
const isInSight = (at: Element | null | undefined): boolean => {
    if (at === null || at === undefined) {
        return true;
    }
    const { top, bottom, left, right, width } = at.getBoundingClientRect();
    return width > 0 && top < globalThis.innerHeight && bottom >= 0 && left < globalThis.innerWidth && right >= 0;
};

// One that says no box of its own may be anywhere, `view` too.
const outSince = (before: ReadonlySet<object>, view: Element | undefined): readonly Waiting[] =>
    [...out].flatMap(([region, how]) => {
        const at = before.has(region) ? undefined : how.at?.();
        return before.has(region) || !isInSight(at) || (view !== undefined && at instanceof Element && !view.contains(at)) ? [] : [how];
    });

/** Whether nothing in sight that began to wait since `before` was read is still out; nothing in `view`, where one is given. */
export const isAnsweredSince = (before: ReadonlySet<object>, view?: Element): boolean => outSince(before, view).length === 0;

/** Whether what is out is a page with nothing to show. */
export const isEmptySince = (before: ReadonlySet<object>, view?: Element): boolean =>
    outSince(before, view).some(({ isEmpty }) => isEmpty?.() === true);

/** Settles once `isAnsweredSince`, or after `ms`. */
export const answeredSince = (before: ReadonlySet<object>, ms: number, view?: Element): Promise<void> =>
    new Promise((resolve) => {
        if (isAnsweredSince(before, view)) {
            resolve();
            return;
        }
        const done = (): void => {
            clearTimeout(late);
            listeners.delete(heard);
            resolve();
        };
        const late = setTimeout(done, ms);
        // An answer draws regions of its own, which say so as they mount: asked again once they have.
        const heard = (): void => void queueMicrotask(() => isAnsweredSince(before, view) && listeners.has(heard) && done());
        listeners.add(heard);
    });
