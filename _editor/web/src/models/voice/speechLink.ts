import { parseJsonOr } from "@intentic/base/json";
import { sleep } from "@intentic/base/async";
import { type SpeechClientMessage, SpeechServerMessageSchema, type SpeechStatus } from "@intentic/sandbox-contract/schemas/speech";
import { SandboxHttpError } from "../../client/sandbox/sandboxHttpError";
import { sandboxRaw } from "../../client/sandbox/sandboxRaw";
import { sandboxRpc } from "../../client/sandbox/sandboxRpc";
import { liveSocket, type LiveTiming, webSocketChannel } from "../../client/session/liveSocket";
import { type SocketQuery, socketUrl } from "../../client/sandbox/streams/wsTicket";
import { type PhraseEncoder, phraseEncoder, voiceOpus } from "./opusVoice";
import { pcm16Of, wavOf16k } from "./voiceAudio";

// The composer's wire to the sandbox's speech engine, one per press. Phrases are handed over as they are spoken: on the
// daemon's live stream (GET /speech/stream, schemas/speech.ts) that is the audio itself, so running guesses come back
// mid-phrase and the model's readiness is pushed; on a daemon older than the stream it is one WAV per ended phrase
// (POST /speech/transcribe), with readiness polled. Which one is decided while the person already speaks: everything
// said before the socket answers is held and replayed into whichever transport takes it, so nothing is lost to the
// choice. The stream is a live socket (liveSocket.ts): pinged, and dialled again on a short ladder when it drops, so a
// daemon restarting under a long dictation costs only the phrases in flight.

export type SpeechTransport = `stream` | `http`;

export type SpeechLinkFailure =
    /** This machine has no speech runtime (the daemon said provisioned: false). */
    | `unprovisioned`
    /** The daemon has no speech routes at all: older than voice. */
    | `unavailable`
    /** One phrase could not be heard; the rest go on. */
    | `phrase`;

export interface SpeechLinkEvents {
    readonly status: (status: SpeechStatus) => void;
    readonly partial: (id: number, text: string) => void;
    /** A phrase's words, empty when it held none; `decodeMs` is the daemon's own measure when it gave one. */
    readonly final: (id: number, text: string, decodeMs: number | undefined) => void;
    readonly failed: (id: number | undefined, failure: SpeechLinkFailure) => void;
    /** Which transport took the link, once it is decided. */
    readonly transport?: (transport: SpeechTransport) => void;
    /** The stream dropped after it was up, and is being dialled again; `transport` says when it is back. */
    readonly dropped?: () => void;
}

export interface SpeechLink {
    readonly begin: (id: number, opening: Float32Array) => void;
    readonly audio: (id: number, frame: Float32Array) => void;
    readonly end: (id: number, samples: Float32Array) => void;
    readonly drop: (id: number) => void;
    /** Let go: stops polling and closes the socket; phrases still in flight are abandoned. */
    readonly close: () => void;
}

type Op =
    | { readonly kind: `begin`; readonly id: number; readonly samples: Float32Array }
    | { readonly kind: `audio`; readonly id: number; readonly samples: Float32Array }
    | { readonly kind: `end`; readonly id: number; readonly samples: Float32Array }
    | { readonly kind: `drop`; readonly id: number };

interface Transport {
    readonly apply: (op: Op) => void;
    readonly close: () => void;
}

type LinkState =
    | { readonly kind: `dialling` }
    | { readonly kind: SpeechTransport; readonly transport: Transport }
    | { readonly kind: `closed` };

/** What the link is for, and the seams a test replaces: how a socket address is minted and a socket opened, and how the daemon is asked. */
export interface SpeechLinkDeps {
    // Whether what is said goes into a message, whose phrases the owner may have set a connection to write down. Off
    // unless a caller says so: a microphone waiting for its name keeps its sound on the sandbox.
    readonly dictates: boolean;
    // The names this microphone waits for, for a sandbox to listen for them by ear and keep its model loaded meanwhile.
    readonly wakeWords: readonly string[] | undefined;
    readonly socketUrl: (path: string, extra: SocketQuery) => Promise<string | undefined>;
    readonly openSocket: (url: string) => WebSocket;
    readonly status: typeof sandboxRpc.speech.status;
    readonly raw: typeof sandboxRaw;
    readonly pollMs: number;
    // The live socket's clock. Someone is speaking while it redials, so its first rung is short.
    readonly timing: Partial<LiveTiming>;
    // Whether to ask the stream for Opus (both ends speak it), and the encoder a phrase's packets come out of.
    readonly opus: () => Promise<boolean>;
    readonly encoderFor: (send: (packet: ArrayBuffer) => void) => PhraseEncoder;
}

const DEFAULT_DEPS: SpeechLinkDeps = {
    dictates: false,
    wakeWords: undefined,
    socketUrl,
    openSocket: (url) => new WebSocket(url),
    status: (...call) => sandboxRpc.speech.status(...call),
    raw: sandboxRaw,
    pollMs: 2500,
    timing: { retryMs: 250, maxRetryMs: 8000 },
    opus: voiceOpus,
    encoderFor: phraseEncoder,
};

// What goes out on the stream: the protocol's messages as JSON, and a phrase's audio as the bytes themselves.
type StreamOut = SpeechClientMessage | ArrayBuffer;

// What a stream's address asks: its language, that it is dictation or waits for names, and Opus where both ends speak it.
// compat(daemon<1.497.0): hears by ear for the first `word` alone; the others are still read off what it writes down.
type StreamAsk = { lang: string; for?: `message` | `wake`; word?: readonly string[]; codec?: `opus` };

// How a stream socket's ops become its frames.
interface Framer {
    readonly apply: (op: Op) => void;
    readonly close: () => void;
}

// The ops as a PCM socket frames them: each phrase's audio as 16 kHz s16le, between its begin and its end.
const pcmFramer = (send: (out: StreamOut) => void): Framer => ({
    apply: (op) => {
        switch (op.kind) {
            case `begin`:
                send({ type: `begin`, id: op.id });
                send(pcm16Of(op.samples));
                return;
            case `audio`:
                send(pcm16Of(op.samples));
                return;
            case `end`:
                send({ type: `end`, id: op.id, keep: op.samples.length });
                return;
            case `drop`:
                send({ type: `drop`, id: op.id });
                return;
        }
    },
    close: () => undefined,
});

// The stream socket's address, and whether it asks for Opus: asked afresh on every dial, since the hello may change.
const streamAddress = async (deps: SpeechLinkDeps, lang: string): Promise<{ readonly url: string | undefined; readonly opus: boolean }> => {
    const opus = await deps.opus();
    const asked: StreamAsk = { lang };
    if (deps.dictates) {
        asked.for = `message`;
    } else if (deps.wakeWords !== undefined) {
        asked.for = `wake`;
        asked.word = deps.wakeWords;
    }
    if (opus) {
        asked.codec = `opus`;
    }
    // A socket address that cannot be had is the undefined below, which falls back to posting each phrase over HTTP.
    return { url: await deps.socketUrl(`/speech/stream`, asked).catch(() => undefined), opus };
};

// The ops as an Opus socket frames them (opusVoice.ts): one encoder per phrase, and every send in one chain, so a
// phrase's packets leave after its begin (the encoder holds them until `start`) and its end after its last packet.
const opusFramer = (send: (out: StreamOut) => void, encoderFor: SpeechLinkDeps["encoderFor"]): Framer => {
    const lifetime = new AbortController();
    const encoders = new Set<PhraseEncoder>();
    const close = (encoder: PhraseEncoder | undefined): void => {
        if (encoder !== undefined && encoders.delete(encoder)) {encoder.close();}
    };
    const emit = (out: StreamOut): void => {
        if (!lifetime.signal.aborted) {
            send(out);
        }
    };
    let chain: Promise<void> = Promise.resolve();
    let encoding: { readonly id: number; readonly encoder: PhraseEncoder } | undefined;
    const inTurn = (work: () => void | Promise<void>): void => {
        chain = chain
            .then(() => {
                if (!lifetime.signal.aborted) {
                    return work();
                }
            })
            // a send that throws is a socket already gone, whose drop fails the phrases in flight
            .catch(() => undefined);
    };
    const release = (id: number): PhraseEncoder | undefined => {
        const held = encoding?.id === id ? encoding.encoder : undefined;
        if (held !== undefined) {
            encoding = undefined;
        }
        return held;
    };
    return {
        apply: (op: Op): void => {
            switch (op.kind) {
                case `begin`: {
                    close(encoding?.encoder);
                    const encoder = encoderFor((packet) => emit(packet));
                    encoders.add(encoder);
                    encoding = { id: op.id, encoder };
                    inTurn(() => {
                        emit({ type: `begin`, id: op.id });
                        encoder.start();
                    });
                    encoder.push(op.samples);
                    return;
                }
                case `audio`:
                    if (encoding?.id === op.id) {
                        encoding.encoder.push(op.samples);
                    }
                    return;
                case `end`: {
                    const ended = release(op.id);
                    inTurn(async () => {
                        try {
                            await ended?.finish();
                            emit({ type: `end`, id: op.id, keep: op.samples.length });
                        } finally {
                            close(ended);
                        }
                    });
                    return;
                }
                case `drop`:
                    close(release(op.id));
                    inTurn(() => emit({ type: `drop`, id: op.id }));
                    return;
            }
        },
        close: () => {
            lifetime.abort();
            for (const encoder of encoders) {close(encoder);}
            encoding = undefined;
        },
    };
};

// What the daemon says on the stream, one text frame at a time. A frame that is not JSON, or not one of its messages, is
// ignored.
const heard = (text: string, events: SpeechLinkEvents, inFlight: Set<number>, ponged: () => void): void => {
    const message = SpeechServerMessageSchema.safeParse(parseJsonOr(text, undefined));
    if (!message.success) {
        return;
    }
    const said = message.data;
    switch (said.type) {
        case `status`:
            events.status(said.status);
            if (!said.status.provisioned) {
                events.failed(undefined, `unprovisioned`);
            }
            return;
        case `partial`:
            events.partial(said.id, said.text);
            return;
        case `final`:
            inFlight.delete(said.id);
            events.final(said.id, said.text, said.decodeMs);
            return;
        case `error`:
            if (said.id !== undefined) {
                inFlight.delete(said.id);
            }
            events.failed(said.id, `phrase`);
            return;
        case `pong`:
            ponged();
            return;
    }
};

// A daemon without the stream: each ended phrase as one WAV, posted in order once the model is on disk, and the model's
// readiness polled meanwhile (a 409 is "still downloading": the phrase waits and the poll resumes).
const httpTransport = (lang: string, events: SpeechLinkEvents, deps: SpeechLinkDeps): Transport => {
    const controller = new AbortController();
    const { signal } = controller;
    const queue: { readonly id: number; readonly samples: Float32Array }[] = [];
    let ready = false;
    let polling = false;
    let draining = false;

    const poll = async (): Promise<void> => {
        if (polling) {
            return;
        }
        polling = true;
        try {
            // allow(product-polling): the WAV transport hears no readiness, so the model's status is asked until it is loaded; ends with the press
            while (!signal.aborted && !ready) {
                const status = await deps.status({ lang }, { signal });
                if (signal.aborted) {
                    return;
                }
                events.status(status);
                if (!status.provisioned) {
                    events.failed(undefined, `unprovisioned`);
                    return;
                }
                if (status.model === `ready`) {
                    ready = true;
                    void drain();
                    return;
                }
                await sleep(deps.pollMs, { signal });
            }
        } catch (cause) {
            if (!signal.aborted) {
                events.failed(undefined, cause instanceof SandboxHttpError && cause.status === 501 ? `unprovisioned` : `unavailable`);
            }
        } finally {
            polling = false;
        }
    };

    const drain = async (): Promise<void> => {
        if (draining) {
            return;
        }
        draining = true;
        try {
            while (ready && !signal.aborted && queue.length > 0) {
                const next = queue[0];
                if (next === undefined) {
                    break;
                }
                try {
                    const startedAt = Date.now();
                    const { text } = await deps.raw(`POST /speech/transcribe`, { query: { lang }, input: wavOf16k(next.samples), signal });
                    signal.throwIfAborted();
                    queue.shift();
                    events.final(next.id, text, Date.now() - startedAt);
                } catch (cause) {
                    if (signal.aborted) {
                        return;
                    }
                    if (cause instanceof SandboxHttpError && cause.status === 409) {
                        // The model went missing again (a cache wiped under it): wait for it, keep the phrase.
                        ready = false;
                        void poll();
                        return;
                    }
                    queue.shift();
                    events.failed(next.id, cause instanceof SandboxHttpError && cause.status === 501 ? `unprovisioned` : `phrase`);
                }
            }
        } finally {
            draining = false;
        }
    };

    void poll();
    return {
        apply: (op) => {
            if (op.kind !== `end`) {
                return;
            }
            queue.push({ id: op.id, samples: op.samples });
            if (ready) {
                void drain();
            } else {
                void poll();
            }
        },
        close: () => controller.abort(),
    };
};

export const openSpeechLink = (
    lang: string,
    events: SpeechLinkEvents,
    overrides: Partial<SpeechLinkDeps> = {},
): SpeechLink => {
    const deps = { ...DEFAULT_DEPS, ...overrides };
    let state: LinkState = { kind: `dialling` };
    // What was said before a transport took the link, replayed into it in order.
    const held: Op[] = [];
    // The phrases the current transport saw begin: one begun on a socket since lost cannot be finished on the next, so
    // its end is a lost phrase rather than a wait for a final that never comes.
    const begun = new Set<number>();
    // The phrases ended on the stream and not yet answered.
    const inFlight = new Set<number>();

    const forward = (to: Transport, op: Op): void => {
        if (op.kind === `begin`) {
            begun.add(op.id);
        } else if (!begun.has(op.id)) {
            if (op.kind === `end`) {
                events.failed(op.id, `phrase`);
            }
            return;
        } else if (op.kind !== `audio`) {
            begun.delete(op.id);
        }
        to.apply(op);
    };

    const settle = (chosen: Transport, name: SpeechTransport): void => {
        if (state.kind === `closed`) {
            chosen.close();
            return;
        }
        const selected: LinkState = { kind: name, transport: chosen };
        state = selected;
        begun.clear();
        events.transport?.(name);
        while (held.length > 0) {
            if (state !== selected) {return;}
            const op = held.shift();
            if (op !== undefined) {forward(chosen, op);}
        }
    };

    // Whether the socket dialled last asked for Opus, and the framer of the one open.
    let opusSocket = false;
    let framer: Framer | undefined;
    // The stream was up once, so the daemon has it: a dial it does not take now is a daemon on its way back, dialled for
    // again with what is said meanwhile held, never one without the route.
    let streamed = false;

    // The stream: the daemon hears, guesses and reports; this only frames what the segmenter says.
    const live = liveSocket<string, StreamOut>({
        mint: async () => {
            const minted = await streamAddress(deps, lang);
            opusSocket = minted.opus;
            return minted.url;
        },
        open: webSocketChannel<StreamOut>({ text: (text) => heard(text, events, inFlight, () => live.ponged()), binary: () => undefined }, deps.openSocket),
        onOpen: () => {
            framer?.close();
            framer = opusSocket ? opusFramer((out) => live.send(out), deps.encoderFor) : pcmFramer((out) => live.send(out));
            streamed = true;
            settle(stream, `stream`);
        },
        onUnreachable: () => fallBack(),
        onDrop: () => {
            if (state.kind === `dialling`) {
                // An upgrade the daemon refused: no stream route there, so its WAV door.
                fallBack();
                return;
            }
            // A socket that dies after it was up (a daemon restart) costs only the phrases in flight; the next phrase waits
            // for the socket dialled in its place.
            state = { kind: `dialling` };
            framer?.close();
            framer = undefined;
            for (const id of inFlight) {
                events.failed(id, `phrase`);
            }
            inFlight.clear();
            events.dropped?.();
        },
        // A daemon from before the speech route answered a ping never pongs, and its silence says nothing.
        staleCheck: `once-ponged`,
        timing: deps.timing,
    });

    const stream: Transport = {
        apply: (op) => {
            if (!live.isOpen() || framer === undefined) {
                if (op.kind === `end`) {
                    events.failed(op.id, `phrase`);
                }
                return;
            }
            if (op.kind === `end`) {
                inFlight.add(op.id);
            }
            framer.apply(op);
        },
        close: () => {
            framer?.close();
            live.dispose();
        },
    };

    const fallBack = (): void => {
        if (streamed || state.kind === `http` || state.kind === `closed`) {
            return;
        }
        live.end();
        settle(httpTransport(lang, events, deps), `http`);
    };

    live.connect();

    const apply = (op: Op): void => {
        if (state.kind === `closed`) {
            return;
        }
        if (state.kind === `dialling`) {
            held.push(op);
            return;
        }
        forward(state.transport, op);
    };

    return {
        begin: (id, opening) => apply({ kind: `begin`, id, samples: opening }),
        audio: (id, frame) => apply({ kind: `audio`, id, samples: frame }),
        end: (id, samples) => apply({ kind: `end`, id, samples }),
        drop: (id) => apply({ kind: `drop`, id }),
        close: () => {
            const previous = state;
            state = { kind: `closed` };
            held.length = 0;
            if (previous.kind === `stream` || previous.kind === `http`) {
                previous.transport.close();
            }
            // Whichever transport was chosen, the socket is let go with the link: one still dialling must not open later.
            live.dispose();
        },
    };
};

/** Fetch and load the model for this language ahead of the press, where the daemon knows how; quietly nothing elsewhere. */
export const prepareSpeech = (lang: string): Promise<SpeechStatus | undefined> =>
    // Preparing ahead is only a head start; a refusal leaves the first press to load the model itself.
    sandboxRpc.speech.prepare({ query: { lang } }).catch(() => undefined);
