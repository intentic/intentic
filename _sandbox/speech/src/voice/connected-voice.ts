import { chunksOf } from "@intentic/base/web-stream";
import { CloudVoiceError, type HttpFetch, pcmChunks, providerRefusal, type VoiceChunk } from "./cloud-voices.js";

// Speaking on a model of one of the sandbox's own connections: `POST {base}/audio/speech`, OpenAI's shape, which
// OpenRouter, OpenAI and the servers people run at home all take. One adapter for every one of them, since what differs
// is only where it is and which models it lists (the daemon's to know, endpoints/connected/connected-speech.ts).

export interface VoiceServer {
    // The connection by the name its owner reads it under.
    readonly label: string;
    // Its address with the version segment, `https://openrouter.ai/api/v1`.
    readonly base: string;
    readonly headers: Readonly<Record<string, string>>;
    readonly fetch: HttpFetch;
}

export interface ConnectedSpeech {
    readonly text: string;
    readonly model: string;
    readonly voice: string;
    readonly speed: number;
    readonly signal: AbortSignal;
    // The request's own id where the server names one (OpenRouter), which is what its price is asked for by.
    readonly onGeneration?: (id: string) => void;
}

// What OpenAI's raw PCM is, and what a server that names no rate means by it.
const PCM_RATE = 24_000;

const rateIn = (type: string): number => {
    const named = Number(/rate=(\d+)/iu.exec(type)?.[1]);
    return Number.isInteger(named) && named >= 8_000 && named <= 192_000 ? named : PCM_RATE;
};

const joined = (pieces: readonly Uint8Array[]): Uint8Array => {
    const whole = new Uint8Array(pieces.reduce((total, piece) => total + piece.byteLength, 0));
    let at = 0;
    for (const piece of pieces) {
        whole.set(piece, at);
        at += piece.byteLength;
    }
    return whole;
};

const ascii = (bytes: Uint8Array, at: number, text: string): boolean => [...text].every((letter, index) => bytes[at + index] === letter.charCodeAt(0));

interface WavStart {
    readonly rate: number;
    // Where the samples begin.
    readonly at: number;
}

// The start of a WAV file as it streams in: undefined while the bytes so far hold no `data` chunk yet. A streamed WAV
// carries no true length (the sizes are written before the sound exists), so only its format is read.
const wavStart = (label: string, head: Uint8Array): WavStart | undefined => {
    const view = new DataView(head.buffer, head.byteOffset, head.byteLength);
    let rate = PCM_RATE;
    for (let at = 12; at + 8 <= head.byteLength;) {
        const size = view.getUint32(at + 4, true);
        if (ascii(head, at, "data")) {
            return { rate, at: at + 8 };
        }
        if (ascii(head, at, "fmt ") && at + 24 <= head.byteLength) {
            const encoding = view.getUint16(at + 8, true);
            const channels = view.getUint16(at + 10, true);
            const bits = view.getUint16(at + 22, true);
            if (encoding !== 1 || channels !== 1 || bits !== 16) {
                throw new CloudVoiceError(`${label} answered in a WAV this can't play (format ${encoding}, ${channels} channels, ${bits} bits)`);
            }
            rate = view.getUint32(at + 12, true);
        }
        at += 8 + size + (size % 2);
    }
    return undefined;
};

// How much of a WAV's head is waited for before its `data` chunk is called missing.
const WAV_HEAD_BYTES = 64 * 1024;

// Raw PCM as it arrives, or a WAV's samples past its header: a server that was asked for one and only makes the other
// still speaks.
async function* soundOf(label: string, body: AsyncIterable<Uint8Array>, rate: number): AsyncGenerator<VoiceChunk> {
    const pieces = body[Symbol.asyncIterator]();
    const held: Uint8Array[] = [];
    let start: WavStart | undefined;
    let head: Uint8Array = new Uint8Array();
    for (;;) {
        const next = await pieces.next();
        if (next.done !== true) {
            held.push(next.value);
            head = joined(held);
        }
        if (head.byteLength >= 4 && !ascii(head, 0, "RIFF")) {
            start = { rate, at: 0 };
        } else if (head.byteLength >= 12) {
            start = wavStart(label, head);
        }
        if (start !== undefined || next.done === true) {
            break;
        }
        if (head.byteLength > WAV_HEAD_BYTES) {
            throw new CloudVoiceError(`${label} answered in a WAV with no sound in it`);
        }
    }
    const { rate: spoken, at } = start ?? { rate, at: 0 };
    const rest = async function* (): AsyncGenerator<Uint8Array> {
        yield head.subarray(at);
        for (let next = await pieces.next(); next.done !== true; next = await pieces.next()) {
            yield next.value;
        }
    };
    yield* pcmChunks(rest(), spoken);
}

// The formats that are not samples: a server that only makes these is told apart from one whose bytes are sound.
const NOT_SAMPLES = /audio\/(?:mpeg|mp3|aac|ogg|opus|webm|flac|mp4)|json|text\//iu;

const ask = async (server: VoiceServer, speech: ConnectedSpeech, speed: number): Promise<Response> =>
    await server.fetch(`${server.base}/audio/speech`, {
        method: "POST",
        headers: { ...server.headers, "content-type": "application/json" },
        body: JSON.stringify({
            model: speech.model,
            input: speech.text,
            voice: speech.voice,
            response_format: "pcm",
            ...(speed === 1 ? {} : { speed }),
        }),
        signal: speech.signal,
    });

/** One stretch of text spoken by a connection's model, as its sound arrives. */
export async function* speakConnected(server: VoiceServer, speech: ConnectedSpeech): AsyncGenerator<VoiceChunk> {
    let response = await ask(server, speech, speech.speed);
    // A model with one pace of its own refuses any other (HeyGen's on OpenRouter): spoken at that pace rather than not.
    if (response.status === 400 && speech.speed !== 1) {
        await response.body?.cancel();
        response = await ask(server, speech, 1);
    }
    if (!response.ok || response.body === null) {
        throw await providerRefusal(server.label, response);
    }
    const type = response.headers.get("content-type") ?? "";
    if (NOT_SAMPLES.test(type)) {
        await response.body.cancel();
        throw new CloudVoiceError(`${server.label} answered in ${type.split(";")[0]}, which this can't play as it arrives`);
    }
    const generation = response.headers.get("x-generation-id");
    if (generation !== null && generation !== "") {
        speech.onGeneration?.(generation);
    }
    yield* soundOf(server.label, chunksOf(response.body), rateIn(type));
}
