// When the resident tree is listed again from scratch, to heal what the watcher did not say: an event it dropped under
// load (it reports an error), or what a link's target did (no event at all reaches it). The first heals at once; the
// second runs once a while after the tree was last active, since a target moves when work does. A tree nobody touches
// is never walked again (2026-12-07: was every ten minutes whatever happened).

// Errors come in bursts (one per dropped batch): those within this window share one re-listing.
const DROPPED_MS = 1_000;

export interface TreeHeal {
    // Something moved in the tree (a watcher batch, the daemon's own write): re-list once `afterMs` from the first such.
    readonly active: () => void;
    // The watcher reported a failure, so it may have dropped events: re-list now.
    readonly dropped: () => void;
    readonly stop: () => void;
}

export const createTreeHeal = (rebuild: () => void, afterMs: number): TreeHeal => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let dueAt = Number.POSITIVE_INFINITY;
    const arm = (ms: number): void => {
        // One timer, pulled earlier for a sooner heal, never pushed later by more activity.
        if (timer !== undefined && dueAt <= Date.now() + ms) {
            return;
        }
        clearTimeout(timer);
        dueAt = Date.now() + ms;
        timer = setTimeout(() => {
            timer = undefined;
            dueAt = Number.POSITIVE_INFINITY;
            rebuild();
        }, ms);
        timer.unref();
    };
    return {
        active: () => arm(afterMs),
        dropped: () => arm(DROPPED_MS),
        stop: () => {
            clearTimeout(timer);
            timer = undefined;
            dueAt = Number.POSITIVE_INFINITY;
        },
    };
};
