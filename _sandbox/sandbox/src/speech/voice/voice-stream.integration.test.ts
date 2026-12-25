import { once } from "node:events";
import { createAdaptorServer, type WebSocketServerLike } from "@hono/node-server";
import { unstubbed } from "@intentic/testing";
import { waitFor } from "@intentic/testing/bun";
import { opusPackets, type VoiceServerMessage, VoiceServerMessageSchema } from "@intentic/sandbox-contract/schemas/voice";
import { opusDecoder } from "@intentic/speech/opus";
import { Hono } from "hono";
import { WebSocket, WebSocketServer } from "ws";
import { z } from "zod";
import type { Services } from "../../composition.js";
import { createLogger } from "../../logger.js";
import { testConfig } from "../../env.config.testing.js";
import type { VoiceChunk } from "@intentic/speech/voice/cloud-voices";
import { createVoiceStreamRoute } from "./voice.routes.js";
import type { SpeakEvents, SpeakRequest, Voice } from "@intentic/speech/voice/voice";

/* The editor's player wire over a real socket, with the voice faked: each utterance's words and audio come back in
   order, a header before each binary frame, then `done`; a stop ends one mid-way and the next is still said. */

// A voice that says each sentence as a chunk of as many samples as it has characters, slowly enough to be stopped.
interface FakeVoice {
    readonly voice: Voice;
    readonly asked: SpeakRequest[];
}

const fakeVoice = (): FakeVoice => {
    const asked: SpeakRequest[] = [];
    const voice: Voice = {
        voices: async () => ({ voices: [], defaults: {}, provisioned: true }),
        async *speak(request: SpeakRequest, signal: AbortSignal, events?: SpeakEvents): AsyncGenerator<VoiceChunk> {
            asked.push(request);
            events?.spoken?.({ text: request.text, lang: "en", voice: "kokoro/af_heart" });
            for (const sentence of request.text.split(". ")) {
                if (signal.aborted) {
                    return;
                }
                await new Promise((resolve) => setTimeout(resolve, 20));
                yield { samples: new Float32Array(sentence.length).fill(0.5), sampleRate: 24_000 };
            }
        },
        models: async () => [],
        removeModel: async () => "unknown",
        close: () => {},
    };
    return { voice, asked };
};

// ws hands a binary frame over as one Buffer, a list of them, or an ArrayBuffer, by its `binaryType`.
const byteLengthOf = (data: Buffer | ArrayBuffer | Buffer[]): number =>
    Array.isArray(data) ? data.reduce((total, part) => total + part.byteLength, 0) : data.byteLength;

type Heard = VoiceServerMessage | { readonly type: "bytes"; readonly length: number };

const opened: (() => void)[] = [];

afterEach(() => {
    for (const close of opened.splice(0)) {
        close();
    }
});

const stand = async (voice: Voice, query = "", over: Partial<Parameters<typeof createVoiceStreamRoute>[0]> = {}) => {
    const services = unstubbed<Parameters<typeof createVoiceStreamRoute>[0]>("services", {
        voice,
        // No auth: the loopback daemon, which takes no ticket.
        auth: undefined,
        wsTickets: unstubbed<Services["wsTickets"]>("wsTickets", {}),
        logger: createLogger(testConfig),
        ...over,
    });
    const app = new Hono().get("/speech/say", createVoiceStreamRoute(services));
    // SAFETY: ws's own server is the one hono's adapter is written against (desktop-view.integration.test.ts says why).
    const sockets = new WebSocketServer({ noServer: true }) as WebSocketServerLike;
    const server = createAdaptorServer({ fetch: app.fetch, websocket: { server: sockets } });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const { port } = z.object({ port: z.number() }).parse(server.address());
    const heard: Heard[] = [];
    const frames: Uint8Array[] = [];
    const socket = new WebSocket(`ws://127.0.0.1:${port}/speech/say${query}`);
    socket.on("message", (data, binary) => {
        // A binary frame is the audio a header announced; its length is checked here, and its bytes kept to decode.
        heard.push(binary ? { type: "bytes", length: byteLengthOf(data) } : VoiceServerMessageSchema.parse(JSON.parse(String(data))));
        if (binary) {
            frames.push(data instanceof ArrayBuffer ? new Uint8Array(data) : new Uint8Array(Buffer.concat(Array.isArray(data) ? data : [data])));
        }
    });
    opened.push(() => {
        socket.close();
        server.close();
    });
    await once(socket, "open");
    return { socket, heard, frames, send: (message: unknown): void => socket.send(JSON.stringify(message)) };
};

test("an utterance comes back as its words, a header before each frame of audio, then done", async () => {
    const fake = fakeVoice();
    const wire = await stand(fake.voice);
    wire.send({ type: "say", id: 1, text: "Hello there. All done", as: "reply", asked: "Fix it", conversationId: "c-9" });
    await waitFor(() => expect(wire.heard.at(-1)).toEqual({ type: "done", id: 1 }));
    expect(wire.heard).toEqual([
        { type: "spoken", id: 1, text: "Hello there. All done", lang: "en", voice: "kokoro/af_heart" },
        { type: "audio", id: 1, sampleRate: 24_000, samples: 11 },
        { type: "bytes", length: 22 },
        { type: "audio", id: 1, sampleRate: 24_000, samples: 8 },
        { type: "bytes", length: 16 },
        { type: "done", id: 1 },
    ]);
    expect(fake.asked[0]).toMatchObject({ as: "reply", asked: "Fix it", conversationId: "c-9" });
});

// A cloud voice's network chunks are shorter than whole 20 ms packets, and no part of one may be padded or lost.
test("a socket opened with codec=opus hears the same duration as Opus packets, at a fraction of the PCM", async () => {
    const voice: Voice = {
        ...fakeVoice().voice,
        async *speak() {
            const samples = Float32Array.from({ length: 4_800 }, (_, index) => 0.4 * Math.sin((2 * Math.PI * 180 * index) / 24_000));
            for (let at = 0; at < samples.length; at += 1_024) {
                yield { samples: samples.subarray(at, at + 1_024), sampleRate: 24_000 };
            }
        },
    };
    const wire = await stand(voice, "?codec=opus");
    wire.send({ type: "say", id: 5, text: "Hello" });
    await waitFor(() => expect(wire.heard.at(-1)).toEqual({ type: "done", id: 5 }));
    expect(wire.heard[0]).toMatchObject({ type: "audio", id: 5, sampleRate: 24_000, codec: "opus" });
    const decode = opusDecoder(24_000);
    const samples = wire.frames.flatMap((frame) => opusPackets(frame)).reduce((total, packet) => total + decode(packet).length, 0);
    expect(samples).toBe(4_800);
    expect(wire.frames.reduce((total, frame) => total + frame.byteLength, 0)).toBeLessThan((4_800 * 2) / 4);
});

test("a stop ends its utterance without a done, and the next is still said", async () => {
    const wire = await stand(fakeVoice().voice);
    wire.send({ type: "say", id: 1, text: Array.from({ length: 200 }, (_, index) => `Sentence ${index}`).join(". ") });
    await waitFor(() => expect(wire.heard.some((message) => message.type === "audio")).toBe(true));
    wire.send({ type: "stop", id: 1 });
    wire.send({ type: "say", id: 2, text: "Next" });
    await waitFor(() => expect(wire.heard.at(-1)).toEqual({ type: "done", id: 2 }));
    expect(wire.heard).not.toContainEqual({ type: "done", id: 1 });
});

test("a message the protocol does not know is answered with an error, and the socket stays up", async () => {
    const wire = await stand(fakeVoice().voice);
    wire.send({ type: "sing", id: 1 });
    wire.send({ type: "say", id: 2, text: "Still here" });
    await waitFor(() => expect(wire.heard.at(-1)).toEqual({ type: "done", id: 2 }));
    expect(wire.heard[0]?.type).toBe("error");
});

test("a caller refused at the door is spoken to no further, though its socket is still closing", async () => {
    const fake = fakeVoice();
    const wire = await stand(fake.voice, "", {
        auth: unstubbed<NonNullable<Services["auth"]>>("auth", {}),
        wsTickets: unstubbed<Services["wsTickets"]>("wsTickets", { redeem: () => undefined }),
    });
    const closed = once(wire.socket, "close");
    wire.send({ type: "say", id: 1, text: "At the owner's cost" });
    expect((await closed)[0]).toBe(1008);
    expect(fake.asked).toEqual([]);
});
