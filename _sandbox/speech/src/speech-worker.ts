import { errorMessage } from "@intentic/base/errors";
import type { WorkerAnswerOf, WorkerAskOf } from "./model-process.js";
import { createEmbedders, type EmbedderSpec } from "./speaker-embedding.js";
import { createRecognizers, type RecognizerSpec } from "./speech-recognizers.js";
import { createVadStreams, type StreamHeard, type VadSpec } from "./speech-vad.js";

// The speech process: forked by speech-engine.ts, it holds the models in memory and does one thing at a time, asked
// over IPC with structured-clone serialization so samples cross as a Float32Array rather than JSON. A phrase is heard
// (`decode`), a voice measured (`embed`), and a listener's long stream run through the voice activity detector by its
// stream id (`open`, `push`, `tick`, `close`).

export type SpeechAsk =
    | { readonly kind: "load"; readonly spec: RecognizerSpec }
    | { readonly kind: "decode"; readonly spec: RecognizerSpec; readonly samples: Float32Array; readonly names?: readonly string[] }
    | { readonly kind: "embed"; readonly spec: EmbedderSpec; readonly samples: Float32Array }
    | { readonly kind: "open"; readonly stream: number; readonly spec: VadSpec }
    | { readonly kind: "push"; readonly stream: number; readonly at: number; readonly samples: Float32Array }
    | { readonly kind: "tick"; readonly stream: number; readonly at: number; readonly silence: number }
    | { readonly kind: "close"; readonly stream: number };

export interface SpeechSaid {
    readonly text?: string;
    readonly heard?: StreamHeard;
    readonly embedding?: Float32Array;
}

const recognizers = createRecognizers();
const embedders = createEmbedders();
const streams = createVadStreams();
// Why a stream could not be opened, told to every push to it rather than to the open nobody waits on.
const unopened = new Map<number, string>();

const saidTo = (ask: SpeechAsk): SpeechSaid => {
    switch (ask.kind) {
        case "load":
            recognizers.load(ask.spec);
            return {};
        case "decode":
            return { text: recognizers.decode(ask.spec, ask.samples, ask.names) };
        case "embed":
            return { embedding: embedders.embed(ask.spec, ask.samples) };
        case "open":
            try {
                unopened.delete(ask.stream);
                streams.open(ask.stream, ask.spec);
            } catch (error) {
                unopened.set(ask.stream, errorMessage(error));
                throw error;
            }
            return {};
        case "push":
        case "tick": {
            const failed = unopened.get(ask.stream);
            if (failed !== undefined) {
                throw new Error(`the voice activity detector did not open: ${failed}`);
            }
            return { heard: ask.kind === "push" ? streams.push(ask.stream, ask.at, ask.samples) : streams.tick(ask.stream, ask.at, ask.silence) };
        }
        case "close":
            streams.close(ask.stream);
            unopened.delete(ask.stream);
            return {};
    }
};

process.on("message", (ask: WorkerAskOf<SpeechAsk>) => {
    let answer: WorkerAnswerOf<SpeechSaid>;
    try {
        answer = { id: ask.id, ok: true, said: saidTo(ask) };
    } catch (error) {
        answer = { id: ask.id, ok: false, message: errorMessage(error) };
    }
    process.send?.(answer);
});

// The daemon going away takes this process with it, rather than leaving a gigabyte of weights behind it.
process.on("disconnect", () => process.exit(0));
