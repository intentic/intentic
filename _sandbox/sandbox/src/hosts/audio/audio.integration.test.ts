import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEVICE_AUDIO_CONTENT_TYPE, DEVICE_AUDIO_TEST_VECTOR } from "@intentic/sandbox-contract/schemas/device-audio";
import { opusPackets } from "@intentic/sandbox-contract/schemas/voice";
import { opusEncoder, opusPcmDecoder } from "@intentic/speech/opus";
import { unstubbed } from "@intentic/testing";
import { waitFor } from "@intentic/testing/bun";
import { requires } from "@intentic/testing/requires";
import { Hono } from "hono";
import { z } from "zod";
import { AudioSourcesSchema } from "@intentic/sandbox-contract/schemas/audio";
import type { AuditEvent } from "@intentic/sandbox-contract/schemas/audit";
import type { AppEnv } from "../../app-env.js";
import { serveRawRoutes } from "../../http/raw-route-server.js";
import { createAudioBroker } from "./audio-broker.js";
import type { AudioPulse } from "./pulse/audio-pulse.js";
import { audioRawRoutes } from "./audio.routes.js";
import type { DeviceAudioFrame } from "./device-audio-frames.js";
import { audioFrame, helloFrame, monoAt, testVectorBytes, tickFrame } from "./device-audio-frames.testing.js";
import { remotedAudio } from "./remoted-audio.js";

/* The whole daemon side of a computer's sound against a fake remoted on a real Unix socket, the way netd serves the
   device's: the client reading frames off the socket however they arrive, the broker decoding real Opus, the routes
   writing WAV and Ogg that ffmpeg reads back, and the computer's stream closed the moment the last reader goes. */

const ffmpeg = requires(existsSync("/usr/bin/ffmpeg") && existsSync("/usr/bin/ffprobe"), "ffmpeg and ffprobe", {
    absentOnCi: "no CI job that runs the daemon's suites installs the browser pack; the sandbox image carries it",
});

// What ffprobe says of a file's streams, the fields read.
const ProbedSchema = z.object({ streams: z.array(z.object({ codec_name: z.string(), channels: z.number(), sample_rate: z.string() })) });

type Handler = (request: IncomingMessage, response: ServerResponse) => void;

interface FakeRemoted {
    readonly socket: string;
    // Each stream request remoted saw, and whether its connection has closed.
    readonly streams: { readonly url: string; closed: boolean }[];
    handle: Handler;
}

let dir = "";
let server: Server | undefined;
let remoted: FakeRemoted;

beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "audio-remoted-"));
    const socket = join(dir, "rog.sock");
    remoted = { socket, streams: [], handle: (_request, response) => response.writeHead(404).end() };
    server = createServer((request, response) => {
        if (request.url?.startsWith("/audio/stream") === true) {
            const seen = { url: request.url, closed: false };
            remoted.streams.push(seen);
            request.socket.on("close", () => {
                seen.closed = true;
            });
        }
        remoted.handle(request, response);
    });
    await new Promise<void>((resolve) => server?.listen(socket, resolve));
});

afterEach(async () => {
    server?.closeAllConnections();
    await new Promise<void>((resolve) => server?.close(() => resolve()));
    await rm(dir, { recursive: true, force: true });
});


// 20 ms Opus packets of a 440 Hz tone at 48 kHz, as remoted's encoder would send them.
const tonePackets = (seconds: number): Uint8Array[] => {
    const samples = Float32Array.from({ length: 48_000 * seconds }, (_unused, index) => 0.4 * Math.sin((2 * Math.PI * 440 * index) / 48_000));
    return opusPackets(opusEncoder()(samples, 48_000).frame);
};

// remoted streaming the tone in real time: a hello, then a packet every 20 ms, ticks never needed while it plays.
const streamingTone = (packets: readonly Uint8Array[]): Handler => (_request, response) => {
    response.writeHead(200, { "content-type": DEVICE_AUDIO_CONTENT_TYPE });
    response.write(helloFrame(DEVICE_AUDIO_TEST_VECTOR.hello));
    let seq = 0;
    const timer = setInterval(() => {
        const packet = packets[seq % packets.length];
        if (packet === undefined || response.destroyed) {
            clearInterval(timer);
            return;
        }
        response.write(audioFrame(seq, monoAt(seq * 20), packet));
        seq += 1;
    }, 20);
    response.on("close", () => clearInterval(timer));
};

describe("the client on the device's socket", () => {
    test("reads the listing, and the contract's vector however the socket splits it", async () => {
        const bytes = testVectorBytes();
        remoted.handle = (request, response) => {
            if (request.url === "/audio/sources") {
                response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ sources: [{ id: "mic", kind: "mic", label: "Mic", available: true, granted: true, listeners: 0 }] }));
                return;
            }
            response.writeHead(200, { "content-type": DEVICE_AUDIO_CONTENT_TYPE });
            // Three bytes at a time, as a slow uplink might.
            let at = 0;
            const timer = setInterval(() => {
                response.write(bytes.subarray(at, at + 3));
                at += 3;
                if (at >= bytes.length) {
                    clearInterval(timer);
                    response.end();
                }
            }, 1);
        };
        const client = remotedAudio(remoted.socket);
        expect(await client.sources()).toEqual([{ id: "mic", kind: "mic", label: "Mic", available: true, granted: true, listeners: 0 }]);
        const opened = await client.stream({ source: "output", channels: 1, signal: new AbortController().signal });
        const frames: DeviceAudioFrame[] = [];
        if (opened.ok) {
            for await (const frame of opened.frames) {
                frames.push(frame);
            }
        }
        expect(remoted.streams.map((stream) => stream.url)).toEqual(["/audio/stream?source=output&channels=1"]);
        expect(frames.map((frame) => frame.type)).toEqual(["hello", "audio", "tick", "end"]);
        expect(frames.at(-1)).toEqual({ type: "end", reason: "revoked" });
    });

    test("a refusal names its switch, a body cut short is lost, and a stream that goes quiet is cut", async () => {
        remoted.handle = (request, response) => {
            if (request.url?.includes("mic") === true) {
                response.writeHead(403, { "content-type": "application/json" }).end(JSON.stringify({ error: "hearMic is off", switch: "hearMic" }));
                return;
            }
            response.writeHead(200, { "content-type": DEVICE_AUDIO_CONTENT_TYPE });
            response.write(helloFrame(DEVICE_AUDIO_TEST_VECTOR.hello));
            if (request.url?.includes("app") === true) {
                response.write(tickFrame(1n));
                setTimeout(() => response.destroy(), 20);
            }
            // Otherwise: nothing more, not even a tick.
        };
        const client = remotedAudio(remoted.socket, { stallMs: 300 });
        const signal = new AbortController().signal;
        expect(await client.stream({ source: "mic", signal })).toEqual({ ok: false, status: 403, error: "hearMic is off", switch: "hearMic" });
        const types = async (source: string): Promise<unknown[]> => {
            const opened = await client.stream({ source, signal });
            const read: unknown[] = [];
            if (opened.ok) {
                for await (const frame of opened.frames) {
                    read.push(frame.type === "end" ? frame : frame.type);
                }
            }
            return read;
        };
        expect(await types("app:4120")).toEqual(["hello", "tick", { type: "end", reason: "lost", cut: true }]);
        // remoted sent the hello and then nothing, not even a tick: the watchdog cut it, and the request with it.
        expect(await types("output")).toEqual(["hello", { type: "end", reason: "lost", cut: true }]);
        await waitFor(() => expect(remoted.streams.filter((stream) => !stream.closed).map((stream) => stream.url)).toEqual([]), { timeout: 3_000 });
    });
});

describe("the broker and the host-audio routes over it", () => {
    const routesOver = (audit: AuditEvent[]) => {
        const broker = createAudioBroker({
            devices: async () => ["rog"],
            refusal: () => undefined,
            cardHears: async () => ({ hearOutput: true, hearMic: false }),
            listed: async () => remotedAudio(remoted.socket).sources(),
            hold: () => ({ up: async () => "rog", release: () => undefined }),
            remoted: () => remotedAudio(remoted.socket),
            decoder: opusPcmDecoder,
            audit: (event) => audit.push(event),
            logger: { info: () => undefined },
        });
        const audioPulse = unstubbed<AudioPulse>("audioPulse", { status: () => ({ running: false, sources: [] }) });
        return { broker, app: serveRawRoutes(new Hono<AppEnv>(), audioRawRoutes({ audio: broker, audioPulse })) };
    };

    // About `ms` of a body, then the caller hangs up.
    const readFor = async (response: Response, ms: number): Promise<Buffer> => {
        const body = response.body;
        if (body === null) {
            return Buffer.alloc(0);
        }
        const reader = body.getReader();
        const chunks: Uint8Array[] = [];
        const deadline = Date.now() + ms;
        for (let read = await reader.read(); !read.done; read = await reader.read()) {
            chunks.push(read.value);
            if (Date.now() >= deadline) {
                break;
            }
        }
        await reader.cancel();
        return Buffer.concat(chunks);
    };

    test.skipIf(!ffmpeg.runs)(ffmpeg.title("a WAV of the computer's tone decodes, and hanging up closes the computer's stream at once"), async () => {
        remoted.handle = streamingTone(tonePackets(1));
        const audit: AuditEvent[] = [];
        const { app, broker } = routesOver(audit);
        const response = await app.request("/audio/stream?source=rog:output&rate=16000&channels=1&format=wav");
        expect([response.status, response.headers.get("content-type")]).toEqual([200, "audio/wav"]);
        const wav = await readFor(response, 600);
        await waitFor(() => expect(remoted.streams[0]?.closed).toBe(true));
        expect(broker.streams()).toEqual([]);
        const path = join(dir, "tone.wav");
        await writeFile(path, wav);
        const pcm = execFileSync("ffmpeg", ["-v", "error", "-i", path, "-f", "s16le", "-ac", "1", "-ar", "16000", "-"]);
        const samples = new Int16Array(pcm.buffer, pcm.byteOffset, Math.floor(pcm.byteLength / 2));
        const rms = Math.sqrt(samples.reduce((sum, sample) => sum + sample * sample, 0) / Math.max(1, samples.length));
        // Several hundred ms of the tone, at 0.4 of full scale: an RMS of about 9000, far from silence.
        expect(samples.length).toBeGreaterThan(16_000 * 0.3);
        expect(rms).toBeGreaterThan(5_000);
        expect(audit.map((event) => event.action)).toEqual(["device.audio.stream.open", "device.audio.stream.close"]);
    });

    test.skipIf(!ffmpeg.runs)(ffmpeg.title("Ogg carries the computer's packets as Opus that ffprobe reads, at 48 kHz"), async () => {
        remoted.handle = streamingTone(tonePackets(1));
        const { app } = routesOver([]);
        const response = await app.request("/audio/stream?source=rog:output&format=ogg");
        const ogg = await readFor(response, 700);
        const path = join(dir, "tone.ogg");
        await writeFile(path, ogg);
        const probed = ProbedSchema.parse(JSON.parse(execFileSync("ffprobe", ["-v", "error", "-show_streams", "-of", "json", path]).toString()));        expect(probed.streams.map(({ codec_name, channels, sample_rate }) => ({ codec_name, channels, sample_rate }))).toEqual([{ codec_name: "opus", channels: 1, sample_rate: "48000" }]);
    });

    test("a source whose switch is off answers 403 in the card's words, and nothing is asked of the computer", async () => {
        const { app } = routesOver([]);
        const response = await app.request("/audio/stream?source=rog:mic");
        expect(response.status).toBe(403);
        expect(await response.json()).toEqual({ error: `Turn on "Hear its microphone" on rog's card to let this sandbox hear it.` });
        expect(remoted.streams).toEqual([]);
        const listed = await app.request("/audio/sources");
        expect(AudioSourcesSchema.parse(await listed.json()).sources.map((source) => source.ref)).toEqual(["rog:output", "rog:mic"]);
    });
});
