import { createRequire } from "node:module";
import { join } from "node:path";
import { SPEAKER_MODEL } from "./speech-models.js";

// A voice as a vector, in the speech process (speech-worker.ts): sherpa-onnx's speaker embedding extractor over
// 3D-Speaker's CAM++ (speech-models.ts). Two stretches of the same voice point the same way; the listener (listen.ts,
// speakers.ts) groups them into speakers.

// What one embedding needs: where the model is and how many cores it may take.
export interface EmbedderSpec {
    readonly dir: string;
    readonly threads: number;
}

const SAMPLE_RATE = 16_000;

// The slice of sherpa-onnx-node this reads, typed here because the package ships none.
interface EmbeddingStream {
    acceptWaveform(wave: { readonly samples: Float32Array; readonly sampleRate: number }): void;
    inputFinished(): void;
}
interface Extractor {
    createStream(): EmbeddingStream;
    isReady(stream: EmbeddingStream): boolean;
    compute(stream: EmbeddingStream, enableExternalBuffer?: boolean): Float32Array;
}
interface ExtractorConfig {
    readonly model: string;
    readonly numThreads: number;
    readonly provider: "cpu";
    readonly debug: number;
}
interface SherpaSpeaker {
    readonly SpeakerEmbeddingExtractor: new (config: ExtractorConfig) => Extractor;
}

const extractorConfig = ({ dir, threads }: EmbedderSpec): ExtractorConfig => ({
    model: join(dir, SPEAKER_MODEL.files[0]?.path ?? ""),
    numThreads: threads,
    provider: "cpu",
    debug: 0,
});

export interface Embedders {
    /** One stretch of a voice, 16 kHz mono, to its unit-length embedding; empty when it is too short to tell. */
    readonly embed: (spec: EmbedderSpec, samples: Float32Array) => Float32Array;
}

const unit = (vector: Float32Array): Float32Array => {
    let norm = 0;
    for (const value of vector) {
        norm += value * value;
    }
    norm = Math.sqrt(norm);
    return norm === 0 ? vector : vector.map((value) => value / norm);
};

export const createEmbedders = (): Embedders => {
    // Loaded on first need: a listener that never asks who spoke never loads the model.
    let held: { readonly extractor: Extractor; readonly config: string } | undefined;
    const extractorFor = (spec: EmbedderSpec): Extractor => {
        const config = extractorConfig(spec);
        const json = JSON.stringify(config);
        if (held?.config !== json) {
            // SAFETY: sherpa-onnx-node ships no types; SherpaSpeaker names only the extractor members (speaker-identification.js) this calls.
            const sherpa = createRequire(import.meta.url)("sherpa-onnx-node") as SherpaSpeaker;
            held = { extractor: new sherpa.SpeakerEmbeddingExtractor(config), config: json };
        }
        return held.extractor;
    };
    return {
        embed: (spec, samples) => {
            const extractor = extractorFor(spec);
            const stream = extractor.createStream();
            stream.acceptWaveform({ samples, sampleRate: SAMPLE_RATE });
            stream.inputFinished();
            return extractor.isReady(stream) ? unit(Float32Array.from(extractor.compute(stream, false))) : new Float32Array(0);
        },
    };
};
