import { waitFor } from "@intentic/testing/bun";
import { opt } from "../opt.js";
import { readerItems, type StreamEndReason } from "./remote/sensor-stream.js";

// The seams of the listening and the watching sessions, faked once for both suites: the broker as readers the test feeds
// items into (what the real one hands a reader, already in wall time), and the clock. Not part of the build.

type EndItem = { readonly type: "end"; readonly reason: StreamEndReason; readonly message?: string };

// One reader the broker handed out: the test pushes items, and the session's close ends it as the real one does.
const fakeReader = <Item extends { readonly type: string }, Options>(ref: string, options: Options) => {
    const queue: (Item | EndItem)[] = [];
    let wake: (() => void) | undefined;
    let ended = false;
    let finished = false;
    let closed = false;
    const push = (...items: (Item | EndItem)[]): void => {
        if (!ended) {
            queue.push(...items);
            ended = items.some((item) => item.type === "end");
            wake?.();
        }
    };
    const next = async (): Promise<Item | EndItem | undefined> => {
        while (!finished) {
            const item = queue.shift();
            if (item !== undefined) {
                finished = item.type === "end";
                return item;
            }
            await new Promise<void>((resolve) => {
                wake = resolve;
            });
        }
        return undefined;
    };
    const close = (): void => {
        closed = true;
        push({ type: "end", reason: "closed" });
    };
    return {
        reader: { ref, next, close, [Symbol.asyncIterator]: () => readerItems(next, close) },
        fake: {
            options,
            push,
            end: (reason: StreamEndReason, message?: string) => push({ type: "end", reason, ...opt("message", message) }),
            closed: () => closed,
        },
    };
};

export const fakeBroker = <Item extends { readonly type: string }, Options>() => {
    const opened: ReturnType<typeof fakeReader<Item, Options>>["fake"][] = [];
    let refusal: Error | undefined;
    return {
        broker: {
            open: async (ref: string, options: Options) => {
                if (refusal !== undefined) {
                    throw refusal;
                }
                const { reader, fake } = fakeReader<Item, Options>(ref, options);
                opened.push(fake);
                return reader;
            },
            streams: () => [],
            subscribe: () => () => undefined,
        },
        opened,
        // Every open from here on is refused with this.
        refuse: (error: Error) => {
            refusal = error;
        },
    };
};

export const sessionClock = (startMs: number) => {
    let now = startMs;
    const timers = new Map<() => void, number>();
    return {
        now: () => now,
        timer: (ms: number, run: () => void) => {
            // Its own key, so two timers of one function are two.
            const due = (): void => run();
            timers.set(due, now + ms);
            return () => timers.delete(due);
        },
        // Moves the clock, running every timer that falls due.
        advance: (ms: number) => {
            now += ms;
            for (const [run, at] of timers) {
                if (at <= now) {
                    timers.delete(run);
                    run();
                }
            }
        },
    };
};

// Until the session's state is as wanted: its file and listing are written in the background of the reader's items.
export const settled = <Session>(sessions: { readonly get: (id: string) => Promise<Session | undefined> }, id: string, wanted: (session: Session) => boolean): Promise<Session> =>
    waitFor(
        async () => {
            const session = await sessions.get(id);
            if (session === undefined || !wanted(session)) {
                throw new Error(`session ${id} never settled: ${JSON.stringify(session)}`);
            }
            return session;
        },
        // A hang bound, far above the few file writes a change takes.
        { timeout: 10_000, interval: 5 },
    );
