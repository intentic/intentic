// Collapses a burst of calls into at most one run per window, with a guaranteed trailing run: bounds staleness rather
// than call count. A debounce is wrong here, continuous calls would keep resetting its timer and it would never fire.
// The first call runs immediately; anything else in the window collapses into one run when it closes.
//
// A WINDOW WITH NOTHING IN IT ARMS NOTHING (2026-12-07). The window is remembered as when the last run was, and a timer
// is armed only for a call that lands inside it. It used to be held open by a timer after every run, which then fired
// with nothing to do: every persisted snapshot of the cache woke the page again fifteen seconds later, hidden or not.
export const throttleTrailing = (fn: () => void, windowMs: number): (() => void) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let lastRun = Number.NEGATIVE_INFINITY;
    const run = (): void => {
        timer = undefined;
        lastRun = performance.now();
        fn();
    };
    return () => {
        if (timer !== undefined) {
            return;
        }
        // Monotonic, so a wall clock set back cannot stretch the wait past one window.
        const wait = lastRun + windowMs - performance.now();
        if (wait <= 0) {
            run();
            return;
        }
        timer = setTimeout(run, wait);
    };
};
