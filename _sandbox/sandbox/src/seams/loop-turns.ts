import { setImmediate as nextTurn } from "node:timers/promises";

// LONG WORK IN SHORT SLICES. A pass over thousands of cards on the daemon's one thread is cut where its slice of time
// runs out rather than every so many cards, so it holds the loop no longer on a busy machine than on a quiet one. All such
// work shares one line, a slice to each turn of the loop: several readers at once take longer together, and never add
// their slices up in front of everything else the loop has to run.

const SLICE_MS = 4;

let line: Promise<unknown> = Promise.resolve();

/** Called between two steps of the work: a promise to await where the slice is over, before the first step too. */
export const loopTurns = (): (() => Promise<void> | undefined) => {
    let until = 0;
    return () => {
        if (performance.now() < until) {
            return undefined;
        }
        const turn = line.then(() => nextTurn());
        line = turn;
        return turn.then(() => {
            until = performance.now() + SLICE_MS;
        });
    };
};
