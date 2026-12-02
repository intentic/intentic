import { opt } from "../../opt.js";
import type { CameraBroker, CameraChange, CameraOpenOptions, CameraReader, CameraRefused, CameraStreamStatus } from "./camera-broker.js";
import type { CameraEndReason, CameraItem } from "./camera-reader.js";

// The watching sessions' broker, faked for their suite: readers the test feeds items into (what the real one hands a
// reader, already in wall time), every one read in order so a test knows which frames a session saw. Not part of the
// build.

// One reader the broker handed out: the test pushes items, and the session's close ends it as the real one does.
export interface FakeReader {
    readonly ref: string;
    readonly options: CameraOpenOptions;
    readonly push: (...items: CameraItem[]) => void;
    readonly end: (reason: CameraEndReason, message?: string) => void;
    readonly closed: () => boolean;
}

interface ReaderPair {
    readonly reader: CameraReader;
    readonly fake: FakeReader;
}

const fakeReader = (ref: string, options: CameraOpenOptions, closing: () => void): ReaderPair => {
    const queue: CameraItem[] = [];
    let wake: (() => void) | undefined;
    let ended = false;
    let finished = false;
    let closed = false;
    const push = (...items: CameraItem[]): void => {
        if (ended) {
            return;
        }
        queue.push(...items);
        ended = items.some((item) => item.type === "end");
        const waiting = wake;
        wake = undefined;
        waiting?.();
    };
    const next = async (): Promise<CameraItem | undefined> => {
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
    const reader: CameraReader = {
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
    readonly broker: Pick<CameraBroker, "open" | "streams" | "subscribe">;
    readonly opened: FakeReader[];
    // The next open of a ref is refused with this.
    readonly refuse: (ref: string, refusal: CameraRefused) => void;
}

export const fakeBroker = (): FakeBroker => {
    const opened: FakeReader[] = [];
    const refusals = new Map<string, CameraRefused>();
    const listeners = new Set<(change: CameraChange) => void>();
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
        streams: (): CameraStreamStatus[] => {
            const refs = [...new Set(opened.filter((reader) => !reader.closed()).map((reader) => reader.ref))];
            return refs.map((ref) => ({ ref, key: ref, live: true, readers: opened.filter((reader) => reader.ref === ref && !reader.closed()).length, since: 1_000, conversations: [] }));
        },
        subscribe: (listener) => {
            listeners.add(listener);
            return () => listeners.delete(listener);
        },
    };
    return { broker, opened, refuse: (ref, refusal) => refusals.set(ref, refusal) };
};
