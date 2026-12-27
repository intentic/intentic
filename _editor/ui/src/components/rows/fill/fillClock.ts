import { type ComponentPublicInstance, onBeforeUnmount } from "vue";

// WHEN THE NEXT ROWS OF A LONG LIST ARE DRAWN, for the two that draw a long list a step at a time: <ListFill> and the
// agents board's Finished lane. Never in the press's own task: once the page's motion is done and it is idle, or on the
// next frame wherever the part not drawn yet is in sight.

// What one step may cost the main thread (ms): each is a pass of layout and paint over the page besides, so many small
// ones cost the page more than the list in one go would have.
const STEP_BUDGET_MS = 16;
// The least a step draws while the spacer is in sight (the reader threw the scrollbar to the end): blank list costs more
// than a long frame.
const SIGHT_STEP = 4;
// How long the rest waits for the motion that came with it (a tab's rule sliding, a lane folding: 220-240ms).
const SETTLE_MS = 260;
// The longest a busy page may hold a step back.
const IDLE_WAIT_MS = 100;

/** The next step's size, off what the last one cost: as many as the budget would have held, twice as many at the most. */
export const nextStep = (size: number, tookMs: number, most: number): number =>
    Math.min(most, Math.max(1, Math.floor(size * Math.min(2, STEP_BUDGET_MS / Math.max(tookMs, 0.1)))));

export interface FillClock {
    /** The spacer standing for what is not drawn yet, as a function ref; called on every render with the same element. */
    readonly attach: (el: Element | ComponentPublicInstance | null) => void;
    /** How many rows a step of this size draws now: more once the spacer is in sight. */
    readonly stepOf: (size: number) => number;
    /** Whether the part not drawn yet is in sight. */
    readonly inSight: () => boolean;
    readonly next: () => void;
    readonly cancel: () => void;
    /** What the rows came with starts moving now, and what is out of sight waits until it is done. */
    readonly moving: () => void;
}

/** Runs `step` when the next rows should be drawn, each time `next` asks. Called in a component's setup. */
export const fillClock = (step: () => void): FillClock => {
    let spacer: HTMLElement | undefined;
    let sight: IntersectionObserver | undefined;
    // What the observer last said of the spacer, so no step has to ask the page where it stands (a layout forced on
    // every one of them); undefined until it has said anything.
    let seen: boolean | undefined;
    let settled = 0;
    let pending: (() => void) | undefined;

    const cancel = (): void => {
        pending?.();
        pending = undefined;
    };
    const run = (): void => {
        pending = undefined;
        step();
    };
    // Asked in the press itself, before the frame that lays the new rows out, a position would have the browser lay the page
    // out there and then (46ms of an extensions tab's 150). The observer's first word comes with that frame, and calls the
    // step forward if the spacer is in sight.
    const inSight = (): boolean =>
        seen ?? (sight === undefined && spacer !== undefined && spacer.getBoundingClientRect().top < globalThis.innerHeight);
    const onIdle = (): void => {
        // Safari has none; a short timeout still lets a frame through between two steps.
        if (`requestIdleCallback` in globalThis) {
            const id = requestIdleCallback(run, { timeout: IDLE_WAIT_MS });
            pending = () => cancelIdleCallback(id);
        } else {
            const id = setTimeout(run, 16);
            pending = () => clearTimeout(id);
        }
    };
    const next = (): void => {
        cancel();
        const wait = settled - performance.now();
        if (inSight()) {
            const id = requestAnimationFrame(run);
            pending = () => cancelAnimationFrame(id);
        } else if (wait > 0) {
            const id = setTimeout(onIdle, wait);
            pending = () => clearTimeout(id);
        } else {
            onIdle();
        }
    };
    const attach = (el: Element | ComponentPublicInstance | null): void => {
        const now = el instanceof HTMLElement ? el : undefined;
        if (now === spacer) {
            return;
        }
        spacer = now;
        seen = undefined;
        sight?.disconnect();
        if (now === undefined || typeof IntersectionObserver === `undefined`) {
            return;
        }
        // The reader scrolled into the part not drawn yet: the step waiting its turn runs on the next frame instead.
        sight ??= new IntersectionObserver((entries) => {
            seen = entries.at(-1)?.isIntersecting === true;
            if (seen && pending !== undefined) {
                next();
            }
        });
        sight.observe(now);
    };
    onBeforeUnmount(() => {
        cancel();
        sight?.disconnect();
    });
    return {
        attach,
        inSight,
        stepOf: (size) => (inSight() ? Math.max(size, SIGHT_STEP) : size),
        next,
        cancel,
        moving: () => {
            settled = performance.now() + SETTLE_MS;
        },
    };
};
