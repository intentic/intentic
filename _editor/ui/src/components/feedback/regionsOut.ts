// WHICH REGIONS ON SCREEN ARE STILL WAITING FOR AN ANSWER (<Await>), for a turn between two screens (../../motion/turn.ts): what a
// press opened is worth holding the old screen for a moment, where its answer is that near. A region already out before the
// press is nobody's to wait for here.

const out = new Set<object>();
const listeners = new Set<() => void>();

/** Said by a region as it starts waiting and as it is answered, or taken away. */
export const regionWaits = (region: object, waiting: boolean): void => {
    if (waiting === out.has(region)) {
        return;
    }
    if (waiting) {
        out.add(region);
    } else {
        out.delete(region);
    }
    listeners.forEach((heard) => heard());
};

export const regionsOut = (): ReadonlySet<object> => new Set(out);

/** Settles once every region that began to wait since `before` was read is answered, or after `ms`. */
export const answeredSince = (before: ReadonlySet<object>, ms: number): Promise<void> =>
    new Promise((resolve) => {
        const answered = (): boolean => [...out].every((region) => before.has(region));
        if (answered()) {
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
        const heard = (): void => void queueMicrotask(() => answered() && listeners.has(heard) && done());
        listeners.add(heard);
    });
