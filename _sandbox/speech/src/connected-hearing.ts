import { speechLanguage } from "@intentic/sandbox-contract/schemas/speech";
import { spokenText } from "./transcribe.js";
import { CloudVoiceError, providerRefusal } from "./voice/cloud-voices.js";
import type { VoiceServer } from "./voice/connected-voice.js";
import { wavOf } from "./wav.js";

// One dictated phrase written down by a model of one of the sandbox's own connections: `POST {base}/audio/transcriptions`,
// OpenAI's shape, which OpenRouter, Groq and the servers people run at home take. A whole phrase, never a running guess:
// each is a request somebody pays for, and the guesses stay this machine's (sandbox speech/speech.routes.ts).

export interface HeardPhrase {
    readonly text: string;
    // What it cost, where the server says (OpenRouter's `usage.cost`).
    readonly costUsd: number | undefined;
}

export interface ConnectedPhrase {
    readonly samples: Float32Array;
    readonly model: string;
    readonly locale: string | undefined;
    readonly signal: AbortSignal;
}

const numberIn = (value: unknown, key: string): number | undefined => {
    const held = typeof value === "object" && value !== null ? Object.getOwnPropertyDescriptor(value, key)?.value : undefined;
    return typeof held === "number" ? held : undefined;
};

/** The phrase's words, as this sandbox's own models would have written them: empty when it held none. */
export const hearConnected = async (server: VoiceServer, { samples, model, locale, signal }: ConnectedPhrase): Promise<HeardPhrase> => {
    const form = new FormData();
    form.set("file", new Blob([new Uint8Array(wavOf(samples))], { type: "audio/wav" }), "phrase.wav");
    form.set("model", model);
    form.set("response_format", "json");
    const language = speechLanguage(locale);
    if (language !== undefined) {
        form.set("language", language);
    }
    const response = await server.fetch(`${server.base}/audio/transcriptions`, { method: "POST", headers: { ...server.headers }, body: form, signal });
    if (!response.ok) {
        throw await providerRefusal(server.label, response);
    }
    const said: unknown = await response.json();
    if (typeof said !== "object" || said === null || !("text" in said) || typeof said.text !== "string") {
        throw new CloudVoiceError(`${server.label} answered without the words`);
    }
    // A Whisper anywhere signs off over silence as it does here.
    return { text: spokenText(/whisper/iu.test(model) ? "whisper" : "parakeet", said.text), costUsd: "usage" in said ? numberIn(said.usage, "cost") : undefined };
};
