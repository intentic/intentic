import type { SpeechEngine } from "@intentic/sandbox-contract/schemas/speech";

// The model files behind speech, pinned to an exact Hugging Face revision and checked byte for byte: k2-fsa's sherpa-onnx
// exports. The image's `speech` pack bakes Parakeet's and the voice activity detector's (image-packs/speech.Dockerfile,
// fetched by scripts/fetch-speech-models.mjs); anything not baked is fetched into the workspace cache the first time it
// is asked for (model-store.ts).

export interface SpeechModelFile {
    readonly path: string;
    readonly size: number;
    readonly sha256: string;
}

// Files fetched together into a directory of their own, named by `id` both where the image bakes them and in the cache.
export interface PinnedModel {
    readonly id: string;
    readonly repo: string;
    readonly revision: string;
    readonly files: readonly SpeechModelFile[];
    // Whose model it is and under what licence: written beside the weights wherever they are baked.
    readonly attribution: string;
}

// A model that hears words.
export interface SpeechModel extends PinnedModel {
    readonly engine: SpeechEngine;
    // Whether its phrase is worth re-hearing while it is still being spoken. Whisper takes about a third of real time
    // on two cores, so a running guess would cost more than the phrase; it answers once, at the end.
    readonly partials: boolean;
}

export const SPEECH_MODELS: Readonly<Record<SpeechEngine, SpeechModel>> = {
    parakeet: {
        id: "parakeet",
        engine: "parakeet",
        repo: "csukuangfj/sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8",
        revision: "2bda32ec70b097a55adaa07d9a7173915b43cc78",
        files: [
            { path: "encoder.int8.onnx", size: 652_184_281, sha256: "acfc2b4456377e15d04f0243af540b7fe7c992f8d898d751cf134c3a55fd2247" },
            { path: "decoder.int8.onnx", size: 11_845_275, sha256: "179e50c43d1a9de79c8a24149a2f9bac6eb5981823f2a2ed88d655b24248db4e" },
            { path: "joiner.int8.onnx", size: 6_355_277, sha256: "3164c13fc2821009440d20fcb5fdc78bff28b4db2f8d0f0b329101719c0948b3" },
            { path: "tokens.txt", size: 93_939, sha256: "d58544679ea4bc6ac563d1f545eb7d474bd6cfa467f0a6e2c1dc1c7d37e3c35d" },
        ],
        partials: true,
        attribution:
            "NVIDIA Parakeet TDT 0.6B v3 (https://huggingface.co/nvidia/parakeet-tdt-0.6b-v3), CC-BY-4.0, exported to ONNX by k2-fsa/sherpa-onnx.",
    },
    whisper: {
        id: "whisper",
        engine: "whisper",
        repo: "csukuangfj/sherpa-onnx-whisper-turbo",
        revision: "2ca6ff69fc878651b770880507669577ac41c2ff",
        files: [
            { path: "turbo-encoder.int8.onnx", size: 674_716_297, sha256: "b02dcdf54f348741e93fe732b67d933c8dcb6735655f710640143081db38878b" },
            { path: "turbo-decoder.int8.onnx", size: 361_080_764, sha256: "20accd02388482eb3a46bd615631adfdc85e1eb2c7db9ea3f02a40ffe6b81547" },
            { path: "turbo-tokens.txt", size: 816_730, sha256: "b34b360dbb493e781e479794586d661700670d65564001f23024971d1f2fa126" },
        ],
        partials: false,
        attribution:
            "OpenAI Whisper large-v3-turbo (https://huggingface.co/openai/whisper-large-v3-turbo), MIT, exported to ONNX by k2-fsa/sherpa-onnx.",
    },
};

// Silero VAD v5, which tells speech from everything else in a long stream (listen.ts) so only speech is heard. 2.3 MB,
// baked beside Parakeet; MIT. v5 rather than the v4 beside it in the same repo: on a 5½-minute speech it cut 66 phrases
// to v4's 36, none over 18 s, which keeps a listener's segments short and its transcript moving.
export const VAD_MODEL: PinnedModel = {
    id: "vad",
    repo: "csukuangfj/vad",
    revision: "fba88cd2e921609e7675c3aaf51e0b9b295da4bc",
    files: [{ path: "silero_vad_v5.onnx", size: 2_313_101, sha256: "6b99cbfd39246b6706f98ec13c7c50c6b299181f2474fa05cbc8046acc274396" }],
    attribution: "Silero VAD v5 (https://github.com/snakers4/silero-vad), MIT, as packaged for k2-fsa/sherpa-onnx.",
};

/* WHO SPOKE (2026-12-01). 3D-Speaker's CAM++ trained on Chinese and English speakers, 192-dimensional embeddings at about
   1% of real time on two cores, fetched the first time a listener asks for speaker labels; Apache-2.0. Chosen over
   3D-Speaker's English ERes2Net (same size, 2.6x slower, wider overlap between voices) and NeMo TitaNet-small (CC-BY-4.0,
   a different voice scored up to 0.58 against Obama's) on the same real recordings. */
export const SPEAKER_MODEL: PinnedModel = {
    id: "speaker",
    repo: "csukuangfj/speaker-embedding-models",
    revision: "a8055d6daef723a6a4ecf4de233708575bf4994f",
    files: [
        {
            path: "3dspeaker_speech_campplus_sv_zh_en_16k-common_advanced.onnx",
            size: 28_281_165,
            sha256: "53cab20ba8f2eb2f6e2d89ecc18e88ef3222169b61b4419cbc13666744a4574b",
        },
    ],
    attribution:
        "3D-Speaker CAM++ zh-en common advanced (https://modelscope.cn/models/iic/speech_campplus_sv_zh_en_16k-common_advanced), Apache-2.0, exported to ONNX by k2-fsa/sherpa-onnx.",
};

// Every pinned model by id: what the image build fetches by name.
export const PINNED_MODELS = { ...SPEECH_MODELS, vad: VAD_MODEL, speaker: SPEAKER_MODEL } satisfies Record<string, PinnedModel>;

export const modelBytes = (model: PinnedModel): number => model.files.reduce((total, file) => total + file.size, 0);

export const modelFileUrl = (model: PinnedModel, file: SpeechModelFile): string =>
    `https://huggingface.co/${model.repo}/resolve/${model.revision}/${file.path}`;

// Where the image bakes models, one directory per id (image-packs/speech.Dockerfile).
export const BAKED_SPEECH_MODELS_DIR = "/opt/speech-models";
