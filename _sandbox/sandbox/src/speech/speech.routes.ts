import { upgradeWebSocket } from "@hono/node-server";
import { sleep } from "@intentic/base/async";
import { errorMessage } from "@intentic/base/errors";
import { binaryFrame } from "@intentic/base/ws-tcp-pump";
import { speechContract } from "@intentic/sandbox-contract/contracts/speech.contract";
import { MAX_SPEECH_SAMPLES, SpeechClientMessageSchema, type SpeechServerMessage, WAKE_WORDS_MAX, WakeWordSchema } from "@intentic/sandbox-contract/schemas/speech";
import { implement, ORPCError } from "@orpc/server";
import type { OrpcContext } from "../app-env.js";
import type { Services } from "../composition.js";
import { redeemTicket } from "../auth/tokens/ws-tickets.js";
import { readBoundedBytes } from "../http/bounded-body.js";
import { defineRawRoutes, type RawRouteTable } from "../http/raw-route-server.js";
import { MAX_UTTERANCE_WAV_BYTES, type Speech, SpeechModelNotReadyError, SpeechUnprovisionedError } from "@intentic/speech/transcribe";
import { pcm16Samples, SPEECH_SAMPLE_RATE, WavFormatError, wavSamples } from "@intentic/speech/wav";
import { opusAvailable, opusDecoder } from "@intentic/speech/opus";
import { parseJsonOr } from "@intentic/base/json";

// Audio in, words out: the audio off oRPC, since it doesn't fit its JSON contract, and what stands around it on it.
// - `GET /speech/status?lang=` says where the locale's model stands; asking while it is absent starts fetching it.
// - `POST /speech/prepare?lang=` fetches and loads it in the background, so the first phrase does not wait on a load. It
//   is a guess (the composer's hover over the mic), so while memory is short it loads nothing and answers where the model
//   stands: no head start, and the press loads it.
// - `POST /speech/transcribe?lang=` takes one WAV utterance (16 kHz mono s16le) and answers its text, empty for
//   silence; 501 means no runtime for this machine, 409 that the model is still on its way, unless `wait=1` asked to
//   wait it out. Discord's calls and an older composer use it.
// - `GET /speech/stream?lang=` is the composer's live wire (schemas/speech.ts): phrases stream in as they are spoken,
//   running guesses and finals stream back, and the model's readiness with them. `for=message` says what is said goes into
//   a message, whose finished phrases may be heard on a connection the owner chose (endpoints/connected/dictation.ts); nothing else says it,
//   so a wake listener's sound never leaves. `for=wake&word=` is that listener: the model is kept loaded while its socket
//   is open, and hears the name by ear.
// - `POST /speech/wake` is a device claiming a wake word it heard: the first of one person's devices to claim within a
//   few seconds acts on it, the rest stand down.

export type SpeechRoutesDeps = Pick<Services, "perf" | "speech">;

// How long a device's claim on a wake keeps every other device of the same person off it. Two devices hearing one
// "Leon" claim within a decode of each other (they share this daemon's model, which hears phrases one at a time); a
// second, separate wake from another device comes seconds later at the earliest.
const WAKE_CLAIM_MS = 3000;
// How long a device that is mid-exchange is given to claim a wake another device heard before that one is granted it: a
// decode and a round trip behind, on a busy box.
const WAKE_YIELD_MS = 1500;

interface WakeClaim {
    readonly device: string;
    readonly at: number;
    readonly until: number;
}

/**
 * Who holds the wake each person last claimed, kept in memory: losing it to a restart only lets one more device through
 * once. Keyed by the signed-in member, so two people calling the agent from two rooms never stand each other down; a
 * caller with no person behind it (a token) shares one key.
 *
 * A HOLD IS NOT A DEAF ROOM (2026-12-26). An exchange holds for minutes, and every other device's wake was refused for
 * all of them: somebody who talked to the laptop and walked to the desktop was heard there and told nothing. A holder
 * that heard the wake too claims it as well, so one that has said nothing by `WAKE_YIELD_MS` was out of earshot.
 */
export const createWakeClaims = (now: () => number = Date.now, wait: (ms: number) => Promise<void> = sleep) => {
    const claims = new Map<string, WakeClaim>();
    const heldFrom = (person: string, device: string): WakeClaim | undefined => {
        const held = claims.get(person);
        return held !== undefined && held.device !== device && now() < held.until ? held : undefined;
    };
    return {
        claim: async (person: string, device: string, holdMs = 0): Promise<boolean> => {
            const held = heldFrom(person, device);
            if (held !== undefined) {
                if (now() < held.at + WAKE_CLAIM_MS) {
                    return false;
                }
                await wait(WAKE_YIELD_MS);
                const since = heldFrom(person, device);
                if (since !== undefined && since !== held) {
                    return false;
                }
            }
            const at = now();
            claims.set(person, { device, at, until: at + Math.max(WAKE_CLAIM_MS, holdMs) });
            return true;
        },
    };
};

export const createSpeechRoutes = (services: Pick<Services, "speech" | "voice" | "dictation">) => {
    const wakeClaims = createWakeClaims();
    const i = implement(speechContract).$context<OrpcContext>();
    const listed = async () => ({ models: [...(await services.speech.models()), ...(await services.voice.models())] });
    return {
        status: i.status.handler(({ input }) => services.speech.status(input.lang)),
        prepare: i.prepare.handler(({ input }) => services.speech.prepare(input.query.lang, "guess")),
        voices: i.voices.handler(async () => ({ ...(await services.voice.voices()), ...(await services.dictation.view()) })),
        models: i.models.handler(listed),
        removeModel: i.removeModel.handler(async ({ input }) => {
            // Each keeps its own store: what hears, and what speaks.
            const heard = await services.speech.removeModel(input.model);
            const refused = heard === "unknown" ? await services.voice.removeModel(input.model) : heard;
            switch (refused) {
                case "unknown":
                    throw new ORPCError("NOT_FOUND", { message: `${input.model} is not a speech model this sandbox downloads` });
                case "built-in":
                    throw new ORPCError("CONFLICT", { message: "This model came with the sandbox, so there is no download to delete." });
                case "in-use":
                    throw new ORPCError("CONFLICT", { message: "This model is in use right now: try again once it has finished." });
                case undefined:
                    return await listed();
            }
        }),
        claimWake: i.claimWake.handler(async ({ input, context }) => ({
            granted: await wakeClaims.claim(context.identity?.email.toLowerCase() ?? "", input.device, input.holdMs),
        })),
    };
};

export const createTranscribeRoute = (services: SpeechRoutesDeps): RawRouteTable<"POST /speech/transcribe"> => ({
    "POST /speech/transcribe": async (c) => {
        // Counted as it arrives: a chunked body declares no length, and would otherwise be read whole first.
        const body = await readBoundedBytes(c.req.raw, MAX_UTTERANCE_WAV_BYTES);
        if (body.kind !== "ok") {
            return c.json({ error: "utterance too long" }, 413);
        }
        const wav = Buffer.from(body.value.buffer, body.value.byteOffset, body.value.byteLength);
        if (wav.byteLength === 0) {
            return c.json({ error: "empty audio" }, 400);
        }
        try {
            const locale = c.req.query("lang");
            // `wait=1` is a caller with no person to show a progress bar to (Discord's calls): it would rather wait out
            // a first fetch of the model than be told to come back.
            const text = await services.perf.track("speech.transcribe", { bytes: wav.byteLength }, () =>
                c.req.query("wait") === "1" ? services.speech.hear(wavSamples(wav), locale) : services.speech.transcribe(wav, locale),
            );
            return c.json({ text });
        } catch (error) {
            if (error instanceof SpeechUnprovisionedError) {
                return c.json({ error: error.message }, 501);
            }
            if (error instanceof SpeechModelNotReadyError) {
                return c.json({ error: error.message }, 409);
            }
            if (error instanceof WavFormatError) {
                return c.json({ error: error.message }, 400);
            }
            throw error;
        }
    },
});

// When a running guess is worth making.
interface GuessPace {
    // At most this often, and never sooner than twice the last one took: a phrase heard in 100 ms updates several times a
    // second, and a box under load backs off on its own.
    readonly everyMs: number;
    // Less than this much speech is too little to guess at.
    readonly from: number;
}
// On half a second Parakeet cannot yet tell which language it is hearing, and a Polish phrase flashes up as English words
// before it settles.
const DICTATION_PACE: GuessPace = { everyMs: 400, from: 19_200 };
// A microphone waiting for a name shows no guess that does not call it, so an early wrong one costs nothing on screen,
// and what the person said is up as they say it.
const WAKE_PACE: GuessPace = { everyMs: 250, from: 14_400 };

interface Phrase {
    readonly id: number;
    readonly chunks: Float32Array[];
    length: number;
    // How much of it the last guess heard, when it started, and whether one is out now.
    guessedLength: number;
    guessedAt: number;
    guessing: boolean;
    // The last guess sent, so a pause that changes nothing sends nothing.
    guessed: string;
    // A binary frame as samples: 16 kHz s16le, or on a socket opened with `codec=opus` one 20 ms Opus packet, decoded
    // by this phrase's own decoder (@intentic/speech/opus).
    readonly samplesOf: (frame: Uint8Array) => Float32Array;
}

// What a stream's address asks: its language; `guesses=0`, finals alone, so no decode is spent on a running guess nobody
// reads; `for=message`, dictation into a message; `for=wake&word=`, a microphone waiting for that name, or for each of
// several; and `codec=opus`,
// asked only where the hello named it (voiceCodecs), under which each binary frame is one 20 ms Opus packet for its
// phrase's own decoder rather than 16 kHz s16le.
const streamAsks = (url: string) => {
    const asked = new URL(url).searchParams;
    const opus = asked.get("codec") === "opus" && opusAvailable();
    const wakes = asked.get("for") === "wake";
    return {
        locale: asked.get("lang") ?? undefined,
        guesses: asked.get("guesses") !== "0",
        dictates: asked.get("for") === "message",
        wakes,
        // A name no reader could have set is waited for as any other word is: unaided.
        names: wakes ? asked.getAll("word").flatMap((word) => WakeWordSchema.safeParse(word).data ?? []).slice(0, WAKE_WORDS_MAX) : [],
        samplesOf: (): Phrase["samplesOf"] => (opus ? opusDecoder(SPEECH_SAMPLE_RATE) : pcm16Samples),
    };
};
type StreamAsks = ReturnType<typeof streamAsks>;

// A phrase just begun, its frames read through `samplesOf`.
const begun = (id: number, samplesOf: Phrase["samplesOf"]): Phrase => ({
    id,
    chunks: [],
    length: 0,
    guessedLength: 0,
    guessedAt: 0,
    guessing: false,
    guessed: "",
    samplesOf,
});

const joined = (phrase: Phrase, keep = phrase.length): Float32Array => {
    const out = new Float32Array(Math.min(keep, phrase.length));
    let at = 0;
    for (const chunk of phrase.chunks) {
        if (at >= out.length) {
            break;
        }
        const part = chunk.subarray(0, out.length - at);
        out.set(part, at);
        at += part.length;
    }
    return out;
};

interface PhraseGuesser {
    // Something happened that could make a guess due: speech arrived, or the model came free (a guess or a final done,
    // its status moved).
    readonly consider: () => void;
    readonly stop: () => void;
}

// Running guesses at the phrase still being spoken: only when there is new speech to hear, the model is in memory and
// idle, and the last guess is far enough behind. Each answer is the whole phrase so far, replacing the last. Weighed on
// what could make one due, never on a clock: one too soon after the last waits out the gap on a single timer.
const phraseGuesser = (
    speech: Speech,
    { locale, names, wakes }: StreamAsks,
    spoken: () => Phrase | undefined,
    tell: (message: SpeechServerMessage) => void,
): PhraseGuesser => {
    const pace = wakes ? WAKE_PACE : DICTATION_PACE;
    let lastGuessMs = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let stopped = false;
    const guess = async (current: Phrase): Promise<void> => {
        if (current.length < pace.from || !speech.guessable(locale)) {
            return;
        }
        current.guessing = true;
        current.guessedAt = Date.now();
        current.guessedLength = current.length;
        try {
            const text = await speech.hear(joined(current), locale, names);
            lastGuessMs = Date.now() - current.guessedAt;
            if (!stopped && spoken() === current && text !== "" && text !== current.guessed) {
                current.guessed = text;
                tell({ type: "partial", id: current.id, text });
            }
        } catch {
            // a failed guess is only a missing preview; the final says what went wrong, if anything did.
        } finally {
            current.guessing = false;
            consider();
        }
    };
    const consider = (): void => {
        const current = spoken();
        if (stopped || timer !== undefined || current === undefined || current.guessing || current.length === current.guessedLength) {
            return;
        }
        const wait = current.guessedAt + Math.max(pace.everyMs, 2 * lastGuessMs) - Date.now();
        if (wait <= 0) {
            void guess(current);
            return;
        }
        timer = setTimeout(() => {
            timer = undefined;
            consider();
        }, wait);
    };
    return {
        consider,
        stop: () => {
            stopped = true;
            clearTimeout(timer);
        },
    };
};

interface Socket {
    send(data: string): void;
    close(code?: number, reason?: string): void;
}

export type SpeechStreamDeps = Pick<Services, "speech" | "dictation" | "auth" | "wsTickets" | "logger" | "perf">;

// A finished phrase's words: a connection's where it goes into a message and the owner chose one, else this machine's.
const wordsOf = async ({ speech, dictation, perf }: SpeechStreamDeps, samples: Float32Array, { locale, dictates, names }: StreamAsks): Promise<string> =>
    (dictates ? await dictation.hear(samples, locale) : undefined) ??
    (await perf.track("speech.hear", { samples: samples.length }, () => speech.hear(samples, locale, names)));

export const createSpeechStreamRoute = (services: SpeechStreamDeps) =>
    upgradeWebSocket((c) => {
        const asks = streamAsks(c.req.url);
        const { locale } = asks;
        const speech: Speech = services.speech;
        let closed = false;
        let phrase: Phrase | undefined;
        // Finals are heard in the order their phrases ended, whatever the guesses in between do.
        let finals: Promise<void> = Promise.resolve();
        let guesser: PhraseGuesser | undefined;
        let unsubscribe: (() => void) | undefined;
        let unregisterAccess: (() => void) | undefined;
        let letGo: (() => void) | undefined;

        const send = (ws: Socket, message: SpeechServerMessage): void => {
            if (!closed) {
                ws.send(JSON.stringify(message));
            }
        };

        const pushStatus = async (ws: Socket): Promise<void> => {
            const status = await speech.status(locale);
            send(ws, { type: "status", status });
        };

        const end = (ws: Socket, ended: Phrase, keep: number): void => {
            const samples = joined(ended, keep);
            const receivedAt = Date.now();
            finals = finals.then(async () => {
                try {
                    const text = await wordsOf(services, samples, asks);
                    send(ws, { type: "final", id: ended.id, text, decodeMs: Date.now() - receivedAt });
                } catch (error) {
                    services.logger.warn({ err: error }, "speech stream could not hear a phrase");
                    send(ws, { type: "error", id: ended.id, message: errorMessage(error) });
                }
                guesser?.consider();
            });
        };

        const cleanup = (): void => {
            closed = true;
            phrase = undefined;
            guesser?.stop();
            unsubscribe?.();
            unregisterAccess?.();
            letGo?.();
        };

        return {
            onOpen: async (_event, ws) => {
                // Deaf at once: a caller that ignores the close frame keeps sending for a while, and is heard at someone's cost.
                const shut = (reason: string): void => {
                    cleanup();
                    ws.close(1008, reason);
                };
                try {
                    // Dictating is writing a message: the collaborator's grant, as on the transcribe door.
                    const caller = redeemTicket(services, new URL(c.req.url).searchParams, "collaborator");
                    if (caller !== undefined) {
                        unregisterAccess = services.auth?.connections.register(caller, () => shut("authorization revoked"));
                    }
                } catch (error) {
                    services.logger.warn({ err: error }, "speech stream ticket rejected");
                    shut("unauthorized");
                    return;
                }
                guesser = asks.guesses ? phraseGuesser(speech, asks, () => phrase, (message) => send(ws, message)) : undefined;
                unsubscribe = speech.subscribe(() => {
                    void pushStatus(ws);
                    guesser?.consider();
                });
                if (asks.wakes) {
                    // Nobody says their name to a model that is not there yet: it is loaded now and kept until they stop listening.
                    letGo = speech.keep(locale);
                    await pushStatus(ws);
                    return;
                }
                // Opening the stream is the person reaching for the mic: fetch and load the model now, while they speak.
                send(ws, { type: "status", status: await speech.prepare(locale, "press") });
            },
            onMessage: (event, ws) => {
                if (closed) {
                    return;
                }
                const bytes = binaryFrame(event.data);
                if (bytes !== undefined) {
                    if (phrase !== undefined && phrase.length < MAX_SPEECH_SAMPLES) {
                        const samples = phrase.samplesOf(bytes).subarray(0, MAX_SPEECH_SAMPLES - phrase.length);
                        phrase.chunks.push(samples);
                        phrase.length += samples.length;
                        guesser?.consider();
                    }
                    return;
                }
                const parsed = parseJsonOr(String(event.data), undefined);
                if (parsed === undefined) {
                    // A text frame that is not JSON is no message of the protocol, dropped like one the schema refuses below.
                    return;
                }
                const message = SpeechClientMessageSchema.safeParse(parsed);
                if (!message.success) {
                    return;
                }
                if (message.data.type === "ping") {
                    send(ws, { type: "pong" });
                    return;
                }
                if (message.data.type === "begin") {
                    phrase = begun(message.data.id, asks.samplesOf());
                    return;
                }
                const current = phrase;
                if (current === undefined || current.id !== message.data.id) {
                    return;
                }
                phrase = undefined;
                if (message.data.type === "end") {
                    end(ws, current, message.data.keep);
                }
            },
            onClose: cleanup,
            onError: cleanup,
        };
    });

// Composer voice input, a WAV in, text out; and the composer's live dictation: phrases in as they are spoken, running
// guesses and finals back.
export const speechRawRoutes = defineRawRoutes((services: SpeechRoutesDeps & SpeechStreamDeps) => ({
    ...createTranscribeRoute(services),
    "GET /speech/stream": createSpeechStreamRoute(services),
}));
