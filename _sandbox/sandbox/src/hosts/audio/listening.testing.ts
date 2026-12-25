import type { Listener, ListenerError, ListenerOptions, ListenedSegment } from "@intentic/speech/listen";

// The speech listener of the listening sessions, faked for their suite as one the test makes speak. Not part of the build.

// One listener a session made: what it was pushed, and the words the test has it say.
export interface FakeListener {
    readonly options: ListenerOptions;
    readonly pushed: { readonly samples: number; readonly wallMs: number; readonly peak: number }[];
    readonly ticks: number[];
    readonly say: (segment: Omit<ListenedSegment, "type">) => void;
    readonly fail: (error: ListenerError) => void;
    readonly closed: () => boolean;
    readonly flushes: () => number;
}

export interface FakeListeners {
    readonly make: (options: ListenerOptions) => Listener;
    readonly made: FakeListener[];
}

export const fakeListeners = (): FakeListeners => {
    const made: FakeListener[] = [];
    const make = (options: ListenerOptions): Listener => {
        let closed = false;
        let flushes = 0;
        const fake: FakeListener = {
            options,
            pushed: [],
            ticks: [],
            say: (segment) => {
                if (!closed) {
                    options.onSegment({ type: "segment", ...segment });
                }
            },
            fail: (error) => options.onError(error),
            closed: () => closed,
            flushes: () => flushes,
        };
        made.push(fake);
        return {
            push: (samples, wallMs) => fake.pushed.push({ samples: samples.length, wallMs, peak: Math.max(...samples.map(Math.abs)) }),
            tick: (wallMs) => fake.ticks.push(wallMs),
            flush: async () => {
                flushes += 1;
            },
            close: () => {
                closed = true;
            },
        };
    };
    return { make, made };
};
