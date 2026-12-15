import { upgradeWebSocket } from "@hono/node-server";
import { errorMessage } from "@intentic/base/errors";
import { binaryFrame } from "@intentic/base/ws-tcp-pump";
import {
    MAX_SPEECH_SAMPLES,
    SpeechClientMessageSchema,
    type SpeechServerMessage,
    SpeechWakeClaimSchema,
} from "@intentic/sandbox-contract/schemas/speech";
import type { Services } from "../composition.js";
import { redeemTicket } from "../auth/tokens/ws-tickets.js";
import { readBoundedBytes } from "../http/bounded-body.js";
import { defineRawRoutes, type RawRouteTable } from "../http/raw-route-server.js";
import { MAX_UTTERANCE_WAV_BYTES, type Speech, SpeechModelNotReadyError, SpeechUnprovisionedError } from "@intentic/speech/transcribe";
import { pcm16Samples, SPEECH_SAMPLE_RATE, WavFormatError, wavSamples } from "@intentic/speech/wav";
import { opusAvailable, opusDecoder } from "@intentic/speech/opus";
import { parseJsonOr } from "@intentic/base/json";

// Audio in, words out, off oRPC since audio doesn't fit its JSON contract.
// - `GET /speech/status?lang=` says where the locale's model stands; asking while it is absent starts fetching it.
// - `POST /speech/prepare?lang=` fetches and loads it in the background, so the first phrase does not wait on a load. It
//   is a guess (the composer's hover over the mic), so while memory is short it loads nothing and answers where the model
//   stands: no head start, and the press loads it.
// - `POST /speech/transcribe?lang=` takes one WAV utterance (16 kHz mono s16le) and answers its text, empty for
//   silence; 501 means no runtime for this machine, 409 that the model is still on its way, unless `wait=1` asked to
//   wait it out. Discord's calls and an older composer use it.
// - `GET /speech/stream?lang=` is the composer's live wire (schemas/speech.ts): phrases stream in as they are spoken,
//   running guesses and finals stream back, and the model's readiness with them.
// - `POST /speech/wake` is a device claiming a wake word it heard: the first of one person's devices to claim within a
//   few seconds acts on it, the rest stand down.

export type SpeechRoutesDeps = Pick<Services, "perf" | "speech">;

// How long a device's claim on a wake keeps every other device of the same person off it. Two devices hearing one
// "Leon" claim within a decode of each other (they share this daemon's model, which hears phrases one at a time); a
// second, separate wake from another device comes seconds later at the earliest.
export const WAKE_CLAIM_MS = 3000;

/**
 * Who holds the wake each person last claimed, kept in memory: losing it to a restart only lets one more device through
 * once. Keyed by the signed-in member, so two people calling the agent from two rooms never stand each other down; a
 * caller with no person behind it (a token) shares one key.
 */
export const createWakeClaims = (now: () => number = Date.now) => {
    const claims = new Map<string, { readonly device: string; readonly until: number }>();
    return {
        claim: (person: string, device: string, holdMs = 0): boolean => {
            const at = now();
            const held = claims.get(person);
            if (held !== undefined && held.device !== device && at < held.until) {
                return false;
            }
            claims.set(person, { device, until: at + Math.max(WAKE_CLAIM_MS, holdMs) });
            return true;
        },
    };
};

export const createSpeechRoute = (
    services: SpeechRoutesDeps,
    wakeClaims = createWakeClaims(),
): RawRouteTable<"GET /speech/status" | "POST /speech/prepare" | "POST /speech/transcribe" | "POST /speech/wake"> => ({
    "GET /speech/status": async (c) => c.json(await services.speech.status(c.req.query("lang"))),
    "POST /speech/prepare": async (c) => c.json(await services.speech.prepare(c.req.query("lang"), "guess")),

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

    "POST /speech/wake": async (c) => {
        // allow(silent-catch): a body that is not JSON is a claim that names no device, refused below like one the schema refuses.
        const claim = SpeechWakeClaimSchema.safeParse(await c.req.json().catch(() => undefined));
        if (!claim.success) {
            return c.json({ error: "device must be 8-64 letters, digits, - or _" }, 400);
        }
        const person = c.get("identity")?.email.toLowerCase() ?? "";
        return c.json({ granted: wakeClaims.claim(person, claim.data.device, claim.data.holdMs) });
    },
});

// A running guess is made at most this often, and never sooner than twice the last one took: a phrase heard in 100 ms
// updates five times a second, and a box under load backs off on its own.
const GUESS_EVERY_MS = 400;
// Less than this much speech is too little to guess at: on half a second Parakeet cannot yet tell which language it is
// hearing, and a Polish phrase flashes up as English words before it settles.
const MIN_GUESS_SAMPLES = 19_200;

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

// What a stream's address asks: its language; `guesses=0`, finals alone (an editor's wake listener before it read them),
// so no decode is spent on a running guess nobody reads; and `codec=opus`, asked only where the hello named it (voiceCodecs), under which each
// binary frame is one 20 ms Opus packet for its phrase's own decoder rather than 16 kHz s16le.
const streamAsks = (url: string) => {
    const asked = new URL(url).searchParams;
    const opus = asked.get("codec") === "opus" && opusAvailable();
    return {
        locale: asked.get("lang") ?? undefined,
        guesses: asked.get("guesses") !== "0",
        samplesOf: (): Phrase["samplesOf"] => (opus ? opusDecoder(SPEECH_SAMPLE_RATE) : pcm16Samples),
    };
};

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
const phraseGuesser = (speech: Speech, locale: string | undefined, spoken: () => Phrase | undefined, tell: (message: SpeechServerMessage) => void): PhraseGuesser => {
    let lastGuessMs = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let stopped = false;
    const guess = async (current: Phrase): Promise<void> => {
        if (current.length < MIN_GUESS_SAMPLES || !speech.guessable(locale)) {
            return;
        }
        current.guessing = true;
        current.guessedAt = Date.now();
        current.guessedLength = current.length;
        try {
            const text = await speech.hear(joined(current), locale);
            lastGuessMs = Date.now() - current.guessedAt;
            if (!stopped && spoken() === current && text !== "" && text !== current.guessed) {
                current.guessed = text;
                tell({ type: "partial", id: current.id, text });
            }
        } catch {
            // allow(silent-catch): a failed guess is only a missing preview; the final says what went wrong, if anything did.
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
        const wait = current.guessedAt + Math.max(GUESS_EVERY_MS, 2 * lastGuessMs) - Date.now();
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

export type SpeechStreamDeps = Pick<Services, "speech" | "auth" | "wsTickets" | "logger" | "perf">;

export const createSpeechStreamRoute = (services: SpeechStreamDeps) =>
    upgradeWebSocket((c) => {
        const { locale, guesses, samplesOf } = streamAsks(c.req.url);
        const speech: Speech = services.speech;
        let closed = false;
        let phrase: Phrase | undefined;
        // Finals are heard in the order their phrases ended, whatever the guesses in between do.
        let finals: Promise<void> = Promise.resolve();
        let guesser: PhraseGuesser | undefined;
        let unsubscribe: (() => void) | undefined;
        let unregisterAccess: (() => void) | undefined;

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
                    const text = await services.perf.track("speech.hear", { samples: samples.length }, () => speech.hear(samples, locale));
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
        };

        return {
            onOpen: async (_event, ws) => {
                try {
                    // Dictating is writing a message: the collaborator's grant, as on the transcribe door.
                    const caller = redeemTicket(services, new URL(c.req.url).searchParams, "collaborator");
                    if (caller !== undefined) {
                        unregisterAccess = services.auth?.connections.register(caller, () => ws.close(1008, "authorization revoked"));
                    }
                } catch (error) {
                    services.logger.warn({ err: error }, "speech stream ticket rejected");
                    ws.close(1008, "unauthorized");
                    return;
                }
                guesser = guesses ? phraseGuesser(speech, locale, () => phrase, (message) => send(ws, message)) : undefined;
                unsubscribe = speech.subscribe(() => {
                    void pushStatus(ws);
                    guesser?.consider();
                });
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
                if (message.data.type === "begin") {
                    phrase = begun(message.data.id, samplesOf());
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
    ...createSpeechRoute(services),
    "GET /speech/stream": createSpeechStreamRoute(services),
}));
