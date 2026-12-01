import type { Listener, ListenerError, ListenerOptions, ListenedSegment } from "@intentic/speech/listen";
import type { AudioBroker, AudioChange, AudioOpenOptions, AudioReader, AudioRefused, AudioStreamStatus } from "./audio-broker.js";
import { opt } from "../../opt.js";
import type { AudioEndReason, AudioItem } from "./audio-reader.js";

// The listening sessions' two seams, faked once for their suites: the broker as readers the test feeds items into (what
// the real one hands a reader, already in wall time), and the speech listener as one the test makes speak. Not part of
// the build.

// One reader the broker handed out: the test pushes items, and the session's close ends it as the real one does.
export interface FakeReader {
    readonly ref: string;
    readonly options: AudioOpenOptions;
    readonly push: (...items: AudioItem[]) => void;
    readonly end: (reason: AudioEndReason, message?: string) => void;
    readonly closed: () => boolean;
}

interface ReaderPair {
    readonly reader: AudioReader;
    readonly fake: FakeReader;
}

const fakeReader = (ref: string, options: AudioOpenOptions, closing: () => void): ReaderPair => {
    const queue: AudioItem[] = [];
    let wake: (() => void) | undefined;
    let ended = false;
    let finished = false;
    let closed = false;
    const push = (...items: AudioItem[]): void => {
        if (ended) {
            return;
        }
        queue.push(...items);
        ended = items.some((item) => item.type === "end");
        const waiting = wake;
        wake = undefined;
        waiting?.();
    };
    const next = async (): Promise<AudioItem | undefined> => {
        for (;;) {
            const item = queue.shift();
            if (item !== undefined) {
                finished ||= item.type === "end";
                return item;
            }
            if (finished) {
                return undefined;
            }
            await new Promise<void>((resolve) => {
                wake = resolve;
            });
        }
    };
    const close = (): void => {
        if (!closed) {
            closed = true;
            push({ type: "end", reason: "closed" });
            closing();
        }
    };
    const reader: AudioReader = {
        ref,
        next,
        close,
        [Symbol.asyncIterator]: () => ({
            next: async () => {
                const item = await next();
                return item === undefined ? { done: true, value: undefined } : { done: false, value: item };
            },
        }),
    };
    return { reader, fake: { ref, options, push, end: (reason, message) => push({ type: "end", reason, ...opt("message", message) }), closed: () => closed } };
};

export interface FakeBroker {
    readonly broker: Pick<AudioBroker, "open" | "streams" | "subscribe">;
    readonly opened: FakeReader[];
    // The next open of a ref is refused with this.
    readonly refuse: (ref: string, refusal: AudioRefused) => void;
}

export const fakeBroker = (): FakeBroker => {
    const opened: FakeReader[] = [];
    const refusals = new Map<string, AudioRefused>();
    const listeners = new Set<(change: AudioChange) => void>();
    const tell = (ref: string): void => {
        for (const listener of listeners) {
            listener({ ref, live: true, readers: opened.filter((reader) => reader.ref === ref && !reader.closed()).length });
        }
    };
    const broker: FakeBroker["broker"] = {
        open: async (ref, options = {}) => {
            const refused = refusals.get(ref);
            if (refused !== undefined) {
                refusals.delete(ref);
                throw refused;
            }
            const { reader, fake } = fakeReader(ref, options, () => tell(ref));
            opened.push(fake);
            tell(ref);
            return reader;
        },
        streams: (): AudioStreamStatus[] => {
            const refs = [...new Set(opened.filter((reader) => !reader.closed()).map((reader) => reader.ref))];
            return refs.map((ref) => ({ ref, live: true, readers: opened.filter((reader) => reader.ref === ref && !reader.closed()).length, since: 1_000, conversations: [] }));
        },
        subscribe: (listener) => {
            listeners.add(listener);
            return () => listeners.delete(listener);
        },
    };
    return { broker, opened, refuse: (ref, refusal) => refusals.set(ref, refusal) };
};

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
