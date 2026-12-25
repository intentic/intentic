import { AudioSourcesSchema } from "@intentic/sandbox-contract/schemas/audio";
import type { AuditEvent } from "@intentic/sandbox-contract/schemas/audit";
import { DEVICE_AUDIO_CONTENT_TYPE, DEVICE_AUDIO_TEST_VECTOR } from "@intentic/sandbox-contract/schemas/device-audio";
import { opusPackets } from "@intentic/sandbox-contract/schemas/voice";
import { opusEncoder, opusPcmDecoder } from "@intentic/speech/opus";
import { unstubbed } from "@intentic/testing";
import { waitFor } from "@intentic/testing/bun";
import { Hono } from "hono";
import type { AppEnv } from "../../app-env.js";
import { serveRawRoutes } from "../../http/raw-route-server.js";
import { AUDIO_VECTOR, helloFrame, tickFrame } from "../remote/device-frames.testing.js";
import { answerJson, type FakeRemoted, playing, startRemoted } from "../remote/fake-remoted.testing.js";
import { createAudioBroker } from "./audio-broker.js";
import type { AudioPulse } from "./pulse/audio-pulse.js";
import { audioRawRoutes } from "./audio.routes.js";
import { remotedAudio } from "./remoted-audio.js";

/* The whole daemon side of a computer's sound against a fake remoted on a real Unix socket: the client reading frames off
   the socket however they arrive, the broker decoding real Opus, the route writing WAV, and the computer's stream closed
   the moment the last reader goes. */

const HELLO = helloFrame(DEVICE_AUDIO_TEST_VECTOR.hello);
let remoted: FakeRemoted;

beforeEach(async () => {
    remoted = await startRemoted();
});
afterEach(() => remoted.close());

test("the listing keeps each source this daemon can read, drops fields it does not know, and leaves out a kind it does not", async () => {
    const array = { id: "mic:microphone-array-3f2a1c", kind: "mic" as const, label: "Microphone Array", endpoint: "microphone-array-3f2a1c", isDefault: false, available: true, granted: true, listeners: 0 };
    const app = { id: "app:4120", kind: "app" as const, label: "Teams", pid: 4120, process: "Teams.exe", available: true, granted: true, listeners: 1 };
    const unknown = [{ ...app, id: "bluetooth:1", kind: "bluetooth" }, { ...array, id: "mic:Not-An-Endpoint" }];
    remoted.handle = (_request, response) => answerJson(response, 200, { sources: [{ ...app, loudness: -20 }, ...unknown, array], extra: true });
    const client = remotedAudio(remoted.socket);
    expect(await client.sources()).toEqual([app, array]);
    remoted.handle = (_request, response) => response.end("not json");
    expect(await client.sources()).toBeUndefined();
});

describe("a stream on the device's socket", () => {
    const read = async (source: string, options: { readonly channels?: 1 | 2; readonly stallMs?: number } = {}): Promise<unknown[]> => {
        const opened = await remotedAudio(remoted.socket, { stallMs: options.stallMs ?? 5_000 }).stream({ source, channels: options.channels ?? 1, signal: new AbortController().signal });
        const frames: unknown[] = [];
        for await (const frame of opened.ok ? opened.frames : []) {
            frames.push(frame.type === "end" ? frame : frame.type);
        }
        return frames;
    };
    const sending = (write: (response: Parameters<FakeRemoted["handle"]>[1]) => void): void => {
        remoted.handle = (_request, response) => {
            response.writeHead(200, { "content-type": DEVICE_AUDIO_CONTENT_TYPE });
            write(response);
        };
    };
    const CUT = { type: "end", reason: "lost", cut: true };

    test("asks for the source unescaped, as remoted reads it, and reads the contract's vector", async () => {
        sending((response) => response.end(AUDIO_VECTOR));
        expect(await read("app:4120")).toEqual(["hello", "audio", "tick", { type: "end", reason: "revoked" }]);
        expect(remoted.streams.map((stream) => stream.url)).toEqual(["/audio/stream?source=app:4120&channels=1"]);
    });

    test("one that breaks, or goes quiet without even a tick, is cut, and its request with it", async () => {
        sending((response) => response.write(Buffer.concat([HELLO, tickFrame(1n)]), () => response.destroy()));
        expect(await read("output")).toEqual(["hello", "tick", CUT]);
        sending((response) => response.write(HELLO));
        expect(await read("output", { stallMs: 200 })).toEqual(["hello", CUT]);
        await waitFor(() => expect(remoted.streams.map((stream) => stream.closed)).toEqual([true, true]));
    });

    test("a refusal names its switch, and one closed before it opened asks nothing", async () => {
        remoted.handle = (_request, response) => answerJson(response, 403, { error: "hearMic is off", switch: "hearMic" });
        const client = remotedAudio(remoted.socket);
        expect(await client.stream({ source: "mic", signal: new AbortController().signal })).toEqual({ ok: false, status: 403, error: "hearMic is off", switch: "hearMic" });
        expect(await client.stream({ source: "mic", signal: AbortSignal.abort() })).toMatchObject({ ok: false, status: 0 });
        expect(remoted.streams).toHaveLength(1);
    });
});

describe("the host-audio routes over the broker", () => {
    const routesOver = (audit: AuditEvent[] = []) => {
        const broker = createAudioBroker({
            devices: async () => ["rog"],
            refusal: () => undefined,
            cardHears: async () => ({ hearOutput: true, hearMic: false }),
            listed: async () => undefined,
            hold: () => ({ up: async () => "rog", release: () => undefined }),
            remoted: () => remotedAudio(remoted.socket),
            decoder: opusPcmDecoder,
            audit: (event) => audit.push(event),
            logger: { info: () => undefined },
        });
        const audioPulse = unstubbed<AudioPulse>("audioPulse", { status: () => ({ running: false, sources: [] }) });
        return { broker, app: serveRawRoutes(new Hono<AppEnv>(), audioRawRoutes({ audio: broker, audioPulse })) };
    };

    test("a WAV carries the computer's tone decoded, and hanging up closes the computer's stream at once", async () => {
        // 20 ms Opus packets of a 440 Hz tone at 48 kHz, as remoted's encoder would send them.
        const tone = Float32Array.from({ length: 48_000 }, (_unused, index) => 0.4 * Math.sin((2 * Math.PI * 440 * index) / 48_000));
        remoted.handle = playing(DEVICE_AUDIO_CONTENT_TYPE, HELLO, opusPackets(opusEncoder()(tone, 48_000).frame), 20);
        const audit: AuditEvent[] = [];
        const { app, broker } = routesOver(audit);
        const response = await app.request("/audio/stream?source=rog:output&rate=16000&channels=1&format=wav");
        expect([response.status, response.headers.get("content-type")]).toEqual([200, "audio/wav"]);
        const reader = response.body?.getReader();
        let wav = Buffer.alloc(0);
        // The header and 300 ms of 16-bit samples.
        while (wav.length < 44 + 16_000 * 0.3 * 2) {
            const { value } = (await reader?.read()) ?? {};
            wav = Buffer.concat([wav, value ?? new Uint8Array()]);
        }
        await reader?.cancel();
        await waitFor(() => expect(remoted.streams[0]?.closed).toBe(true));
        expect(broker.streams()).toEqual([]);
        const samples = Array.from({ length: Math.floor((wav.length - 44) / 2) }, (_unused, index) => wav.readInt16LE(44 + index * 2));
        // The tone at 0.4 of full scale is an RMS of about 9000.
        expect(Math.sqrt(samples.reduce((sum, sample) => sum + sample * sample, 0) / samples.length)).toBeGreaterThan(5_000);
        expect(audit.map((event) => event.action)).toEqual(["device.audio.stream.open", "device.audio.stream.close"]);
    });

    test("a source whose switch is off answers 403 in the card's words, and nothing is asked of the computer", async () => {
        const { app } = routesOver();
        const response = await app.request("/audio/stream?source=rog:mic");
        expect([response.status, await response.json()]).toEqual([403, { error: `Turn on "Hear its microphone" on rog's card to let this sandbox hear it.` }]);
        expect(remoted.streams).toEqual([]);
        expect(AudioSourcesSchema.parse(await (await app.request("/audio/sources")).json()).sources.map((source) => source.ref)).toEqual(["rog:output", "rog:mic"]);
    });
});
