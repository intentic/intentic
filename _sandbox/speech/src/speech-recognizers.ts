import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SpeechEngine } from "@intentic/sandbox-contract/schemas/speech";
import { createSpeechPresence } from "./speech-vad.js";

// The models in memory, in whichever process loads them: sherpa-onnx's prebuilt N-API addon over its own ONNX Runtime.
// The daemon never loads it itself; speech-worker.ts does, in a process of its own (speech-engine.ts says why). Kept
// apart from that entry so a test can hear a real phrase in-process.
//
// HEARING A NAME (2026-12-26). A name said on its own is half a second of sound with nothing around it, and Parakeet writes
// it down as whatever word it resembles: "Leon" came back as "No.", "Long." or "Play on." in 13 of 44 synthetic voices, so
// a person called and nothing happened. A decode may therefore name words to listen for, whose tokens are scored a little
// higher (`NAME_SCORE`): 42 of 44, at the price of a "Lemon, please" or "Legion" heard as the name now and then (5 of 208
// clips of talk full of such words). Scoring needs beam search, and a loaded model has one decoding method, so Parakeet
// beam-searches everything. Over 475 clips of whole sentences dictation is no worse for it: the same time, 2.2% of
// characters wrong rather than 2.4%, 4.1% either way from across a room. What beam search does do more readily is find words
// in a noise, and nothing in a phrase: `createSpeechPresence` answers the one, `PAUSES` the other.

// What one decode needs: which model, where its files are, how many cores it may take, for Whisper the language to hold it
// to, and where the voice activity detector is once it is on disk.
export interface RecognizerSpec {
    readonly engine: SpeechEngine;
    readonly dir: string;
    readonly threads: number;
    readonly language?: string;
    readonly vad?: string;
}

// The slice of sherpa-onnx-node this reads, typed here because the package ships none.
interface OfflineStream {
    acceptWaveform(wave: { readonly samples: Float32Array; readonly sampleRate: number }): void;
}
interface OfflineRecognizer {
    createStream(hotwords?: string): OfflineStream;
    decode(stream: OfflineStream): void;
    getResult(stream: OfflineStream): { readonly text: string };
    setConfig(config: unknown): void;
}
interface Sherpa {
    readonly OfflineRecognizer: new (config: unknown) => OfflineRecognizer;
}

const SAMPLE_RATE = 16_000;

// How much a listened-for word is favoured, per token. At 1.5 it still misses a name now and then; past 3 it is heard in
// words that merely begin like it.
const NAME_SCORE = 2;

// Beam search now and then settles on a whole phrase of nothing, where the same sound begun a moment earlier is written
// down in full (1 clip in 20 with 0.3 s of quiet ahead of it). So an empty answer is asked again after this much more
// quiet, in samples, where the detector heard somebody speak.
const PAUSES: readonly number[] = [1600, 3200];

// The words a stream listens for, as sherpa-onnx takes them: each name capitalised, as a model writes one down, and as it
// was set; and with the greeting it is called with, which run together came back as "Taylor." or "Is Leon.".
const hotwords = (names: readonly string[]): string => {
    const forms = new Set(
        names.flatMap((name) => {
            const capitalised = name.replaceAll(/(?<=^|[ '-])\p{L}/gu, (letter) => letter.toUpperCase());
            return [capitalised, name, `Hey ${capitalised}`, `Hej ${capitalised}`];
        }),
    );
    return [...forms].map((form) => `${form} :${NAME_SCORE.toFixed(1)}`).join("/");
};

// sherpa-onnx's recognizer config for one spec. Parakeet is a NeMo transducer that finds its language itself; Whisper
// is held to the asked one, or detects it when none was given.
const recognizerConfig = ({ engine, dir, threads, language }: RecognizerSpec, bpeVocab: string): unknown =>
    engine === "parakeet"
        ? {
              featConfig: { sampleRate: SAMPLE_RATE, featureDim: 80 },
              decodingMethod: "modified_beam_search",
              maxActivePaths: 4,
              modelConfig: {
                  transducer: {
                      encoder: join(dir, "encoder.int8.onnx"),
                      decoder: join(dir, "decoder.int8.onnx"),
                      joiner: join(dir, "joiner.int8.onnx"),
                  },
                  tokens: join(dir, "tokens.txt"),
                  modelType: "nemo_transducer",
                  modelingUnit: "bpe",
                  bpeVocab,
                  numThreads: threads,
                  provider: "cpu",
              },
          }
        : {
              featConfig: { sampleRate: SAMPLE_RATE, featureDim: 128 },
              modelConfig: {
                  whisper: {
                      encoder: join(dir, "turbo-encoder.int8.onnx"),
                      decoder: join(dir, "turbo-decoder.int8.onnx"),
                      language: language ?? "",
                      task: "transcribe",
                  },
                  tokens: join(dir, "turbo-tokens.txt"),
                  numThreads: threads,
                  provider: "cpu",
              },
          };

export interface Recognizers {
    // Loads the spec's model now, so the first phrase is not the one that waits for it.
    readonly load: (spec: RecognizerSpec) => void;
    // One phrase of 16 kHz mono samples to its text, as the model wrote it. `names` are words to listen for, where the model
    // can: they are favoured, never put into a phrase that does not sound like one.
    readonly decode: (spec: RecognizerSpec, samples: Float32Array, names?: readonly string[]) => string;
}

// The vocabulary a listened-for word is split into tokens by, written from the model's own token list: sherpa-onnx wants
// one with a score per token, and only their order matters. Read while the model loads, and never again.
const withVocabulary = <T>(spec: RecognizerSpec, load: (bpeVocab: string) => T): T => {
    if (spec.engine !== "parakeet") {
        return load("");
    }
    const dir = mkdtempSync(join(tmpdir(), "speech-vocabulary-"));
    try {
        const path = join(dir, "bpe.vocab");
        const tokens = readFileSync(join(spec.dir, "tokens.txt"), "utf8").trimEnd().split("\n");
        writeFileSync(path, tokens.map((line, index) => `${line.slice(0, line.lastIndexOf(" "))}\t${-index}\n`).join(""));
        return load(path);
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
};

export const createRecognizers = (): Recognizers => {
    // Loaded on first need: a sandbox that never dictates never maps the addon.
    let sherpa: Sherpa | undefined;
    const loaded = new Map<SpeechEngine, { readonly recognizer: OfflineRecognizer; language: string | undefined }>();
    const present = createSpeechPresence();

    const recognizerFor = (spec: RecognizerSpec): OfflineRecognizer => {
        const held = loaded.get(spec.engine);
        if (held !== undefined) {
            // Only Whisper's language moves between phrases, and setConfig swaps it without reloading the weights.
            if (held.language !== spec.language) {
                held.recognizer.setConfig(recognizerConfig(spec, ""));
                held.language = spec.language;
            }
            return held.recognizer;
        }
        sherpa ??= createRequire(import.meta.url)("sherpa-onnx-node") as Sherpa;
        const { OfflineRecognizer } = sherpa;
        const recognizer = withVocabulary(spec, (bpeVocab) => new OfflineRecognizer(recognizerConfig(spec, bpeVocab)));
        loaded.set(spec.engine, { recognizer, language: spec.language });
        return recognizer;
    };

    const hear = (recognizer: OfflineRecognizer, samples: Float32Array, listenFor: string | undefined): string => {
        const stream = listenFor === undefined ? recognizer.createStream() : recognizer.createStream(listenFor);
        stream.acceptWaveform({ samples, sampleRate: SAMPLE_RATE });
        recognizer.decode(stream);
        return recognizer.getResult(stream).text;
    };

    return {
        load: (spec) => void recognizerFor(spec),
        decode: (spec, samples, names = []) => {
            const recognizer = recognizerFor(spec);
            if (spec.vad !== undefined && !present({ dir: spec.vad }, samples)) {
                return "";
            }
            const parakeet = spec.engine === "parakeet";
            const listenFor = parakeet && names.length > 0 ? hotwords(names) : undefined;
            const text = hear(recognizer, samples, listenFor);
            if (text.trim() !== "" || !parakeet || spec.vad === undefined) {
                return text;
            }
            for (const pause of PAUSES) {
                const later = new Float32Array(pause + samples.length);
                later.set(samples, pause);
                const again = hear(recognizer, later, listenFor);
                if (again.trim() !== "") {
                    return again;
                }
            }
            return "";
        },
    };
};
