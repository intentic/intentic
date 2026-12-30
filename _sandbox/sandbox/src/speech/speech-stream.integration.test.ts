import { once } from "node:events";
import { createAdaptorServer, type WebSocketServerLike } from "@hono/node-server";
import { unstubbed } from "@intentic/testing";
import { waitFor } from "@intentic/testing/bun";
import { type SpeechClientMessage, type SpeechServerMessage, SpeechServerMessageSchema, type SpeechStatus } from "@intentic/sandbox-contract/schemas/speech";
import { Hono } from "hono";
import { WebSocket, WebSocketServer } from "ws";
import { z } from "zod";
import type { Services } from "../composition.js";
import { createLogger } from "../logger.js";
import { createPerfTracker } from "../system/resources/perf.js";
import { testConfig } from "../env.config.testing.js";
import { createSpeechStreamRoute } from "./speech.routes.js";
import type { Speech } from "@intentic/speech/transcribe";
import { opusEncoder } from "@intentic/speech/opus";
import { opusPackets } from "@intentic/sandbox-contract/schemas/voice";

/* The composer's live dictation wire over a real socket, with the models faked: a phrase streams in as s16le frames
   between `begin` and `end`, running guesses come back while it is spoken, one final per ended phrase comes back in
   order, trimmed to what the composer kept, and the model's readiness is pushed as it moves. */

const READY: SpeechStatus = { provisioned: true, model: "ready", engine: "parakeet", loaded: true };

interface Heard {
    readonly samples: number;
    readonly locale: string | undefined;
    // The names it was listening for, on a wake listener's stream.
    readonly names?: readonly string[];
}

// A model that hears a phrase as how many samples it had, so a test can read what reached it off the text.
const fakeSpeech = (options: { readonly guessable?: boolean; readonly delayMs?: (samples: number) => number } = {}) => {
    const heard: Heard[] = [];
    const prepared: string[] = [];
    // The locales whose model is held loaded now.
    const kept = new Set<string | undefined>();
    const listeners = new Set<() => void>();
    let status = READY;
    const speech: Speech = {
        status: async () => status,
        prepare: async (_locale, why) => {
            prepared.push(why);
            return status;
        },
        transcribe: async () => "",
        hear: async (samples, locale, names = []) => {
            heard.push({ samples: samples.length, locale, ...(names.length === 0 ? {} : { names }) });
            await new Promise((resolve) => setTimeout(resolve, options.delayMs?.(samples.length) ?? 0));
            return `heard ${samples.length}`;
        },
        guessable: () => options.guessable ?? false,
        keep: (locale) => {
            kept.add(locale);
            return () => kept.delete(locale);
        },
        subscribe: (listener) => {
            listeners.add(listener);
            return () => listeners.delete(listener);
        },
        background: unstubbed("speech.background", {}),
        models: async () => [],
        removeModel: async () => "unknown",
        close: () => {},
    };
    const move = (next: SpeechStatus): void => {
        status = next;
        for (const listener of listeners) {
            listener();
        }
    };
    return { speech, heard, prepared, kept, move };
};

const opened: (() => void)[] = [];

afterEach(() => {
    for (const close of opened.splice(0)) {
        close();
    }
});

const stand = async (speech: Speech, query = "lang=pl-PL", over: Partial<Parameters<typeof createSpeechStreamRoute>[0]> = {}) => {
    const services = unstubbed<Parameters<typeof createSpeechStreamRoute>[0]>("services", {
        speech,
        dictation: unstubbed<Services["dictation"]>("dictation", {}),
        // No auth: the loopback daemon, which takes no ticket.
        auth: undefined,
        wsTickets: unstubbed<Services["wsTickets"]>("wsTickets", {}),
        logger: createLogger(testConfig),
        perf: createPerfTracker(createLogger(testConfig)),
        ...over,
    });
    const app = new Hono().get("/speech/stream", createSpeechStreamRoute(services));
    // SAFETY: ws's own server is the one hono's adapter is written against (desktop-view.integration.test.ts says why).
    const sockets = new WebSocketServer({ noServer: true }) as WebSocketServerLike;
    const server = createAdaptorServer({ fetch: app.fetch, websocket: { server: sockets } });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const { port } = z.object({ port: z.number() }).parse(server.address());
    const said: SpeechServerMessage[] = [];
    const socket = new WebSocket(`ws://127.0.0.1:${port}/speech/stream?${query}`);
    opened.push(() => {
        socket.close();
        server.close();
    });
    socket.on("message", (data) => said.push(SpeechServerMessageSchema.parse(JSON.parse(String(data)))));
    await once(socket, "open");
    const send = (message: SpeechClientMessage): void => socket.send(JSON.stringify(message));
    return {
        socket,
        said,
        send,
        // A whole phrase: its frames between `begin` and `end`.
        phrase: (id: number, frames: readonly Uint8Array[], keep: number): void => {
            send({ type: "begin", id });
            for (const frame of frames) {
                socket.send(frame);
            }
            send({ type: "end", id, keep });
        },
    };
};

// `samples` of 16 kHz s16le audio, one frame.
const frame = (samples: number): Buffer => Buffer.alloc(samples * 2, 1);

const finals = (said: SpeechServerMessage[]) => said.flatMap((message) => (message.type === "final" ? [{ id: message.id, text: message.text }] : []));

test("opening the stream loads the model as a press, however short memory is, and its readiness is pushed as it moves", async () => {
    const fake = fakeSpeech();
    const { said } = await stand(fake.speech);
    await waitFor(() => expect(said).toEqual([{ type: "status", status: READY }]));
    expect(fake.prepared).toEqual(["press"]);
    const downloading: SpeechStatus = { provisioned: true, model: "downloading", engine: "parakeet", received: 5, total: 10 };
    fake.move(downloading);
    await waitFor(() => expect(said.at(-1)).toEqual({ type: "status", status: downloading }));
});

test("each ended phrase comes back once, in order, heard as far as the composer kept it, in the socket's language", async () => {
    // The second is quicker to hear than the first; it still comes back second.
    const fake = fakeSpeech({ delayMs: (samples) => (samples > 10_000 ? 50 : 0) });
    const wire = await stand(fake.speech);
    wire.phrase(1, [frame(8_000), frame(8_000)], 12_000);
    wire.send({ type: "begin", id: 9 });
    wire.socket.send(frame(4_000));
    wire.send({ type: "drop", id: 9 });
    wire.phrase(2, [frame(4_000)], 4_000);
    await waitFor(() =>
        expect(finals(wire.said)).toEqual([
            { id: 1, text: "heard 12000" },
            { id: 2, text: "heard 4000" },
        ]),
    );
    expect(fake.heard).toEqual([
        { samples: 12_000, locale: "pl-PL" },
        { samples: 4_000, locale: "pl-PL" },
    ]);
});

test("a phrase streamed as Opus packets is heard as the samples they decode to, trimmed to what the composer kept", async () => {
    const wire = await stand(fakeSpeech().speech, "lang=pl-PL&codec=opus");
    const speech = Float32Array.from({ length: 16_000 }, (_, index) => 0.3 * Math.sin((2 * Math.PI * 200 * index) / 16_000));
    const packets = opusPackets(opusEncoder()(speech, 16_000).frame);
    wire.phrase(1, packets, 15_000);
    // Every packet reached the phrase whole: 50 of 320 samples.
    wire.phrase(2, packets, 20_000);
    await waitFor(() =>
        expect(finals(wire.said)).toEqual([
            { id: 1, text: "heard 15000" },
            { id: 2, text: "heard 16000" },
        ]),
    );
});

// A guess is asked for as its speech arrives, so by the time the phrase's final is back every guess it earned was asked.
test.each([
    ["a model that cannot spare it", { guessable: false }, "lang=pl-PL", 32_000],
    ["a socket that asked for none", { guessable: true }, "lang=pl-PL&guesses=0", 32_000],
    ["under 1.2 s of speech, too little to tell the language by", { guessable: true }, "lang=pl-PL", 16_000],
])("no guess is made for %s", async (_name, options, query, samples) => {
    const fake = fakeSpeech(options);
    const wire = await stand(fake.speech, query);
    wire.phrase(1, [frame(samples)], samples);
    await waitFor(() => expect(finals(wire.said)).toHaveLength(1));
    expect(fake.heard).toHaveLength(1);
});

test("a phrase still being spoken is guessed at whole, again with each new stretch of speech", async () => {
    const wire = await stand(fakeSpeech({ guessable: true }).speech);
    wire.send({ type: "begin", id: 7 });
    wire.socket.send(frame(24_000));
    await waitFor(() => expect(wire.said).toContainEqual({ type: "partial", id: 7, text: "heard 24000" }));
    wire.socket.send(frame(8_000));
    await waitFor(() => expect(wire.said).toContainEqual({ type: "partial", id: 7, text: "heard 32000" }));
});

// Its model is held for as long as it listens, which no press or idle spell does; its first guess comes before a dictated
// phrase's would; and every phrase is heard with the names in mind.
test("a microphone waiting for names keeps the model loaded while its socket is open, and is guessed at sooner, every name in mind", async () => {
    const fake = fakeSpeech({ guessable: true });
    const wire = await stand(fake.speech, "lang=pl-PL&for=wake&word=Teni&word=Max");
    await waitFor(() => expect(wire.said).toEqual([{ type: "status", status: READY }]));
    expect([fake.prepared, [...fake.kept]]).toEqual([[], ["pl-PL"]]);
    wire.send({ type: "begin", id: 1 });
    wire.socket.send(frame(15_000));
    await waitFor(() => expect(wire.said).toContainEqual({ type: "partial", id: 1, text: "heard 15000" }));
    wire.send({ type: "end", id: 1, keep: 14_000 });
    await waitFor(() => expect(finals(wire.said)).toEqual([{ id: 1, text: "heard 14000" }]));
    expect(fake.heard).toEqual([
        { samples: 15_000, locale: "pl-PL", names: ["Teni", "Max"] },
        { samples: 14_000, locale: "pl-PL", names: ["Teni", "Max"] },
    ]);
    wire.socket.close();
    await waitFor(() => expect([...fake.kept]).toEqual([]));
});

test("a name no reader could have set is listened for as any other word is, and so is one past the most there are", async () => {
    const fake = fakeSpeech();
    const words = ["Teni :9/x", "Max", "Kira", "Ola", "Jarvis", "Leon"].map((word) => `word=${encodeURIComponent(word)}`).join("&");
    const wire = await stand(fake.speech, `lang=pl-PL&for=wake&${words}`);
    wire.phrase(1, [frame(8_000)], 8_000);
    await waitFor(() => expect(finals(wire.said)).toHaveLength(1));
    expect(fake.heard).toEqual([{ samples: 8_000, locale: "pl-PL", names: ["Max", "Kira", "Ola", "Jarvis"] }]);
});

test("a ping is answered, so a socket whose other end is gone is found out while nobody speaks", async () => {
    const wire = await stand(fakeSpeech().speech);
    wire.send({ type: "ping" });
    await waitFor(() => expect(wire.said).toContainEqual({ type: "pong" }));
});

// The owner's connection hears a phrase only on a stream that says it goes into a message; `stand`'s own dictation throws
// when asked, so every other test here also shows that a stream which does not say so never asks it.
test("a phrase dictated into a message is the connection's to hear, and this sandbox's where it leaves one", async () => {
    const fake = fakeSpeech();
    const away: Heard[] = [];
    const dictation = unstubbed<Services["dictation"]>("dictation", {
        hear: async (samples, locale) => {
            away.push({ samples: samples.length, locale });
            return away.length === 1 ? "heard elsewhere" : undefined;
        },
    });
    const wire = await stand(fake.speech, "lang=pl-PL&for=message", { dictation });
    wire.phrase(1, [frame(8_000)], 8_000);
    wire.phrase(2, [frame(8_000)], 8_000);
    await waitFor(() =>
        expect(finals(wire.said)).toEqual([
            { id: 1, text: "heard elsewhere" },
            { id: 2, text: "heard 8000" },
        ]),
    );
    expect(away).toHaveLength(2);
    expect(fake.heard).toEqual([{ samples: 8_000, locale: "pl-PL" }]);
});

test("a caller refused at the door is heard no further, though its socket is still closing", async () => {
    const fake = fakeSpeech();
    const wire = await stand(fake.speech, "lang=pl-PL", {
        auth: unstubbed<NonNullable<Services["auth"]>>("auth", {}),
        wsTickets: unstubbed<Services["wsTickets"]>("wsTickets", { redeem: () => undefined }),
    });
    const closed = once(wire.socket, "close");
    wire.phrase(1, [frame(8_000)], 8_000);
    expect((await closed)[0]).toBe(1008);
    expect(fake.heard).toEqual([]);
});
