import { availableParallelism } from "node:os";
import { createRequire } from "node:module";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import type { DownloadFetch } from "@intentic/base/download";
import { errorMessage } from "@intentic/base/errors";
import {
    PARAKEET_LANGUAGES,
    type SpeechEngine,
    speechEngineFor,
    speechLanguage,
    type SpeechModelInfo,
    type SpeechStatus,
} from "@intentic/sandbox-contract/schemas/speech";
import { keepLoaded } from "./kept-loaded.js";
import { type ListedModel, modelInfos, type ModelRemovalRefusal, removeListed } from "./held-models.js";
import { createModelStore, type ModelState, type ModelStore } from "./model-store.js";
import type { EmbedderSpec } from "./speaker-embedding.js";
import { shortNow } from "./model-process.js";
import { createSpeechProcess, type SpeechProcess, type VadStream } from "./speech-engine.js";
import type { RecognizerSpec } from "./speech-recognizers.js";
import { BAKED_SPEECH_MODELS_DIR, modelBytes, type PinnedModel, SPEAKER_MODEL, SPEECH_MODELS, VAD_MODEL } from "./speech-models.js";
import type { VadSpec } from "./speech-vad.js";
import { wavSamples } from "./wav.js";

// The sandbox's dictation: a phrase of audio in, its words out, heard on this machine. Parakeet hears the 25 European
// languages it knows and is baked into the standard image; Whisper hears the rest and is fetched the first time one is
// asked for. Serves the composer (speech.routes.ts, its HTTP door and its live stream) and Discord's voice calls, and,
// through `background`, a listener transcribing a computer's sound (listen.ts) in the same process, behind them.

// Two cores of however many the box has, at most four: a phrase takes a fraction of a second at that, and the agents
// the person is talking to share the machine.
const THREADS = Math.max(1, Math.min(4, Math.floor(availableParallelism() / 2)));

// The longest utterance the WAV door takes: a minute at 16 kHz mono s16le, with headroom for the header.
export const MAX_UTTERANCE_WAV_BYTES = 2 * 1024 * 1024;

export interface Speech {
    /** Where voice stands for this locale. Asking while its model is absent starts fetching it, so an older composer's poll still prepares it. */
    readonly status: (locale: string | undefined) => Promise<SpeechStatus>;
    /**
     * Fetch the locale's model if it is missing and load it into memory, in the background; answers the status now.
     * `press` is a person who pressed the mic and is speaking. `guess` is a head start nobody asked for (the composer's
     * hover over the mic), which does nothing while memory is short: the press that may follow loads the model itself.
     */
    readonly prepare: (locale: string | undefined, why: SpeechPrepareReason) => Promise<SpeechStatus>;
    /** One WAV utterance to its text; empty when it held no words. Refuses while the model is not on disk yet. */
    readonly transcribe: (wav: Buffer, locale: string | undefined) => Promise<string>;
    /**
     * One phrase of 16 kHz mono samples to its text, waiting for the model however long it takes to arrive. `names` are
     * words the person may be calling, which are listened for by ear rather than left to a model that knows no names.
     */
    readonly hear: (samples: Float32Array, locale: string | undefined, names?: readonly string[]) => Promise<string>;
    /**
     * Fetches the locale's model, loads it and keeps it in memory until the answer is called, however quiet it is and
     * however short memory gets: a microphone somebody left open for a name cannot say when it will be called.
     */
    readonly keep: (locale: string | undefined) => () => void;
    /** Whether a running guess at this locale's unfinished phrase is worth making, now: its model guesses cheaply and is idle. */
    readonly guessable: (locale: string | undefined) => boolean;
    /** Told whenever a status could have moved: a fetch's progress, a model loaded or let go. */
    readonly subscribe: (listener: () => void) => () => void;
    /** What a long-form listener (listen.ts, `createListener`) hears through. */
    readonly background: SpeechBackground;
    /** The models it hears with, for the page that lists what a sandbox runs. */
    readonly models: () => Promise<readonly SpeechModelInfo[]>;
    /** Gives back one's download, or says why not. */
    readonly removeModel: (id: string) => Promise<ModelRemovalRefusal | undefined>;
    readonly close: () => void;
}

/**
 * The speech process and models as a listener uses them: the same ones dictation does, every phrase and voice asked at
 * background priority, so a person's phrase is never queued behind a listener's backlog (speech-engine.ts).
 */
export interface SpeechBackground {
    /** The recognizer for an engine, held to the locale's language where it takes one; fetches its model when missing. */
    readonly recognizer: (engine: SpeechEngine, locale: string | undefined) => Promise<RecognizerSpec>;
    /** The voice activity detector; fetched when the image did not bake it. */
    readonly vad: () => Promise<VadSpec>;
    /** The speaker embedding model; fetched the first time a listener labels voices. */
    readonly speaker: () => Promise<EmbedderSpec>;
    readonly stream: (spec: VadSpec) => VadStream;
    readonly decode: (spec: RecognizerSpec, samples: Float32Array) => Promise<string>;
    readonly embed: (spec: EmbedderSpec, samples: Float32Array) => Promise<Float32Array>;
    /** Nothing is being heard or waits to be: when a running guess costs nobody a wait. */
    readonly idle: () => boolean;
}

/** Why the model is being prepared: a person speaking now, or a guess that they are about to. */
export type SpeechPrepareReason = "press" | "guess";

// Refusals the routes answer with a status of their own; anything else is a plain 500.
export class SpeechUnprovisionedError extends Error {
    constructor() {
        super(`speech recognition has no runtime for ${process.platform}-${process.arch} in this sandbox`);
    }
}
export class SpeechModelNotReadyError extends Error {
    constructor() {
        super("the speech model is still downloading");
    }
}

// What Whisper is known to write over silence and noise it was trained on subtitles of: the words of a video's last
// frame, which no dictated phrase is. Matched whole, case and punctuation aside.
const WHISPER_PHANTOMS = new Set([
    "thank you",
    "thanks for watching",
    "thank you for watching",
    "thank you very much",
    "subtitles by the amaraorg community",
    "dziękuję za oglądanie",
    "dziękuje za oglądanie",
    "untertitel im auftrag des zdf für funk 2017",
    "sous-titres réalisés par la communauté damaraorg",
    "продолжение следует",
    "ご視聴ありがとうございました",
    "请不吝点赞 订阅 转发 打赏支持明镜与点点栏目",
]);

const phantomKey = (text: string): string =>
    text
        .toLowerCase()
        .replaceAll(/[.,!?;:"'„”«»…。、！？]/gu, "")
        .replaceAll(/\s+/gu, " ")
        .trim();

// `text.replaceAll(/[[(][^\])]*[\])]/gu, "")` as a scan: each opener runs to the first closer after it, and with no closer
// left nothing later can close either. The regex rescans to the end from every opener when no closer follows.
const withoutBracketed = (text: string): string => {
    let out = "";
    let open = -1;
    for (let at = 0; at < text.length; at += 1) {
        const char = text.charAt(at);
        if (open === -1 && (char === "[" || char === "(")) {
            open = at;
        } else if (open === -1) {
            out += char;
        } else if (char === "]" || char === ")") {
            open = -1;
        }
    }
    return open === -1 ? out : out + text.slice(open);
};

// The words as a message would carry them: Whisper's bracketed narration of non-speech (`[BLANK_AUDIO]`, `(music)`) and
// its phantom sign-offs are not something the person said.
export const spokenText = (engine: SpeechEngine, raw: string): string => {
    const text = raw.replaceAll(/\s+/gu, " ").trim();
    if (engine !== "whisper") {
        return text;
    }
    const words = withoutBracketed(text).trim();
    return words === "" || WHISPER_PHANTOMS.has(phantomKey(words)) ? "" : words;
};

// Whether sherpa-onnx ships a binary for this machine; only a new image could change the answer. A package that is not
// there is the expected no; anything else is still a no, since nothing could load it, but said in the log.
export const runtimePresent = (log: (message: string) => void): boolean => {
    try {
        const require = createRequire(import.meta.url);
        createRequire(require.resolve("sherpa-onnx-node")).resolve(`sherpa-onnx-${process.platform}-${process.arch}/package.json`);
        return true;
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "MODULE_NOT_FOUND") {
            log(`could not tell whether the speech runtime is installed: ${errorMessage(error)}`);
        }
        return false;
    }
};

// Where the detector that tells speech from noise is: baked, or 2 MB the first phrase waits for, as it did for the model
// itself. One that could not be fetched is done without: a phrase heard with a word too many beats one not heard.
const detectorIn = async (store: ModelStore): Promise<string | undefined> =>
    // the store logs a failed fetch, and its `failed` stands, so it is not asked for again with every phrase.
    (await store.state(VAD_MODEL)).state === "failed" ? undefined : await store.ensure(VAD_MODEL).catch(() => undefined);

const specFor = async (store: ModelStore, engine: SpeechEngine, locale: string | undefined): Promise<RecognizerSpec> => {
    const dir = await store.ensure(SPEECH_MODELS[engine]);
    const language = engine === "whisper" ? speechLanguage(locale) : undefined;
    const vad = await detectorIn(store);
    return { engine, dir, threads: THREADS, ...(language === undefined ? {} : { language }), ...(vad === undefined ? {} : { vad }) };
};

// What it hears with, for the page that lists what a sandbox runs; the detector's 2 MB is not worth a row.
const LISTED: readonly ListedModel<PinnedModel>[] = [
    { model: SPEECH_MODELS.parakeet, bytes: modelBytes(SPEECH_MODELS.parakeet), use: "dictation", name: "Parakeet", languages: [...PARAKEET_LANGUAGES], always: true },
    { model: SPEECH_MODELS.whisper, bytes: modelBytes(SPEECH_MODELS.whisper), use: "dictation", name: "Whisper", languages: [] },
    { model: SPEAKER_MODEL, bytes: modelBytes(SPEAKER_MODEL), use: "speakers", name: "CAM++", languages: [] },
];

// Where voice stands on a machine that can run it, read off its model's state.
const statusIn = (engine: SpeechEngine, model: ModelState, loaded: boolean): SpeechStatus => {
    switch (model.state) {
        case "ready":
            return { provisioned: true, model: "ready", engine, loaded };
        case "downloading":
            return { provisioned: true, model: "downloading", engine, received: model.received, total: model.total };
        case "failed":
            return { provisioned: true, model: "failed", engine, error: model.error };
        default:
            return { provisioned: true, model: "absent", engine };
    }
};

// The listener's seam over the same store and process; anything it needs refuses on a machine with no runtime.
const backgroundOf = (store: ModelStore, speechProcess: SpeechProcess, isProvisioned: () => boolean): SpeechBackground => {
    const runnable = async <T>(make: () => Promise<T>): Promise<T> => {
        if (!isProvisioned()) {
            throw new SpeechUnprovisionedError();
        }
        return make();
    };
    return {
        recognizer: (engine, locale) => runnable(() => specFor(store, engine, locale)),
        vad: () => runnable(async () => ({ dir: await store.ensure(VAD_MODEL) })),
        speaker: () => runnable(async () => ({ dir: await store.ensure(SPEAKER_MODEL), threads: THREADS })),
        stream: (spec) => speechProcess.stream(spec),
        decode: (spec, samples) => speechProcess.decode(spec, samples, "background"),
        embed: (spec, samples) => speechProcess.embed(spec, samples),
        idle: () => !speechProcess.busy(),
    };
};

// whisper.cpp's model from before this engine: 1.6 GB per sandbox nothing reads any more.
const dropRetired = (cacheDir: string, log: (message: string) => void): Promise<void> =>
    rm(join(cacheDir, "whisper"), { recursive: true, force: true }).catch((error: unknown) =>
        log(`could not remove the retired whisper.cpp models: ${errorMessage(error)}`),
    );

export interface SpeechDeps {
    // The workspace's download cache; models land in a directory of their own under it.
    readonly cacheDir: string;
    readonly log: (message: string) => void;
    // Injectable for tests: where the image bakes models, how files are fetched, the speech process, the runtime check.
    readonly bakedDir?: string;
    readonly fetch?: DownloadFetch;
    readonly process?: (onChange: () => void) => SpeechProcess;
    readonly provisioned?: () => boolean;
    // Whether the sandbox or its host is short of memory right now (the daemon's reading of its room). While it is, a
    // guessed prepare loads nothing and an idle model is let go sooner (speech-engine.ts). Absent, memory is never short.
    readonly short?: () => Promise<boolean>;
    // Told as a model's download moves, ends or is removed, for whoever lists them.
    readonly modelsMoved?: () => void;
}

export const createSpeech = (deps: SpeechDeps): Speech => {
    const { cacheDir, log, bakedDir = BAKED_SPEECH_MODELS_DIR, fetch, process: makeProcess, provisioned, short } = deps;
    const listeners = new Set<() => void>();
    const changed = (): void => {
        for (const listener of listeners) {
            listener();
        }
    };
    // Under cache/, since a model is content that downloads again, like anything else the `derived` cache promises.
    const store: ModelStore = createModelStore({
        bakedDir,
        cacheDir: join(cacheDir, "speech"),
        log,
        onChange: () => {
            changed();
            deps.modelsMoved?.();
        },
        ...(fetch === undefined ? {} : { fetch }),
    });
    const speechProcess = makeProcess?.(changed) ?? createSpeechProcess({ log, onChange: changed, short });

    void dropRetired(cacheDir, log);

    let present: boolean | undefined;
    const isProvisioned = (): boolean => (present ??= provisioned === undefined ? runtimePresent(log) : provisioned());

    const statusOf = async (engine: SpeechEngine): Promise<SpeechStatus> => {
        if (!isProvisioned()) {
            return { provisioned: false, model: "absent", engine };
        }
        return statusIn(engine, await store.state(SPEECH_MODELS[engine]), speechProcess.loaded(engine));
    };

    // Fetches in the background, reported through status and `subscribe`; a failure is the status's to tell.
    const fetchInBackground = (engine: SpeechEngine): Promise<string | undefined> =>
        // the model store logs a failed fetch and keeps its error for the status to report
        store.ensure(SPEECH_MODELS[engine]).catch(() => undefined);

    const hear = async (samples: Float32Array, locale: string | undefined, names?: readonly string[]): Promise<string> => {
        if (!isProvisioned()) {
            throw new SpeechUnprovisionedError();
        }
        const engine = speechEngineFor(locale);
        return spokenText(engine, await speechProcess.decode(await specFor(store, engine, locale), samples, "person", names));
    };

    // The model on disk, then in memory; a refusal is logged, or is the status's to tell, before it is thrown on.
    const load = async (engine: SpeechEngine, locale: string | undefined): Promise<void> => {
        const spec = await specFor(store, engine, locale);
        try {
            await speechProcess.load(spec);
        } catch (error) {
            log(`loading the ${engine} speech model failed: ${errorMessage(error)}`);
            throw error;
        }
    };
    const subscribe = (listener: () => void): (() => void) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
    };

    return {
        status: async (locale) => {
            const engine = speechEngineFor(locale);
            const status = await statusOf(engine);
            if (status.provisioned && status.model === "absent") {
                void fetchInBackground(engine);
                return { ...status, model: "downloading", received: 0, total: modelBytes(SPEECH_MODELS[engine]) };
            }
            return status;
        },
        prepare: async (locale, why) => {
            const engine = speechEngineFor(locale);
            if (why === "guess" && isProvisioned() && !speechProcess.loaded(engine) && (await shortNow(short))) {
                log(`memory is short: a guessed prepare leaves the ${engine} speech model unloaded, for the press to load`);
                return statusOf(engine);
            }
            if (isProvisioned()) {
                // said by the store or `load` already; the phrase that follows tries again.
                void load(engine, locale).catch(() => undefined);
            }
            return statusOf(engine);
        },
        transcribe: async (wav, locale) => {
            if (!isProvisioned()) {
                throw new SpeechUnprovisionedError();
            }
            const engine = speechEngineFor(locale);
            if ((await store.state(SPEECH_MODELS[engine])).state !== "ready") {
                void fetchInBackground(engine);
                throw new SpeechModelNotReadyError();
            }
            return hear(wavSamples(wav), locale);
        },
        hear,
        keep: (locale) => {
            if (!isProvisioned()) {
                return () => {};
            }
            const engine = speechEngineFor(locale);
            const free = speechProcess.keep();
            const rest = keepLoaded({ load: () => load(engine, locale), loaded: () => speechProcess.loaded(engine), subscribe });
            return () => {
                rest();
                free();
            };
        },
        guessable: (locale) => {
            const engine = speechEngineFor(locale);
            return SPEECH_MODELS[engine].partials && speechProcess.loaded(engine) && !speechProcess.busy();
        },
        subscribe,
        background: backgroundOf(store, speechProcess, isProvisioned),
        models: async () => (isProvisioned() ? modelInfos(store, LISTED) : []),
        removeModel: async (id) => {
            // A listener holds the models it opened with for as long as it runs, heard from lately or not.
            const refused = await removeListed(store, LISTED, id, () => speechProcess.busy() || speechProcess.listening());
            if (refused === undefined) {
                // The process may hold it in memory still, which only its end gives back; the next phrase starts it again.
                speechProcess.close();
            }
            return refused;
        },
        close: () => speechProcess.close(),
    };
};
