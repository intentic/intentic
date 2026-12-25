import type { AuditEvent } from "@intentic/sandbox-contract/schemas/audit";
import { CUT } from "./device-frames.js";
import type { SensorDeps } from "./sensor-stream.js";

// A sensor stream's seams, faked once for the audio and the camera broker's suites: the streams remoted opens as a script,
// the holds remote access hands out, the clock and the backoff waits. Not part of the build.

// One device stream remoted opened: frames pushed in as the test says, ended by `cut`, an `end`, or the reader's abort.
export interface ScriptedStream<Ask, Frame> {
    readonly ask: Ask;
    readonly push: (...frames: Frame[]) => void;
    readonly cut: () => void;
    readonly aborted: () => boolean;
}

export const scriptedStreams = <Ask extends { readonly signal: AbortSignal }, Frame extends { readonly type: string }, Refused>() => {
    const opened: ScriptedStream<Ask, Frame>[] = [];
    const refusals: Refused[] = [];
    const arrivals = new Set<() => void>();
    const stream = async (ask: Ask): Promise<{ readonly ok: true; readonly frames: AsyncGenerator<Frame | typeof CUT, void, undefined> } | Refused> => {
        const refused = refusals.shift();
        if (refused !== undefined) {
            return refused;
        }
        const queue: Frame[] = [];
        let wake: (() => void) | undefined;
        let done = false;
        const cut = (): void => {
            done = true;
            wake?.();
        };
        ask.signal.addEventListener("abort", cut);
        async function* frames(): AsyncGenerator<Frame | typeof CUT, void, undefined> {
            for (;;) {
                const frame = queue.shift();
                if (frame !== undefined) {
                    yield frame;
                    if (frame.type === "end") {
                        return;
                    }
                } else if (done) {
                    yield CUT;
                    return;
                } else {
                    await new Promise<void>((resolve) => {
                        wake = resolve;
                    });
                }
            }
        }
        opened.push({
            ask,
            push: (...more) => {
                queue.push(...more);
                wake?.();
            },
            cut,
            aborted: () => ask.signal.aborted,
        });
        for (const arrived of arrivals) {
            arrived();
        }
        return { ok: true, frames: frames() };
    };
    return {
        stream,
        opened,
        refuseNext: (refusal: Refused) => refusals.push(refusal),
        // Resolves once `count` streams have been opened in all.
        openedCount: (count: number) =>
            new Promise<ScriptedStream<Ask, Frame>>((resolve) => {
                const check = (): void => {
                    const wanted = opened[count - 1];
                    if (wanted !== undefined) {
                        arrivals.delete(check);
                        resolve(wanted);
                    }
                };
                arrivals.add(check);
                check();
            }),
    };
};

export const sensorSeams = (upFails: () => string | undefined = () => undefined) => {
    const audit: AuditEvent[] = [];
    const holds: { readonly device: string; ups: number; released: boolean }[] = [];
    const waits: number[] = [];
    const waiting: (() => void)[] = [];
    let now = 1_000_000;
    return {
        audit,
        holds,
        waits,
        // Lets the next backoff wait return.
        releaseWait: () => waiting.shift()?.(),
        setNow: (ms: number) => {
            now = ms;
        },
        deps: {
            audit: (event: AuditEvent) => audit.push(event),
            logger: { info: () => undefined },
            now: () => now,
            wait: (ms: number, signal: AbortSignal) =>
                new Promise<void>((resolve) => {
                    waits.push(ms);
                    waiting.push(resolve);
                    signal.addEventListener("abort", () => resolve());
                }),
            hold: (device: string): SensorDeps["hold"] => {
                const hold = { device, ups: 0, released: false };
                holds.push(hold);
                return {
                    up: async () => {
                        hold.ups += 1;
                        const failed = upFails();
                        if (failed !== undefined) {
                            throw new Error(failed);
                        }
                        return device;
                    },
                    release: () => {
                        hold.released = true;
                    },
                };
            },
        },
    };
};

// Reads items until one matches or the reader ends, or throws after 500 items.
export const readUntil = async <Item extends { readonly type: string }>(next: () => Promise<Item | undefined>, done: (item: Item) => boolean): Promise<Item[]> => {
    const items: Item[] = [];
    while (items.length < 500) {
        const item = await next();
        if (item === undefined) {
            return items;
        }
        items.push(item);
        if (done(item)) {
            return items;
        }
    }
    throw new Error(`no matching item: ${JSON.stringify(items.map((item) => item.type))}`);
};
