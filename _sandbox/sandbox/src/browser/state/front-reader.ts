// Which tab a browser window has in front, asked of Chromium itself rather than guessed from which page last moved.
// One reader per window, whoever watches it: before this, every viewer of a window polled Chromium on its own once a
// second, and the browsers list kept a guess of its own (the page that last navigated), so a tab loading in the
// background could take the strip while the picture stayed put.
//
// Chromium says which tab is in front only when asked (front-tab.ts): no DevTools event fires on a tab switch, and a
// page cannot tell, since Playwright's focus emulation keeps every tab "visible". So the reader asks when something
// could have moved it: a tab opening or closing, a person picking one, an agent's browser call returning, the person's
// own window's tab helper hearing a tab activated (tab-helper.ts), someone starting to watch. A slow backstop asks too
// while someone is watching, for what none of those cover (a page focusing another window itself): armed only while
// the window is watched, and backing off while its answers stay the same, back to its floor at any event or change.

// The backstop's first wait while someone watches the window, and its longest once the answers have stayed the same.
const FRONT_BACKSTOP_MS = 2_000;
const FRONT_BACKSTOP_MAX_MS = 16_000;

export interface FrontReader {
    // Ask again, now or after `delayMs` (a tab just opened is listed by Chromium a moment after it exists).
    readonly schedule: (delayMs?: number) => void;
    readonly stop: () => void;
}

export interface FrontReaderDeps {
    // The tab in front, by its page id; undefined when Chromium did not answer, which leaves the last answer standing.
    readonly read: () => Promise<string | undefined>;
    // Each answer, the same as the last one or not: the window knows what it had.
    readonly apply: (pageId: string) => void;
    // Whether anyone is watching the window now, which is when the backstop asks.
    readonly watched: () => boolean;
    // Hears each time someone starts or stops watching the window; answers how to stop hearing.
    readonly onWatchers?: ((changed: () => void) => () => void) | undefined;
    readonly backstopMs?: number;
    readonly backstopMaxMs?: number;
}

// A read that threw is one Chromium did not answer: the last answer stands, and the next ask tries again. The reader
// runs unawaited from timers and events, where a rejection would have nobody to land on.
const noAnswer = (): undefined => undefined;

// The slow ask while someone watches: one timer at a time, armed only while the window is watched, its wait doubling
// each time it heard the same answer again, back to its floor at any event or new answer.
interface Backstop {
    readonly arm: () => void;
    // Something that could have moved the tab: the wait starts again from the floor, and a timer waiting is dropped.
    readonly reset: () => void;
    // What its own read heard: the same answer again makes it wait longer next time.
    readonly heard: (same: boolean) => void;
    readonly clear: () => void;
}

const slowBackstop = (floor: number, ceiling: number, watched: () => boolean, ask: () => void): Backstop => {
    let timer: NodeJS.Timeout | undefined;
    let wait = floor;
    const clear = (): void => {
        clearTimeout(timer);
        timer = undefined;
    };
    return {
        arm: () => {
            if (timer !== undefined || !watched()) {
                return;
            }
            // allow(product-polling): Chromium fires no event when a page brings another tab in front itself (front-tab.ts); armed only while someone watches the window, backing off while the answer stays the same, back to the floor on any event.
            timer = setTimeout(() => {
                timer = undefined;
                if (watched()) {
                    ask();
                }
            }, wait);
            timer.unref();
        },
        reset: () => {
            wait = floor;
            clear();
        },
        heard: (same) => {
            wait = same ? Math.min(wait * 2, ceiling) : floor;
        },
        clear,
    };
};

export const frontReader = (deps: FrontReaderDeps): FrontReader => {
    let stopped = false;
    let running = false;
    // An ask that came while one was running: its answer may predate what moved the tab, so it is asked once more.
    let again = false;
    const timers = new Set<NodeJS.Timeout>();
    let last: string | undefined;

    const answered = (front: string | undefined, fromBackstop: boolean): void => {
        if (front === undefined) {
            return;
        }
        if (front !== last) {
            backstop.heard(false);
        } else if (fromBackstop) {
            backstop.heard(true);
        }
        last = front;
        deps.apply(front);
    };

    const run = async (fromBackstop: boolean): Promise<void> => {
        if (running) {
            again = true;
            return;
        }
        running = true;
        let backstopRead = fromBackstop;
        try {
            for (;;) {
                again = false;
                const front = await deps.read().catch(noAnswer);
                if (stopped) {
                    return;
                }
                answered(front, backstopRead);
                if (!again) {
                    return;
                }
                backstopRead = false;
            }
        } finally {
            running = false;
            if (!stopped) {
                backstop.arm();
            }
        }
    };

    const backstop = slowBackstop(deps.backstopMs ?? FRONT_BACKSTOP_MS, deps.backstopMaxMs ?? FRONT_BACKSTOP_MAX_MS, deps.watched, () => void run(true));

    const schedule = (delayMs = 0): void => {
        if (stopped) {
            return;
        }
        backstop.reset();
        if (delayMs <= 0) {
            void run(false);
            return;
        }
        const timer = setTimeout(() => {
            timers.delete(timer);
            void run(false);
        }, delayMs);
        timer.unref();
        timers.add(timer);
    };

    // A first watcher is asked for at once (and the backstop armed after it); the last one leaving ends the backstop.
    const unhook = deps.onWatchers?.(() => (deps.watched() ? schedule() : backstop.clear()));

    return {
        schedule,
        stop: () => {
            stopped = true;
            unhook?.();
            backstop.clear();
            for (const timer of timers) {
                clearTimeout(timer);
            }
            timers.clear();
        },
    };
};
