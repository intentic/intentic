import type { AuditEvent } from "@intentic/sandbox-contract/schemas/audit";
import { DEVICE_AUDIO_TEST_VECTOR, type DeviceAudioHello, type DeviceAudioSource } from "@intentic/sandbox-contract/schemas/device-audio";
import type { AudioHold, CardHears } from "../remote/remote-access.js";
import { type AudioBroker, createAudioBroker } from "./audio-broker.js";
import type { AudioItem } from "./audio-reader.js";
import { CUT, type DeviceAudioFrame } from "./device-audio-frames.js";
import { monoAt, SILENCE_MONO } from "./device-audio-frames.testing.js";
import type { RemotedAudio, StreamAsk, StreamOpened } from "./remoted-audio.js";

// The broker's seams, faked once for its suites and the Pulse suite's: remoted's audio routes as a script of streams,
// the holds remote access hands out, and a decoder that writes each packet's first byte into its samples. Not part of
// the build.

// One device stream remoted opened: frames pushed in as the test says, ended by `cut`, `end`, or the reader's abort.
export interface ScriptedStream {
    readonly ask: StreamAsk;
    readonly push: (...frames: DeviceAudioFrame[]) => void;
    readonly cut: () => void;
    readonly aborted: () => boolean;
}

export const scriptedRemoted = () => {
    const opened: ScriptedStream[] = [];
    const refusals: Extract<StreamOpened, { ok: false }>[] = [];
    const arrivals = new Set<() => void>();
    let listing: DeviceAudioSource[] | undefined;
    const remoted: RemotedAudio = {
        sources: async () => listing,
        stream: async (ask) => {
            const refused = refusals.shift();
            if (refused !== undefined) {
                return refused;
            }
            const queue: DeviceAudioFrame[] = [];
            let wake: (() => void) | undefined;
            let done = false;
            const poke = (): void => {
                const waiting = wake;
                wake = undefined;
                waiting?.();
            };
            ask.signal.addEventListener("abort", () => {
                done = true;
                poke();
            });
            async function* frames(): AsyncGenerator<DeviceAudioFrame, void, undefined> {
                for (;;) {
                    const frame = queue.shift();
                    if (frame !== undefined) {
                        yield frame;
                        if (frame.type === "end") {
                            return;
                        }
                        continue;
                    }
                    if (done) {
                        yield CUT;
                        return;
                    }
                    await new Promise<void>((resolve) => {
                        wake = resolve;
                    });
                }
            }
            opened.push({
                ask,
                push: (...more) => {
                    queue.push(...more);
                    poke();
                },
                cut: () => {
                    done = true;
                    poke();
                },
                aborted: () => ask.signal.aborted,
            });
            for (const arrived of arrivals) {
                arrived();
            }
            return { ok: true, frames: frames() };
        },
    };
    return {
        remoted,
        opened,
        refuseNext: (refusal: Extract<StreamOpened, { ok: false }>) => refusals.push(refusal),
        list: (sources: DeviceAudioSource[] | undefined) => {
            listing = sources;
        },
        // Resolves once `count` streams have been opened in all.
        openedCount: (count: number) =>
            new Promise<ScriptedStream>((resolve) => {
                const check = (): void => {
                    const stream = opened[count - 1];
                    if (stream !== undefined) {
                        arrivals.delete(check);
                        resolve(stream);
                    }
                };
                arrivals.add(check);
                check();
            }),
    };
};

export const helloOf = (overrides: Partial<DeviceAudioHello> = {}): DeviceAudioFrame => ({ type: "hello", hello: { ...DEVICE_AUDIO_TEST_VECTOR.hello, ...overrides } });

// The nth 20 ms packet after the hello's clock reading, its first byte `n` so a decoded chunk says which it was.
export const packetAt = (seq: number, ms: number = seq * 20): DeviceAudioFrame => ({
    type: "audio",
    seq,
    monoNs: monoAt(ms),
    packet: Uint8Array.from([SILENCE_MONO[0] ?? 0xf8, seq & 0xff, 0xfe]),
});

export const tickAt = (ms: number): DeviceAudioFrame => ({ type: "tick", monoNs: monoAt(ms) });

// 20 ms of samples at the reader's rate and channels, each the packet's second byte: which packet it decoded.
const markingDecoder =
    (rate: number, channels: 1 | 2) =>
    (packet: Uint8Array): Int16Array =>
        new Int16Array((rate / 50) * channels).fill(packet[1] ?? 0);

export interface BrokerHarness {
    readonly broker: AudioBroker;
    readonly remoted: ReturnType<typeof scriptedRemoted>;
    readonly audit: AuditEvent[];
    readonly holds: { readonly device: string; ups: number; released: boolean }[];
    readonly waits: number[];
    // Lets the next backoff wait return.
    readonly releaseWait: () => void;
    readonly setNow: (ms: number) => void;
    // The card's hearing switches from now on.
    readonly setHears: (hears: CardHears) => void;
}

export const brokerHarness = (
    options: {
        readonly devices?: readonly string[];
        readonly refusal?: (device: string) => string | undefined;
        readonly hears?: CardHears;
        readonly upFails?: () => string | undefined;
    } = {},
): BrokerHarness => {
    const remoted = scriptedRemoted();
    const audit: AuditEvent[] = [];
    const holds: BrokerHarness["holds"] = [];
    const waits: number[] = [];
    const waiting: (() => void)[] = [];
    let now = 1_000_000;
    let hears = options.hears ?? { hearOutput: true, hearMic: true };
    const broker = createAudioBroker({
        devices: async () => options.devices ?? ["rog"],
        refusal: options.refusal ?? (() => undefined),
        cardHears: async () => hears,
        listed: async () => remoted.remoted.sources(),
        hold: (device): AudioHold => {
            const hold = { device, ups: 0, released: false };
            holds.push(hold);
            return {
                up: async () => {
                    hold.ups += 1;
                    const failed = options.upFails?.();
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
        remoted: () => remoted.remoted,
        decoder: markingDecoder,
        audit: (event) => audit.push(event),
        logger: { info: () => undefined },
        now: () => now,
        wait: (ms, signal) =>
            new Promise<void>((resolve) => {
                waits.push(ms);
                waiting.push(resolve);
                signal.addEventListener("abort", () => resolve());
            }),
    });
    return {
        broker,
        remoted,
        audit,
        holds,
        waits,
        releaseWait: () => waiting.shift()?.(),
        setNow: (ms) => {
            now = ms;
        },
        setHears: (next) => {
            hears = next;
        },
    };
};

// Reads items until one matches, or throws after `limit` items.
export const readUntil = async (next: () => Promise<AudioItem | undefined>, done: (item: AudioItem) => boolean, limit = 500): Promise<AudioItem[]> => {
    const items: AudioItem[] = [];
    for (let count = 0; count < limit; count += 1) {
        const item = await next();
        if (item === undefined) {
            return items;
        }
        items.push(item);
        if (done(item)) {
            return items;
        }
    }
    throw new Error(`no matching item in ${limit}: ${JSON.stringify(items.map((item) => item.type))}`);
};
