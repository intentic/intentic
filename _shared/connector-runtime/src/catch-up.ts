// WHAT ARRIVED SINCE A WATCHER LAST LOOKED, TOLD ONCE EACH (2026-12-24). A mailbox's cursor covers a whole batch, so it
// may move only once every message in the batch was told; until then the ids already told are kept beside it. Gmail's
// watcher moved its cursor before fetching the batch, so one failed fetch lost all of it for good, and Outlook's told the
// first half of a batch again after a failure in the second.

// After a long pause only the newest this many are told; the rest stay readable through the connection's own command.
export const CATCH_UP_MAX = 50;

export interface CatchUp<T> {
    // What the cursor's batch holds, oldest first.
    readonly found: readonly T[];
    readonly idOf: (item: T) => string;
    // The ids of this batch already told, as last saved.
    readonly told: readonly string[];
    // Told, or gone since and so nothing to tell. A throw ends the pass: the rest is told on the next one.
    readonly tell: (item: T) => Promise<void>;
    readonly save: (told: readonly string[]) => Promise<void>;
    readonly onSkipped: (count: number) => void;
    // False once the watcher was stopped: the rest is left for the one that takes its place.
    readonly running: () => boolean;
}

/** Tells each new item once, saving after each. Answers whether the whole batch is done, so the cursor may move. */
export const catchUp = async <T>({ found, idOf, told, tell, save, onSkipped, running }: CatchUp<T>): Promise<boolean> => {
    const done = new Set(told);
    let pending = [...new Map(found.map((item) => [idOf(item), item])).entries()].filter(([id]) => !done.has(id));
    const over = pending.length - CATCH_UP_MAX;
    if (over > 0) {
        for (const [id] of pending.slice(0, over)) {
            done.add(id);
        }
        pending = pending.slice(over);
        onSkipped(over);
        await save([...done]);
    }
    for (const [id, item] of pending) {
        if (!running()) {
            return false;
        }
        await tell(item);
        done.add(id);
        await save([...done]);
    }
    return true;
};
