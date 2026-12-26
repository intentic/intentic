import { createRequire } from "node:module";
import { join } from "node:path";
import { VAD_MODEL } from "./speech-models.js";

// Voice activity detection over a long stream, in the speech process (speech-worker.ts) beside the recognizers: Silero
// VAD v5 through sherpa-onnx's detector, one per stream. It answers only WHERE speech is, as sample offsets in the
// stream's own count; the daemon's listener (listen.ts) holds the sound itself and decides what to hear and when.

// What opening a stream needs: the directory the VAD's model is in.
export interface VadSpec {
    readonly dir: string;
}

/** What the detector made of a stream so far, as 16 kHz sample offsets counted from the stream's first sample. */
export interface StreamHeard {
    /** Everything before this offset has been through the detector. */
    readonly heard: number;
    /** Stretches of speech that ended since the last answer, each `[start, end)`. */
    readonly closed: readonly (readonly [number, number])[];
    /** Where the speech still going on began, while it goes on. */
    readonly open?: number;
}

const VAD_SAMPLE_RATE = 16_000;
const WINDOW = 512;
// v5 looks at 64 samples of the window before as well: sherpa-onnx's own window size for the model.
const MODEL_WINDOW = WINDOW + 64;
// A pause of half a second ends a phrase; a quarter second of speech starts one.
const MIN_SILENCE_S = 0.5;
const MIN_SPEECH_S = 0.25;
// How far before the first window it is sure of the detector starts a phrase (sherpa-onnx's own lead-in): two model
// windows and the speech it waited for.
const LEAD_IN = 2 * MODEL_WINDOW + MIN_SPEECH_S * VAD_SAMPLE_RATE;
/* THE DETECTOR KEEPS EVERY SAMPLE OF A PHRASE UNTIL IT ENDS, and sherpa-onnx's buffer grows to hold it: music the model
   hears as speech for an hour would hold an hour. Every this many samples of unbroken speech it is flushed, which empties
   it, and the phrase is reported as one all the same (`carry`). The listener cuts long speech by itself (listen.ts), so
   nothing here decides where a phrase ends. */
const FLUSH_EVERY = 10 * VAD_SAMPLE_RATE;
// The detector counts samples in an int32; it starts its count again in a pause once it is this far along, ~18 hours.
const REBASE_AT = 2 ** 30;

// The slice of sherpa-onnx-node's detector this drives, typed here because the package ships none.
interface Detector {
    acceptWaveform(samples: Float32Array): void;
    isEmpty(): boolean;
    isDetected(): boolean;
    front(enableExternalBuffer?: boolean): { readonly start: number; readonly samples: Float32Array };
    pop(): void;
    flush(): void;
    reset(): void;
}
// sherpa-onnx's detector config, as much of it as this sets.
export interface VadConfig {
    readonly sileroVad: {
        readonly model: string;
        readonly threshold: number;
        readonly minSilenceDuration: number;
        readonly minSpeechDuration: number;
        readonly windowSize: number;
        readonly maxSpeechDuration: number;
    };
    readonly sampleRate: number;
    readonly numThreads: number;
    readonly provider: "cpu";
    readonly debug: number;
}
interface SherpaVad {
    readonly Vad: new (config: VadConfig, bufferSizeInSeconds: number) => Detector;
}

const vadConfig = (spec: VadSpec, { threshold = 0.5, minSpeechDuration = MIN_SPEECH_S } = {}): VadConfig => ({
    sileroVad: {
        model: join(spec.dir, VAD_MODEL.files[0]?.path ?? ""),
        threshold,
        minSilenceDuration: MIN_SILENCE_S,
        minSpeechDuration,
        windowSize: WINDOW,
        // Past this the detector lowers its bar for a pause; the flush above keeps it from ever getting there.
        maxSpeechDuration: 2 * (FLUSH_EVERY / VAD_SAMPLE_RATE),
    },
    sampleRate: VAD_SAMPLE_RATE,
    numThreads: 1,
    provider: "cpu",
    debug: 0,
});

interface StreamState {
    readonly detector: Detector;
    // The stream offset of the detector's sample 0, set by the first samples it is given.
    base: number | undefined;
    // Samples the detector has taken since `base`.
    fed: number;
    // Fewer than a window's samples, waiting for the rest of it.
    rest: Float32Array;
    // Where the speech going on now began.
    open: number | undefined;
    // A phrase a flush cut while it went on: where it began, and where the flush left it.
    carry: number | undefined;
    flushedAt: number;
    // Where the last phrase ended: the next cannot begin before it.
    lastEnd: number;
}

export interface VadStreams {
    readonly open: (stream: number, spec: VadSpec) => void;
    /** Samples starting at stream offset `at`. An `at` that does not follow on from the last samples starts afresh there. */
    readonly push: (stream: number, at: number, samples: Float32Array) => StreamHeard;
    /** `silence` samples of nothing, starting at `at`: time passed while the computer played nothing. */
    readonly tick: (stream: number, at: number, silence: number) => StreamHeard;
    readonly close: (stream: number) => void;
}

// Every phrase the detector finished, reported from where it began, a flush's cut sewn back together.
const drain = (state: StreamState, base: number, closed: [number, number][]): boolean => {
    let ended = false;
    while (!state.detector.isEmpty()) {
        const segment = state.detector.front(false);
        state.detector.pop();
        const start = base + segment.start;
        const end = start + segment.samples.length;
        closed.push([state.carry ?? start, end]);
        state.carry = undefined;
        state.open = undefined;
        state.lastEnd = end;
        ended = true;
    }
    return ended;
};

// The detector's buffer emptied mid-phrase: the phrase so far is held as `carry` rather than reported as ended.
const flushHeld = (state: StreamState, base: number): void => {
    state.detector.flush();
    while (!state.detector.isEmpty()) {
        const segment = state.detector.front(false);
        state.detector.pop();
        state.carry ??= base + segment.start;
        state.flushedAt = base + segment.start + segment.samples.length;
    }
};

const step = (state: StreamState, base: number, window: Float32Array, closed: [number, number][]): void => {
    state.detector.acceptWaveform(window);
    state.fed += window.length;
    const ended = drain(state, base, closed);
    if (!state.detector.isDetected()) {
        // Speech that stopped right where a flush cut it: the detector has nothing to report, so the cut is its end.
        if (!ended && state.carry !== undefined) {
            closed.push([state.carry, state.flushedAt]);
            state.lastEnd = state.flushedAt;
            state.carry = undefined;
        }
        state.open = undefined;
        if (state.fed >= REBASE_AT && state.carry === undefined) {
            state.detector.reset();
            state.base = base + state.fed;
            state.fed = 0;
        }
        return;
    }
    const now = base + state.fed;
    state.open ??= state.carry ?? Math.max(now - LEAD_IN, state.lastEnd, base);
    if (now - Math.max(state.open, state.carry === undefined ? state.open : state.flushedAt) >= FLUSH_EVERY) {
        flushHeld(state, base);
    }
};

// Whatever the detector holds, ended where it stands: what comes next does not follow on from it.
const cut = (state: StreamState, closed: [number, number][]): void => {
    const base = state.base ?? 0;
    state.detector.flush();
    drain(state, base, closed);
    if (state.carry !== undefined) {
        closed.push([state.carry, state.flushedAt]);
        state.carry = undefined;
    }
    state.detector.reset();
    state.open = undefined;
};

export const createVadStreams = (): VadStreams => {
    // Loaded on first need, like the recognizers: a sandbox that never listens never maps the addon for it.
    let sherpa: SherpaVad | undefined;
    const streams = new Map<number, StreamState>();

    const stateOf = (stream: number): StreamState => {
        const state = streams.get(stream);
        if (state === undefined) {
            throw new Error(`no speech stream ${stream} is open`);
        }
        return state;
    };

    const push = (stream: number, at: number, samples: Float32Array): StreamHeard => {
        const state = stateOf(stream);
        const closed: [number, number][] = [];
        if (state.base !== undefined && at !== state.base + state.fed + state.rest.length) {
            cut(state, closed);
            state.base = undefined;
        }
        if (state.base === undefined) {
            state.base = at;
            state.fed = 0;
            state.rest = new Float32Array(0);
            state.lastEnd = at;
        }
        let pending = samples;
        if (state.rest.length > 0) {
            pending = new Float32Array(state.rest.length + samples.length);
            pending.set(state.rest);
            pending.set(samples, state.rest.length);
        }
        let offset = 0;
        for (; offset + WINDOW <= pending.length; offset += WINDOW) {
            step(state, state.base, pending.subarray(offset, offset + WINDOW), closed);
        }
        state.rest = pending.slice(offset);
        const heard = state.base + state.fed;
        return state.open === undefined ? { heard, closed } : { heard, closed, open: state.open };
    };

    return {
        open: (stream, spec) => {
            // SAFETY: sherpa-onnx-node ships no types; SherpaVad names only the members of its Vad class (vad.js) this calls.
            sherpa ??= createRequire(import.meta.url)("sherpa-onnx-node") as SherpaVad;
            // Thirty seconds of room to start with; sherpa-onnx grows it if a phrase needs more before its flush.
            const detector = new sherpa.Vad(vadConfig(spec), 30);
            streams.set(stream, {
                detector,
                base: undefined,
                fed: 0,
                rest: new Float32Array(0),
                open: undefined,
                carry: undefined,
                flushedAt: 0,
                lastEnd: 0,
            });
        },
        push,
        tick: (stream, at, silence) => push(stream, at, new Float32Array(silence)),
        close: (stream) => void streams.delete(stream),
    };
};

/** Whether anybody speaks anywhere in a phrase of 16 kHz samples. */
export type SpeechPresence = (spec: VadSpec, samples: Float32Array) => boolean;

/* A MODEL ASKED WHAT A NOISE SAID ANSWERS (2026-12-26). A door, a fan or a keyboard came back as "Yeah." or "Thank you.",
   and in the middle of an exchange that was a request. So a phrase is looked through first, and one nobody speaks in has no
   words. The bar is far below the listener's own, since a phrase wrongly refused is a person not heard: two windows of
   anything like a voice. Over 873 clips, some a whisper and some across a room, it refused none, and it took no noise for
   speech but a sung tone. About 2 ms per second of sound. */
const PRESENT = { threshold: 0.35, minSpeechDuration: 0.064 };

export const createSpeechPresence = (): SpeechPresence => {
    let sherpa: SherpaVad | undefined;
    let held: { readonly dir: string; readonly detector: Detector } | undefined;
    return (spec, samples) => {
        // SAFETY: as in createVadStreams above.
        sherpa ??= createRequire(import.meta.url)("sherpa-onnx-node") as SherpaVad;
        held = held?.dir === spec.dir ? held : { dir: spec.dir, detector: new sherpa.Vad(vadConfig(spec, PRESENT), 10) };
        const { detector } = held;
        detector.reset();
        for (let at = 0; at + WINDOW <= samples.length; at += WINDOW) {
            detector.acceptWaveform(samples.subarray(at, at + WINDOW));
            if (detector.isDetected()) {
                return true;
            }
        }
        return false;
    };
};
