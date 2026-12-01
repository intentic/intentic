// The live listening frame: each frame the watch sends replaces the last, a stream that ends is opened again after a
// pause, a daemon without the route is asked once, and a switch of sandbox forgets the last one's frame.
import type { AudioWatchFrame } from "@intentic/sandbox-contract/schemas/audio-sessions";
import { SandboxHttpError } from "../../../client/sandbox/sandboxHttpError";
import { createListeningStore, followListening, type ListeningSeams, retryDelay } from "./listeningWatch";

const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

const frame = (refs: readonly string[]): AudioWatchFrame => ({ sessions: [], live: refs.map((ref) => ({ ref, readers: 1 })) });

// One stream the test feeds: frames it pushes come out in order, and `end` closes it as a daemon going away would.
const channel = () => {
    const queue: (AudioWatchFrame | `end`)[] = [];
    let wake: (() => void) | undefined;
    const put = (item: AudioWatchFrame | `end`): void => {
        queue.push(item);
        wake?.();
        wake = undefined;
    };
    async function* frames(): AsyncGenerator<AudioWatchFrame> {
        for (;;) {
            const item = queue.shift();
            if (item === `end`) {
                return;
            }
            if (item === undefined) {
                await new Promise<void>((resolve) => {
                    wake = resolve;
                });
                continue;
            }
            yield item;
        }
    }
    return { put, frames };
};

// A watch the test feeds: each open hands out a stream the test pushes frames into and ends.
const fakeWatch = () => {
    const opened: { push: (next: AudioWatchFrame) => void; end: () => void; signal: AbortSignal }[] = [];
    const waits: number[] = [];
    let refuse: Error | undefined;
    let released = 0;
    const seams: ListeningSeams = {
        open: async (signal) => {
            if (refuse !== undefined) {
                throw refuse;
            }
            const stream = channel();
            signal.addEventListener(`abort`, () => stream.put(`end`));
            opened.push({ push: (next) => stream.put(next), end: () => stream.put(`end`), signal });
            return stream.frames();
        },
        permit: async () => () => {
            released += 1;
        },
        wait: async (ms) => {
            waits.push(ms);
        },
    };
    return {
        seams,
        opened,
        waits,
        released: () => released,
        refuse: (error: Error) => {
            refuse = error;
        },
    };
};

it("hands on each frame, and opens the stream again after a pause when it ends", async () => {
    const watch = fakeWatch();
    const store = createListeningStore(watch.seams);
    store.follow(`box-a`);
    await settle();
    watch.opened[0]?.push(frame([`rog:output`]));
    await settle();
    expect(store.frame.value).toEqual(frame([`rog:output`]));
    watch.opened[0]?.end();
    await settle();
    await settle();
    expect(watch.waits).toEqual([retryDelay(1)]);
    expect(watch.released()).toBe(1);
    expect(watch.opened).toHaveLength(2);
    watch.opened[1]?.push(frame([`rog:mic`]));
    await settle();
    expect(store.frame.value).toEqual(frame([`rog:mic`]));
    store.follow(`box-b`);
    expect(store.frame.value).toBeUndefined();
    expect(watch.opened[1]?.signal.aborted).toBe(true);
    store.follow(undefined);
});

it("asks a daemon without the route once, and leaves the frame empty", async () => {
    const watch = fakeWatch();
    watch.refuse(new SandboxHttpError(404, `Not found`));
    const frames: (AudioWatchFrame | undefined)[] = [];
    await followListening(watch.seams, new AbortController().signal, (next) => frames.push(next));
    expect(frames).toEqual([undefined]);
    expect(watch.waits).toEqual([]);
});

it("backs off while the stream keeps failing, up to its ceiling", () => {
    expect([1, 2, 3, 10].map(retryDelay)).toEqual([1_000, 2_000, 4_000, 30_000]);
});
