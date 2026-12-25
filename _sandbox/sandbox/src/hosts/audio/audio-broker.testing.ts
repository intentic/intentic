import type { DeviceAudioHello, DeviceAudioSource } from "@intentic/sandbox-contract/schemas/device-audio";
import { DEVICE_AUDIO_TEST_VECTOR } from "@intentic/sandbox-contract/schemas/device-audio";
import { monoAt, SILENCE_MONO } from "../remote/device-frames.testing.js";
import type { CardHears } from "../remote/remote-access.js";
import { scriptedStreams, sensorSeams } from "../remote/sensor-stream.testing.js";
import { createAudioBroker } from "./audio-broker.js";
import type { DeviceAudioFrame } from "./device-audio-frames.js";
import type { StreamAsk, StreamRefused } from "./remoted-audio.js";

// The broker over a scripted remoted (remote/sensor-stream.testing.ts), for its suites and the Pulse sources'. Not part
// of the build.

export const helloOf = (overrides: Partial<DeviceAudioHello> = {}): DeviceAudioFrame => ({ type: "hello", hello: { ...DEVICE_AUDIO_TEST_VECTOR.hello, ...overrides } });

// The nth 20 ms packet after the hello's clock reading, its second byte `n` so a decoded chunk says which it was.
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

export const brokerHarness = (
    options: {
        readonly devices?: readonly string[];
        readonly refusal?: (device: string) => string | undefined;
        readonly hears?: CardHears;
        readonly upFails?: () => string | undefined;
    } = {},
) => {
    const streams = scriptedStreams<StreamAsk, DeviceAudioFrame, StreamRefused>();
    const seams = sensorSeams(options.upFails);
    let listing: DeviceAudioSource[] | undefined;
    let hears = options.hears ?? { hearOutput: true, hearMic: true };
    const sources = async (): Promise<DeviceAudioSource[] | undefined> => listing;
    const broker = createAudioBroker({
        ...seams.deps,
        devices: async () => options.devices ?? ["rog"],
        refusal: options.refusal ?? (() => undefined),
        cardHears: async () => hears,
        listed: sources,
        remoted: () => ({ sources, stream: streams.stream }),
        decoder: markingDecoder,
    });
    return {
        broker,
        remoted: {
            ...streams,
            list: (next: DeviceAudioSource[] | undefined) => {
                listing = next;
            },
        },
        ...seams,
        // The card's hearing switches from now on.
        setHears: (next: CardHears) => {
            hears = next;
        },
    };
};
