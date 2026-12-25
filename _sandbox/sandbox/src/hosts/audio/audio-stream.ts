import type { DeviceAudioEvent, DeviceAudioHello } from "@intentic/sandbox-contract/schemas/device-audio";
import { openSensorStream, type SensorDeps, type SensorStream, type StreamReader } from "../remote/sensor-stream.js";
import { refusedWords } from "./audio-listing.js";
import type { QueuedReader, StreamEvent } from "./audio-reader.js";
import type { AudioPacketFrame } from "./device-audio-frames.js";
import { opusPacketSamples } from "./opus-packet.js";
import type { RemotedAudio, StreamRefused } from "./remoted-audio.js";

export interface AudioStreamDeps extends SensorDeps {
    readonly remoted: (uplinkId: string) => RemotedAudio;
}

/** A source's device stream (remote/sensor-stream.ts), opened now for its first reader's channels. */
export const openAudioStream = (
    { ref, device, source }: { readonly ref: string; readonly device: string; readonly source: string },
    channels: 1 | 2,
    deps: AudioStreamDeps,
): SensorStream<QueuedReader> => {
    const readers = new Set<StreamReader<QueuedReader>>();
    const tell = (event: StreamEvent): void => {
        for (const reader of readers) {
            reader.sink.push(event);
        }
    };
    let heard: { readonly label: string; readonly channels: 1 | 2 } | undefined;
    let lastSeq: number | undefined;
    return openSensorStream<DeviceAudioHello, DeviceAudioEvent, AudioPacketFrame, QueuedReader, StreamRefused>(
        {
            ref,
            device,
            what: "audio",
            named: { source: ref },
            open: (uplinkId, signal) => deps.remoted(uplinkId).stream({ source, channels, signal }),
            refusedWords: (refused) => refusedWords(device, refused),
            revokedWords: `the switch that lets this sandbox hear "${device}" was turned off`,
            hello: (hello) => {
                heard = { label: hello.label, channels: hello.channels };
                lastSeq = undefined;
                return { label: hello.label };
            },
            greet: (reader) => {
                if (heard !== undefined) {
                    reader.push({ type: "start", ...heard });
                }
            },
            media: ({ seq, packet }, wallMs, reachedMs) => {
                if (lastSeq !== undefined && seq > lastSeq + 1) {
                    tell({ type: "gap", fromMs: reachedMs ?? wallMs, toMs: wallMs, reason: "overrun" });
                }
                lastSeq = seq;
                const samples = opusPacketSamples(packet);
                tell({ type: "packet", packet, wallMs, samples });
                return wallMs + samples / 48;
            },
            tick: (wallMs) => tell({ type: "tick", wallMs }),
            event: (event, reachedMs) => {
                if (event.kind === "overrun") {
                    const fromMs = reachedMs ?? deps.now() - event.droppedMs;
                    tell({ type: "gap", fromMs, toMs: fromMs + event.droppedMs, reason: "overrun" });
                } else if (event.kind === "device-changed") {
                    tell({ type: "device-changed", label: event.label });
                } else {
                    tell({ type: event.kind, wallMs: deps.now() });
                }
            },
        },
        readers,
        deps,
    );
};
