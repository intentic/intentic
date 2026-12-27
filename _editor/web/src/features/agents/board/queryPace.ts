import { nextTick, onScopeDispose, readonly, type Ref, ref, watch } from "vue";

// THE FIELD NEVER WAITS FOR THE BOARD. A letter used to be matched against every conversation and drawn on every card in the
// task that typed it, so on the owner's board (135 cards, 7,800 filed) the second letter of a word held the page for a
// quarter of a second and the next three appeared together after it (2026-12-27). Now the field takes the letter and paints
// it, and the board reads the words in a task of its own afterwards: at once where the last reading was cheap, else once the
// typing has paused for about as long as a reading takes, so one that would hold up the next letter is not begun. A fast
// machine follows every letter; a slow one answers the word.

// What the first reading is taken to cost (ms), before any has been timed: the broadest there is, and with nothing drawn yet.
const FIRST_MS = 45;
// A reading this short is over before the next frame is due.
const CHEAP_MS = 14;
// The longest pause waited for: longer reads as a board that has not noticed.
const LONGEST_PAUSE_MS = 220;

/** How long typing has to have paused before a board whose last reading cost this much reads the words. */
export const pauseFor = (costMs: number): number => (costMs <= CHEAP_MS ? 0 : Math.min(LONGEST_PAUSE_MS, costMs));

// After the frame that is on its way has been painted.
const afterPaint = (run: () => void): (() => void) => {
    let task: ReturnType<typeof setTimeout> | undefined;
    const frame = requestAnimationFrame(() => {
        task = setTimeout(run);
    });
    return () => {
        cancelAnimationFrame(frame);
        clearTimeout(task);
    };
};

export interface QueryPace {
    /** The words the board reads. */
    readonly asked: Readonly<Ref<string>>;
    /** Has the board read the words as they stand now, for a key that acts on its answer. */
    readonly catchUp: () => void;
}

export const useQueryPace = (typed: Readonly<Ref<string>>): QueryPace => {
    const asked = ref(typed.value);
    let cost = FIRST_MS;
    let typedAt = 0;
    let waiting = (): void => {};
    let reading = 0;

    // What a reading holds the page for: its render, and the frame that draws it.
    const time = (started: number): void => {
        reading += 1;
        const mine = reading;
        void nextTick(() => {
            const rendered = performance.now() - started;
            requestAnimationFrame((frame) =>
                setTimeout(() => {
                    if (mine === reading) {
                        cost = rendered + performance.now() - Math.max(frame, started);
                    }
                }),
            );
        });
    };
    const catchUp = (): void => {
        waiting();
        if (asked.value !== typed.value) {
            const started = performance.now();
            asked.value = typed.value;
            time(started);
        }
    };
    const hand = (): void => {
        const left = typedAt + pauseFor(cost) - performance.now();
        if (left <= 1) {
            catchUp();
            return;
        }
        const pause = setTimeout(catchUp, left);
        waiting = () => clearTimeout(pause);
    };
    // Sync, so the pause is counted from the key itself and not from the end of a render it waited behind.
    watch(
        typed,
        (words) => {
            waiting();
            // Emptied, there is no next letter to stay out of the way of; and a page nobody sees paints no frame to wait for.
            typedAt = words === `` ? 0 : performance.now();
            if (document.hidden) {
                catchUp();
                return;
            }
            waiting = afterPaint(hand);
        },
        { flush: `sync` },
    );
    onScopeDispose(() => waiting(), true);
    return { asked: readonly(asked), catchUp };
};
