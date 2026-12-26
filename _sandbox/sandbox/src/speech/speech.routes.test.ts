import { unstubbed } from "@intentic/testing";
import { createLogger } from "../logger.js";
import { createPerfTracker } from "../system/resources/perf.js";
import { testConfig } from "../env.config.testing.js";
import { Hono } from "hono";
import type { AppEnv } from "../app-env.js";
import type { Services } from "../composition.js";
import { serveProcedures } from "../harness/route-client.testing.js";
import { serveRawRoutes } from "../http/raw-route-server.js";
import { createSpeechRoutes, createTranscribeRoute, createWakeClaims, type SpeechRoutesDeps } from "./speech.routes.js";
import { MAX_UTTERANCE_WAV_BYTES, type Speech, SpeechModelNotReadyError, SpeechUnprovisionedError } from "@intentic/speech/transcribe";
import { WavFormatError } from "@intentic/speech/wav";
import type { SpeechModelInfo } from "@intentic/sandbox-contract/schemas/speech";

/* The speech routes over their two seams (perf, speech). */

const speechApp = (services: SpeechRoutesDeps, voice: Partial<Services["voice"]> = {}): Hono<AppEnv> =>
    serveProcedures(
        serveRawRoutes(new Hono<AppEnv>(), createTranscribeRoute(services)),
        createSpeechRoutes({ speech: services.speech, voice: unstubbed("voice", voice), dictation: unstubbed("dictation", {}) }),
    );

const speechDeps = (speech: Partial<Speech>): SpeechRoutesDeps => ({
    perf: createPerfTracker(createLogger(testConfig)),
    speech: {
        status: async () => ({ provisioned: true, model: "ready" }),
        prepare: async () => ({ provisioned: true, model: "ready" }),
        transcribe: async () => "",
        hear: async () => "",
        guessable: () => false,
        keep: () => () => {},
        subscribe: () => () => {},
        background: unstubbed("speech.background", {}),
        models: async () => [],
        removeModel: async () => "unknown",
        close: () => {},
        ...speech,
    },
});

// A prepare is a hover over the mic, not a press: a guess, which a short sandbox answers without loading anything.
test("POST /speech/prepare arms the locale's model as a guess and answers where it stands", async () => {
    let asked: readonly [string | undefined, string] | undefined;
    const app = speechApp(
        speechDeps({
            prepare: async (locale, why) => {
                asked = [locale, why];
                return { provisioned: true, model: "ready", engine: "parakeet", loaded: false };
            },
        }),
    );
    const response = await app.request("/speech/prepare?lang=pl", { method: "POST" });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ provisioned: true, model: "ready", engine: "parakeet", loaded: false });
    expect(asked).toEqual(["pl", "guess"]);
});

const thrower = (error: Error) => async (): Promise<string> => {
    throw error;
};

test.each<[string, Partial<Speech>, string, number, unknown]>([
    ["a phrase", { transcribe: async (wav, locale) => `${wav.byteLength} bytes of ${locale}` }, "RIFF", 200, { text: "4 bytes of pl-PL" }],
    // Refused before a model runs over nothing.
    ["no audio", {}, "", 400, { error: "empty audio" }],
    ["audio that is no PCM WAV", { transcribe: thrower(new WavFormatError("not a WAV file")) }, "OggS", 400, { error: "not a WAV file" }],
    ["a model still on its way", { transcribe: thrower(new SpeechModelNotReadyError()) }, "RIFF", 409, { error: expect.any(String) }],
    ["a machine no runtime is built for", { transcribe: thrower(new SpeechUnprovisionedError()) }, "RIFF", 501, { error: expect.any(String) }],
])("POST /speech/transcribe answers %s", async (_name, speech, audio, status, answer) => {
    const response = await speechApp(speechDeps(speech)).request("/speech/transcribe?lang=pl-PL", { method: "POST", body: Buffer.from(audio) });
    expect([response.status, await response.json()]).toEqual([status, answer]);
});

// The undeclared case read the whole body before measuring it; a stream that never ends shows the read is counted.
test("an oversized chunked utterance is refused without reading it whole", async () => {
    const app = speechApp(speechDeps({}));
    let pulled = 0;
    const body = new ReadableStream<Uint8Array>({
        pull(controller) {
            pulled += 65_536;
            controller.enqueue(new Uint8Array(65_536));
        },
    });
    // SAFETY: `duplex` is required by the runtime for a stream body but missing from the DOM RequestInit type.
    const response = await app.request("/speech/transcribe", { method: "POST", body, duplex: "half" } as RequestInit);
    expect(response.status).toBe(413);
    expect(pulled).toBeLessThan(MAX_UTTERANCE_WAV_BYTES + 4 * 65_536);
});

/* What it hears and speaks with, as one list over the two stores that hold them. */

const held = (id: string, use: SpeechModelInfo["use"]): SpeechModelInfo => ({ id, use, name: id, languages: [], bytes: 10, state: "ready" });

test("removing one asks whichever store holds it, answers with the list as it then stands, and says why it was refused", async () => {
    let voices = [held("kokoro", "voice"), held("gosia", "voice")];
    const app = speechApp(
        speechDeps({ models: async () => [held("parakeet", "dictation")], removeModel: async (id) => (id === "parakeet" ? "built-in" : "unknown") }),
        {
            models: async () => voices,
            removeModel: async (id) => {
                if (id === "kokoro") {
                    return "in-use";
                }
                const before = voices.length;
                voices = voices.filter((voice) => voice.id !== id);
                return voices.length === before ? "unknown" : undefined;
            },
        },
    );
    const remove = (model: string) =>
        app.request("/speech/models/remove", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ model }) });
    expect(await (await remove("gosia")).json()).toEqual({ models: [held("parakeet", "dictation"), held("kokoro", "voice")] });
    expect((await remove("gosia")).status).toBe(404);
    expect((await remove("kokoro")).status).toBe(409);
    expect((await remove("parakeet")).status).toBe(409);
});

/* The wake claim: two devices hearing one "Leon" open one session between them. */

// Claims on a clock the test moves: `during` is what happens while a claim waits to see whether the holder heard the wake too.
const claimsAt = () => {
    const at = { now: 1_000_000, during: async (): Promise<void> => {} };
    const claims = createWakeClaims(
        () => at.now,
        async (ms) => {
            await at.during();
            at.now += ms;
        },
    );
    return { at, claims };
};

test("the first of a person's devices to claim a wake holds the others off for a few seconds, and nobody else's", async () => {
    const { at, claims } = claimsAt();
    expect(await claims.claim("ada@example.com", "laptop")).toBe(true);
    at.now += 800;
    expect(await claims.claim("ada@example.com", "desktop")).toBe(false);
    // Another person's devices, and its own next wake, are never refused by it.
    expect(await claims.claim("grace@example.com", "desktop")).toBe(true);
    expect(await claims.claim("ada@example.com", "laptop")).toBe(true);
    at.now += 3000;
    expect(await claims.claim("ada@example.com", "desktop")).toBe(true);
});

// 2026-12-26: a wake at the desktop was refused for as long as the laptop's exchange held, minutes after anyone spoke there.
test("a wake a device mid-exchange did not hear goes to the device that did; one it claims too stays with it", async () => {
    const { at, claims } = claimsAt();
    await claims.claim("ada@example.com", "laptop", 120_000);
    at.now += 45_000;
    at.during = async () => void (await claims.claim("ada@example.com", "laptop", 120_000));
    expect(await claims.claim("ada@example.com", "desktop")).toBe(false);
    at.now += 45_000;
    at.during = async () => {};
    expect(await claims.claim("ada@example.com", "desktop", 120_000)).toBe(true);
    at.now += 200;
    expect(await claims.claim("ada@example.com", "laptop")).toBe(false);
});

test("POST /speech/wake grants the first device alone", async () => {
    const app = speechApp(speechDeps({}));
    const claim = async (device: string): Promise<unknown> =>
        await (await app.request("/speech/wake", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ device }) })).json();
    expect([await claim("laptop-aaaa"), await claim("desktop-bbbb")]).toEqual([{ granted: true }, { granted: false }]);
});
