import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { requires } from "@intentic/testing/requires";
import { createListener, type ListenedSegment, type ListenerError } from "./listen.js";
import { BAKED_SPEECH_MODELS_DIR, SPEECH_MODELS } from "./speech-models.js";
import { createSpeech, type Speech } from "./transcribe.js";
import { createVoiceProcess } from "./voice/voice-process.js";
import { localVoice } from "./voice/voice-models.js";
import { resampleTo16k, wavSamples } from "./wav.js";

/* The listener end to end: the real speech process, Silero VAD and Parakeet, hearing a real recorded phrase pushed the
   way a computer's stream arrives (irregular chunks, ticks while nothing plays), and, with Kokoro to speak two voices,
   telling them apart. Runs where Parakeet is on disk (the standard image, or SPEECH_MODELS_DIR laid out the same way);
   the detector comes from there too, or is fetched into the cache like any model the image did not bake. The recorded
   phrase is the test clip k2-fsa publishes beside Parakeet ("Ask not what your country can do for you…"), fetched once
   at the pinned revision and digest. */

const modelsDir = process.env["SPEECH_MODELS_DIR"] ?? BAKED_SPEECH_MODELS_DIR;
const cacheDir = process.env["SPEECH_CACHE_DIR"] ?? join(homedir(), ".cache", "intentic-speech-test");
const voicesDir = process.env["VOICE_MODELS_DIR"] ?? "";
const parakeet = requires(
    SPEECH_MODELS.parakeet.files.every((file) => existsSync(join(modelsDir, "parakeet", file.path))),
    "the Parakeet model the standard image bakes at /opt/speech-models",
    { absentOnCi: "the daemon's suites run outside the image, where the model is not baked" },
);
const KOKORO = localVoice("kokoro/af_heart");
const KOKORO_MALE = localVoice("kokoro/am_michael");
const voices = requires(
    parakeet.runs && voicesDir !== "" && KOKORO !== undefined && existsSync(join(voicesDir, KOKORO.model.id, "model.onnx")),
    "Parakeet, and Kokoro unpacked under VOICE_MODELS_DIR to speak two voices",
    { absentOnCi: "the voice models are fetched on first use, never baked, so CI has none" },
);

const PHRASE = {
    url: `https://huggingface.co/${SPEECH_MODELS.parakeet.repo}/resolve/${SPEECH_MODELS.parakeet.revision}/test_wavs/en.wav`,
    sha256: "148b936b43ce7c546a866e64da059f0458aee2d65e617f16e9d94f06e8d99ed6",
};
const RATE = 16_000;
const WALL0 = Date.UTC(2026, 11, 1, 12, 0, 0);

const recordedPhrase = async (): Promise<Float32Array> => {
    const path = join(cacheDir, "listen-test", "en.wav");
    const digest = (bytes: Buffer): string => createHash("sha256").update(bytes).digest("hex");
    if (!existsSync(path) || digest(readFileSync(path)) !== PHRASE.sha256) {
        const response = await fetch(PHRASE.url);
        const bytes = Buffer.from(await response.arrayBuffer());
        expect(digest(bytes)).toBe(PHRASE.sha256);
        mkdirSync(join(cacheDir, "listen-test"), { recursive: true });
        writeFileSync(path, bytes);
    }
    return wavSamples(readFileSync(path));
};

// A room's quiet: noise at -60 dB, the same every run.
const quiet = (seconds: number, seed = 1): Float32Array => {
    let state = seed;
    return Float32Array.from({ length: Math.round(seconds * RATE) }, () => {
        state = (state * 1_103_515_245 + 12_345) % 2_147_483_648;
        return (state / 2_147_483_648 - 0.5) * 0.002;
    });
};

const joined = (...parts: Float32Array[]): Float32Array => {
    const out = new Float32Array(parts.reduce((sum, part) => sum + part.length, 0));
    let offset = 0;
    for (const part of parts) {
        out.set(part, offset);
        offset += part.length;
    }
    return out;
};

const listening = (speech: Speech, diarize = false) => {
    const segments: ListenedSegment[] = [];
    const errors: ListenerError[] = [];
    const listener = createListener(speech, {
        language: "en",
        diarize,
        onSegment: (segment) => segments.push(segment),
        onError: (error) => errors.push(error),
    });
    return { listener, segments, errors, finals: () => segments.filter((segment) => segment.final) };
};

// How much faster than real time the tests play their sound: a quarter of the wait, which a machine that hears Parakeet
// at its usual 20x and more keeps up with. Much faster and the listener rightly falls behind and drops sound.
const SPEEDUP = 4;

// Pushed as a computer's stream arrives: irregular chunks, each at its wall time and paced to the clock, a tick at the
// same instant now and then; then ticks alone while nothing plays.
const stream = async (listener: ReturnType<typeof createListener>, samples: Float32Array, ticksAfterMs = 2000): Promise<void> => {
    const sizes = [317, 1600, 2048, 80, 4410, 999, 3333, 7000];
    let offset = 0;
    for (let index = 0; offset < samples.length; index += 1) {
        const chunk = samples.subarray(offset, offset + (sizes[index % sizes.length] ?? 512));
        listener.push(chunk, WALL0 + offset / 16);
        offset += chunk.length;
        if (index % 4 === 3) {
            listener.tick(WALL0 + offset / 16);
        }
        await new Promise((resolve) => setTimeout(resolve, chunk.length / 16 / SPEEDUP));
    }
    for (let ms = 250; ms <= ticksAfterMs; ms += 250) {
        listener.tick(WALL0 + offset / 16 + ms);
    }
};

const words = (text: string): string => text.toLowerCase().replaceAll(/[^a-z' ]/gu, "");

describe.skipIf(!parakeet.runs)(parakeet.title("listening with the real detector and Parakeet"), () => {
    let speech: Speech;
    let phrase: Float32Array;
    beforeAll(async () => {
        speech = createSpeech({ cacheDir, bakedDir: modelsDir, log: () => {} });
        phrase = await recordedPhrase();
    });
    afterAll(() => speech.close());

    test("a recorded phrase with silence around it, in irregular chunks with ticks, is one final segment of its words", async () => {
        const { listener, segments, errors, finals } = listening(speech);
        await stream(listener, joined(quiet(2), phrase, quiet(1.5, 7)));
        await listener.flush();
        listener.close();
        expect(errors).toEqual([]);
        expect(finals()).toHaveLength(1);
        const [final] = finals();
        expect(words(final?.text ?? "")).toBe("ask not what your country can do for you ask what you can do for your country");
        // Its wall times are the phrase's, within the room the listener keeps around speech.
        const startMs = Date.parse(final?.start ?? "") - WALL0;
        const endMs = Date.parse(final?.end ?? "") - WALL0;
        expect(startMs).toBeGreaterThanOrEqual(1500);
        expect(startMs).toBeLessThanOrEqual(2100);
        expect(endMs).toBeGreaterThanOrEqual(2000 + (phrase.length / RATE) * 1000 - 400);
        expect(endMs).toBeLessThanOrEqual(2000 + (phrase.length / RATE) * 1000 + 400);
        // Any running guess was at the same segment.
        expect(new Set(segments.map((segment) => segment.id))).toEqual(new Set([final?.id ?? -1]));
        // A hang bound: 7 s of sound played at 4x, and the first phrase loads Parakeet into a fresh process (~3 s here).
    }, 120_000);

    test("unbroken speech past 25 s is cut into segments no longer than that, and every word is heard once", async () => {
        const { listener, errors, finals } = listening(speech);
        const repeats = 8;
        await stream(listener, joined(quiet(1), ...Array.from({ length: repeats }, () => phrase), quiet(1.5, 3)));
        await listener.flush();
        listener.close();
        expect(errors).toEqual([]);
        const lengths = finals().map((segment) => Date.parse(segment.end) - Date.parse(segment.start));
        expect(finals().length).toBeGreaterThanOrEqual(2);
        expect(Math.max(...lengths)).toBeLessThanOrEqual(25_000);
        // Segments follow on without overlapping.
        for (let index = 1; index < finals().length; index += 1) {
            expect(Date.parse(finals()[index]?.start ?? "")).toBeGreaterThanOrEqual(Date.parse(finals()[index - 1]?.end ?? ""));
        }
        // Each phrase says "country" twice; a cut may take a word with it, never add one.
        const heard = finals().flatMap((segment) => words(segment.text).split(" ")).filter((word) => word === "country").length;
        expect(heard).toBeGreaterThanOrEqual(2 * repeats - 2);
        expect(heard).toBeLessThanOrEqual(2 * repeats);
        // A hang bound: 33 s of sound played at 4x is 8 s of pushing alone, and every segment is heard on two cores (~9 s here).
    }, 180_000);
});

describe.skipIf(!voices.runs)(voices.title("telling two voices apart"), () => {
    test("two voices taking turns are labelled S1 and S2, each keeping its label", async () => {
        const voice = createVoiceProcess({ log: () => {} });
        const speech = createSpeech({ cacheDir, bakedDir: modelsDir, log: () => {} });
        try {
            const say = async (who: NonNullable<typeof KOKORO>, text: string): Promise<Float32Array> => {
                const spec = { kind: who.model.kind, model: who.model.id, dir: join(voicesDir, who.model.id), threads: 2 };
                const audio = await voice.say(spec, { text, sid: who.sid, speed: 1 });
                return resampleTo16k(audio.samples, audio.sampleRate);
            };
            const her = KOKORO ?? expect.unreachable();
            const him = KOKORO_MALE ?? expect.unreachable();
            const turns = [
                await say(her, "Did the deployment finish before the meeting started this morning?"),
                await say(him, "It did, but the migration on the reporting database is still running in the background."),
                await say(her, "Then let us wait for it before we tell the customers that everything is back to normal."),
                await say(him, "Agreed. I will post an update in the channel as soon as the last table has been copied."),
            ];
            const { listener, errors, finals } = listening(speech, true);
            await stream(listener, joined(quiet(1), ...turns.flatMap((turn, index) => [turn, quiet(1.2, index + 2)])));
            await listener.flush();
            listener.close();
            expect(errors).toEqual([]);
            expect(finals().map((segment) => segment.speaker)).toEqual(["S1", "S2", "S1", "S2"]);
        } finally {
            voice.close();
            speech.close();
        }
        // A hang bound: Kokoro loads and speaks four sentences, the speaker model may be fetched (28 MB), ~18 s here.
    }, 300_000);
});
