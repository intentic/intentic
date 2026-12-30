import { existsSync } from "node:fs";
import { join } from "node:path";
import { requires } from "@intentic/testing/requires";
import { createSpeechProcess } from "./speech-engine.js";
import { BAKED_SPEECH_MODELS_DIR, type PinnedModel, SPEECH_MODELS, VAD_MODEL } from "./speech-models.js";

/* The real models, in the real speech process: a phrase of synthetic silence or noise is heard as no words, listened to for
   a name or not, and the models load from the layout the image bakes. Runs where Parakeet is on disk (the standard image, or SPEECH_MODELS_DIR pointing at
   a directory laid out the same way); speech is the one thing no fake can say it hears. */

const modelsDir = process.env["SPEECH_MODELS_DIR"] ?? BAKED_SPEECH_MODELS_DIR;
const parakeet = join(modelsDir, "parakeet");
const vad = join(modelsDir, "vad");
const onDisk = (dir: string, { files }: PinnedModel): boolean => files.every((file) => existsSync(join(dir, file.path)));
const present = requires(
    onDisk(parakeet, SPEECH_MODELS.parakeet) && onDisk(vad, VAD_MODEL),
    "the speech models the standard image bakes at /opt/speech-models",
    { absentOnCi: "the daemon's suites run outside the image, where the model is not baked" },
);

// Two seconds of a room with a fan in it: brown noise, which the model alone writes down as "Yeah." or "Thank you.".
const fan = (): Float32Array => {
    let seed = 11;
    let level = 0;
    return Float32Array.from({ length: 32_000 }, () => {
        seed = (seed * 48_271) % 2_147_483_647;
        level = 0.98 * level + 0.2 * (seed / 2_147_483_647 - 0.5);
        return 0.2 * level;
    });
};

describe.skipIf(!present.runs)(present.title("Parakeet in the speech process"), () => {
    test("loads, hears silence and noise as no words, and lets go of its memory on close", async () => {
        const speech = createSpeechProcess({ log: () => {} });
        try {
            const spec = { engine: "parakeet" as const, dir: parakeet, threads: 2, vad };
            await speech.load(spec);
            expect(speech.loaded("parakeet")).toBe(true);
            expect(await speech.decode(spec, new Float32Array(16_000 * 2))).toBe("");
            expect(await speech.decode(spec, fan())).toBe("");
            expect(await speech.decode(spec, fan(), "person", ["Teni", "Max"])).toBe("");
        } finally {
            speech.close();
        }
        expect(speech.loaded("parakeet")).toBe(false);
    }, 60_000);
});
