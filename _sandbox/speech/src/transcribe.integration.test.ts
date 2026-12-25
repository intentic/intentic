import { mkdirSync, mkdtempSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { unstubbed } from "@intentic/testing";
import { waitFor } from "@intentic/testing/bun";
import type { SpeechEngine } from "@intentic/sandbox-contract/schemas/speech";
import type { DownloadFetch } from "@intentic/base/download";
import type { SpeechProcess } from "./speech-engine.js";
import type { RecognizerSpec } from "./speech-recognizers.js";
import { SPEECH_MODELS } from "./speech-models.js";
import { createSpeech, type SpeechDeps, SpeechModelNotReadyError, SpeechUnprovisionedError, spokenText } from "./transcribe.js";
import { wavOf } from "./wav.js";

/* The dictation facade over its seams: a fake speech process standing in for the models, a fake Hugging Face, and a
   real disk. What it pins is the routing (which model hears which locale), where a model is looked for, how its
   readiness is told, and what of a model's output counts as words. */

// A process that "hears" whatever its test says, and records what it was asked with.
const fakeProcess = (heard: (spec: RecognizerSpec, samples: Float32Array) => string = () => "words") => {
    const asked: { readonly kind: "load" | "decode"; readonly spec: RecognizerSpec }[] = [];
    const inMemory = new Set<SpeechEngine>();
    const make = (onChange: () => void): SpeechProcess =>
        unstubbed<SpeechProcess>("speech process", {
            load: async (spec) => {
                asked.push({ kind: "load", spec });
                inMemory.add(spec.engine);
                onChange();
            },
            decode: async (spec, samples) => {
                asked.push({ kind: "decode", spec });
                inMemory.add(spec.engine);
                return heard(spec, samples);
            },
            loaded: (engine) => inMemory.has(engine),
            busy: () => false,
            listening: () => false,
            close: () => inMemory.clear(),
        });
    return { asked, make };
};

// A baked image directory holding the named engines' files, at their pinned sizes (the store checks only size there).
// Sparse: a file truncated up to its size reports that size without a byte written, where writing the zeros was up to 1.7 GB
// of disk per directory.
const bakedWith = (...engines: SpeechEngine[]): string => {
    const dir = mkdtempSync(join(tmpdir(), "speech-baked-"));
    for (const engine of engines) {
        mkdirSync(join(dir, engine), { recursive: true });
        for (const file of SPEECH_MODELS[engine].files) {
            const path = join(dir, engine, file.path);
            writeFileSync(path, "");
            truncateSync(path, file.size);
        }
    }
    return dir;
};

const noFetch: DownloadFetch = () => Promise.reject(new Error("must not download"));

const speechWith = (overrides: Partial<SpeechDeps> & { readonly process: NonNullable<SpeechDeps["process"]> }) =>
    createSpeech({
        cacheDir: mkdtempSync(join(tmpdir(), "speech-cache-")),
        log: () => {},
        bakedDir: bakedWith("parakeet"),
        fetch: noFetch,
        provisioned: () => true,
        ...overrides,
    });

test("Parakeet hears its 25 languages and anything unreadable; Whisper hears the rest, held to the asked language", async () => {
    const fake = fakeProcess();
    const speech = speechWith({ process: fake.make, bakedDir: bakedWith("parakeet", "whisper") });
    for (const locale of ["pl-PL", "en-US", "de", "uk-UA", undefined, "", "*"]) {
        await speech.hear(new Float32Array(16), locale);
    }
    await speech.hear(new Float32Array(16), "ja-JP");
    await speech.hear(new Float32Array(16), "zh-Hans-CN");
    expect(fake.asked.map(({ spec }) => [spec.engine, spec.language])).toEqual([
        ...Array.from({ length: 7 }, () => ["parakeet", undefined]),
        ["whisper", "ja"],
        ["whisper", "zh"],
    ]);
    // Each from its own baked directory, on a bounded share of the cores.
    expect(fake.asked[0]?.spec.dir.endsWith("/parakeet")).toBe(true);
    expect(fake.asked[7]?.spec.dir.endsWith("/whisper")).toBe(true);
    expect(fake.asked.every(({ spec }) => spec.threads >= 1 && spec.threads <= 4)).toBe(true);
});

// A hover over the mic is a guess; on a short machine it must cost nothing, while the press it guessed at still loads.
test("while memory is short a guessed prepare loads nothing, and a press loads the model all the same", async () => {
    const fake = fakeProcess();
    let short = true;
    const speech = speechWith({ process: fake.make, short: async () => short });
    expect(await speech.prepare("pl-PL", "guess")).toEqual({ provisioned: true, model: "ready", engine: "parakeet", loaded: false });
    expect(fake.asked).toEqual([]);
    await speech.prepare("pl-PL", "press");
    await waitFor(() => expect(fake.asked.map(({ kind }) => kind)).toEqual(["load"]));
    expect(await speech.status("pl-PL")).toMatchObject({ loaded: true });

    short = false;
    const roomy = fakeProcess();
    await speechWith({ process: roomy.make, short: async () => short }).prepare("pl-PL", "guess");
    await waitFor(() => expect(roomy.asked.map(({ kind }) => kind)).toEqual(["load"]));
});

test("an absent model starts fetching on the first status, tells its progress, and the transcribe door says wait meanwhile", async () => {
    const tokens = Buffer.from("t");
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => (release = resolve));
    // Whisper is not baked: its files come from a Hugging Face that holds the answer until the test lets it go, and
    // answers bytes the digest check will refuse, which is fine here: the test is about the waiting.
    const fetchHeld: DownloadFetch = async () => {
        await gate;
        return new Response(tokens, { status: 200 });
    };
    const fake = fakeProcess();
    const speech = speechWith({ process: fake.make, fetch: fetchHeld });
    const changes: number[] = [];
    speech.subscribe(() => changes.push(Date.now()));
    expect(await speech.status("ja")).toMatchObject({ model: "downloading", engine: "whisper", received: 0, total: expect.any(Number) });
    await waitFor(async () => expect(await speech.status("ja")).toMatchObject({ model: "downloading", received: 0 }));
    await expect(speech.transcribe(wavOf(new Float32Array(160)), "ja")).rejects.toBeInstanceOf(SpeechModelNotReadyError);
    release();
    await waitFor(async () => expect((await speech.status("ja")).model).toBe("failed"));
    expect((await speech.status("ja")).error).toContain("arrived corrupt");
    expect(changes.length).toBeGreaterThan(0);
    // A failed fetch is not re-armed by every poll: retrying is the person's call (prepare), not a loop.
    expect((await speech.status("ja")).model).toBe("failed");
});

test("the WAV door reads the utterance's samples and answers the model's words", async () => {
    let heardSamples = 0;
    const fake = fakeProcess((_spec, samples) => {
        heardSamples = samples.length;
        return "  dzień   dobry ";
    });
    const speech = speechWith({ process: fake.make });
    expect(await speech.transcribe(wavOf(new Float32Array(1600)), "pl")).toBe("dzień dobry");
    expect(heardSamples).toBe(1600);
});

test("a machine sherpa-onnx ships no binary for is unprovisioned, said on status and refused on transcribe", async () => {
    const fake = fakeProcess();
    const speech = speechWith({ process: fake.make, provisioned: () => false });
    expect(await speech.status("en")).toEqual({ provisioned: false, model: "absent", engine: "parakeet" });
    await expect(speech.transcribe(wavOf(new Float32Array(16)), "en")).rejects.toBeInstanceOf(SpeechUnprovisionedError);
    expect(fake.asked).toEqual([]);
});

test.each([
    ["parakeet", "  Dodaj   test. ", "Dodaj test."],
    // Parakeet writes no narration, so a bracket from it is something the person said.
    ["parakeet", "[uwaga]", "[uwaga]"],
    ["whisper", " [BLANK_AUDIO] ", ""],
    ["whisper", "(music) Hello there", "Hello there"],
    ["whisper", "Dziękuje za oglądanie.", ""],
    ["whisper", "Thanks for watching the build, it passed", "Thanks for watching the build, it passed"],
] as const)("%s writing %j said %j", (engine, raw, words) => {
    expect(spokenText(engine, raw)).toBe(words);
});
