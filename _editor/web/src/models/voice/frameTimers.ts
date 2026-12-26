// Timers for a page nobody may be looking at. A browser holds back the timers of a tab in the background, to one a minute
// after a few minutes there, and that is where a person calls the agent from across the room: a request due to go in two
// seconds went a minute later. The microphone's frames are never held back, so while one is open they carry the clock
// (`tick`); each timer fires at whichever comes first.

export interface FrameTimers {
    /** Calls `run` once `ms` have passed; returns the way to call it off. */
    readonly after: (ms: number, run: () => void) => () => void;
    /** A frame arrived: whatever is due runs now. */
    readonly tick: () => void;
}

export const createFrameTimers = (now: () => number): FrameTimers => {
    const waiting = new Set<{ readonly due: number; readonly fire: () => void }>();
    return {
        after: (ms, run) => {
            const entry = {
                due: now() + ms,
                fire: () => {
                    if (waiting.delete(entry)) {
                        clearTimeout(timer);
                        run();
                    }
                },
            };
            const timer = setTimeout(entry.fire, ms);
            waiting.add(entry);
            return () => {
                waiting.delete(entry);
                clearTimeout(timer);
            };
        },
        tick: () => {
            if (waiting.size === 0) {
                return;
            }
            const at = now();
            for (const entry of [...waiting].filter(({ due }) => due <= at).toSorted((a, b) => a.due - b.due)) {
                entry.fire();
            }
        },
    };
};
