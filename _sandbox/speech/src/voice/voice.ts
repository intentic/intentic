import { availableParallelism } from "node:os";
import { join } from "node:path";
import { errorMessage } from "@intentic/base/errors";
import {
    CONNECTED_VOICE,
    isCloudVoiceEngine,
    type SpeakAs,
    type VoiceId,
    type VoicePicks,
    voiceEngineOf,
    voiceNameOf,
    type VoiceSettings,
    type VoicesView,
    type VoiceStatus,
} from "@intentic/sandbox-contract/schemas/voice";
import type { SpeechModelInfo } from "@intentic/sandbox-contract/schemas/speech";
import { type ListedModel, modelInfos, type ModelRemovalRefusal, removeListed } from "../held-models.js";
import { runtimePresent } from "../transcribe.js";
import { type AwaySpeaker, type AwayVoiceDeps, connectionView, type Handover, speakAway } from "./away-voice.js";
import { CLOUD_VOICES, type VoiceChunk } from "./cloud-voices.js";
import { guessLanguage } from "./voice-language.js";
import { createVoiceModelStore, type VoiceModelStore } from "./voice-model-store.js";
import { LOCAL_DEFAULTS, LOCAL_VOICES, type LocalVoice, type LocalVoiceModel, localDefault, localVoice, voiceInfo } from "./voice-models.js";
import { createVoiceProcess, type VoiceProcess } from "./voice-process.js";
import { sentencesOf, speakableMarkdown, spokenAsWritten, spokenFallback } from "./voice-text.js";

// The sandbox's voice: text in, audio out, a sentence at a time. Which voice speaks is decided per utterance from the
// text's own language, the role of the conversation it is said for and the owner's settings (schemas/voice.ts): the voice
// that role was given for the language, else one they picked for it, else a model on one of their connections or their
// speech service where it speaks the language, else this sandbox's default for it (Kokoro for the eight languages it
// speaks, Piper for the rest). A provider that fails mid-reply hands the rest of it to
// the local voice and says so, rather than leaving the listener in silence; so does a text the privacy shield keeps here.
// Serves the editor's player (voice.routes.ts) and Discord's calls.

export type { SpeechEgress, VoiceConnection, VoiceSpend } from "./away-voice.js";
export type { VoiceChunk } from "./cloud-voices.js";

export interface SpeakRequest {
    readonly text: string;
    readonly as: SpeakAs;
    // The reader's language, a hint the text's own language overrides when it can be told.
    readonly lang?: string | undefined;
    // A voice to speak with whatever the settings say: a preview.
    readonly voice?: VoiceId | undefined;
    // For `reply`: what the person asked.
    readonly asked?: string | undefined;
    // The conversation it is said for.
    readonly conversationId?: string | undefined;
}

export interface SpokenWords {
    readonly text: string;
    readonly lang: string;
    readonly voice: VoiceId;
}

export interface SpeakEvents {
    // The voice's model is on its way, or a provider's: what a listener is told while nothing plays yet.
    readonly status?: (status: VoiceStatus) => void;
    // The words chosen and who says them, before the first sentence is heard.
    readonly spoken?: (words: SpokenWords) => void;
    // Something that did not stop it: a provider failed and this sandbox's voice took over.
    readonly notice?: (message: string) => void;
}

// What the `spoken-reply` job is asked: a written reply to make into a few spoken sentences, in `language`.
export interface SpokenReplyAsk {
    readonly reply: string;
    readonly asked: string | undefined;
    readonly conversationId: string | undefined;
    readonly language: string;
}

export interface Voice {
    /** Every voice there is to choose from, and what speaks a language nobody chose for. */
    readonly voices: () => Promise<VoicesView>;
    /** The text's audio, a sentence at a time, until it is said or `signal` aborts. */
    readonly speak: (request: SpeakRequest, signal: AbortSignal, events?: SpeakEvents) => AsyncGenerator<VoiceChunk>;
    /** The voice models on this machine, for the page that lists what a sandbox runs. */
    readonly models: () => Promise<readonly SpeechModelInfo[]>;
    /** Gives back one's download, or says why not. */
    readonly removeModel: (id: string) => Promise<ModelRemovalRefusal | undefined>;
    readonly close: () => void;
}

export interface VoiceDeps extends AwayVoiceDeps {
    // The workspace's download cache; models land in a directory of their own under it.
    readonly cacheDir: string;
    // Read on every utterance, so a change in the settings is heard on the next one.
    readonly settings: () => Promise<VoiceSettings>;
    // The voices of the role a conversation answers as, over the settings'; undefined where that role has none.
    readonly roleVoices?: (conversationId: string) => Promise<VoicePicks | undefined>;
    // The `spoken-reply` job; undefined (or answering undefined) when no model is set for it.
    readonly spokenReply?: (ask: SpokenReplyAsk) => Promise<string | undefined>;
    // Told as a voice's download moves, ends or is removed, for whoever lists them.
    readonly modelsMoved?: () => void;
    // Injectable for tests.
    readonly process?: VoiceProcess;
    readonly store?: VoiceModelStore;
    readonly provisioned?: () => boolean;
}

// No runtime for this machine: only a new image could change it.
export class VoiceUnprovisionedError extends Error {
    constructor() {
        super(`speech synthesis has no runtime for ${process.platform}-${process.arch} in this sandbox`);
    }
}

// Two cores of however many the box has, at most four, as dictation takes: Kokoro keeps ahead of playback on two even
// on a busy box (0.4x real time, 2026-10-12), and the agents being listened to share the machine.
const THREADS = Math.max(1, Math.min(4, Math.floor(availableParallelism() / 2)));

// Who speaks one utterance.
type Speaker = { readonly kind: "local"; readonly voice: LocalVoice } | AwaySpeaker;

const speakerId = (speaker: Speaker): VoiceId => {
    switch (speaker.kind) {
        case "local":
            return speaker.voice.id;
        case "connected":
            return CONNECTED_VOICE;
        case "cloud":
            return `${speaker.provider}/${speaker.voice === "" ? "default" : speaker.voice}`;
    }
};

// The voice a pick names, where it can still speak: undefined for a connection or a service since taken away, and for a
// local voice no longer pinned, which are passed over rather than failing the utterance.
const pickedSpeaker = ({ cloud, connection }: VoiceSettings, chosen: VoiceId): Speaker | undefined => {
    const engine = voiceEngineOf(chosen);
    if (engine === "connected") {
        return connection === undefined ? undefined : { kind: "connected", connection };
    }
    if (!isCloudVoiceEngine(engine)) {
        const voice = localVoice(chosen);
        return voice === undefined ? undefined : { kind: "local", voice };
    }
    if (cloud?.provider !== engine) {
        return undefined;
    }
    // `<provider>/default` is the provider's own default for the language, as the settings page offers it.
    const name = voiceNameOf(chosen);
    return { kind: "cloud", provider: engine, adapter: CLOUD_VOICES[engine], voice: name === "default" ? "" : name, model: cloud.model, secret: cloud.secret };
};

// Who speaks one language: the role's own voice for it, the owner's pick, a model on their connection, their speech service
// where it speaks the language, this sandbox's default otherwise. A connection is taken to speak every language: few of its
// models say which they do, and one that can't is replaced for a language by picking a voice for it.
export const speakerFor = (settings: VoiceSettings, language: string, { explicit, role }: { readonly explicit?: VoiceId | undefined; readonly role?: VoicePicks | undefined } = {}): Speaker => {
    const { cloud, connection } = settings;
    for (const chosen of explicit === undefined ? [role?.[language], settings.voices[language]] : [explicit]) {
        const picked = chosen === undefined ? undefined : pickedSpeaker(settings, chosen);
        if (picked !== undefined) {
            return picked;
        }
    }
    if (connection !== undefined) {
        return { kind: "connected", connection };
    }
    if (cloud !== undefined && CLOUD_VOICES[cloud.provider].languages.includes(language)) {
        return { kind: "cloud", provider: cloud.provider, adapter: CLOUD_VOICES[cloud.provider], voice: cloud.voice, model: cloud.model, secret: cloud.secret };
    }
    return { kind: "local", voice: localDefault(language) };
};

// One row per model: Kokoro's 54 voices live in one, and each Piper voice in one of its own.
const LISTED: readonly ListedModel<LocalVoiceModel>[] = [...new Map(LOCAL_VOICES.map((voice) => [voice.model.id, voice])).values()].map((voice) =>
    voice.model.kind === "kokoro"
        ? {
              model: voice.model,
              bytes: voice.model.bytes,
              use: "voice",
              name: "Kokoro",
              languages: [...new Set(LOCAL_VOICES.filter(({ model }) => model.id === voice.model.id).map(({ language }) => language))],
              always: true,
          }
        : { model: voice.model, bytes: voice.model.bytes, use: "voice", name: voice.label, languages: [voice.language] },
);

export const createVoice = (deps: VoiceDeps): Voice => {
    const { log } = deps;
    const progress = new Set<(model: string) => void>();
    const store =
        deps.store ??
        createVoiceModelStore({
            // Under cache/, since a model is content that downloads again, like dictation's.
            cacheDir: join(deps.cacheDir, "voices"),
            log,
            onChange: (model) => {
                for (const listener of progress) {
                    listener(model);
                }
                deps.modelsMoved?.();
            },
        });
    const voiceProcess = deps.process ?? createVoiceProcess({ log });

    // How many utterances each model is speaking right now, between their sentences included.
    const speaking = new Map<string, number>();

    let present: boolean | undefined;
    const isProvisioned = (): boolean => (present ??= deps.provisioned === undefined ? runtimePresent(log) : deps.provisioned());

    // The words to say and the language they are in. A reply short enough already is said as it is; a longer one is made
    // short by the job when a model is set for it, by its own opening lines otherwise; in the language the person asked in, so a question asked in Polish is answered
    // in Polish whatever the reply was written in.
    const wordsOf = async (request: SpeakRequest, preview: LocalVoice | undefined): Promise<{ readonly text: string; readonly language: string }> => {
        if (preview !== undefined) {
            return { text: speakableMarkdown(request.text, preview.language), language: preview.language };
        }
        const written = guessLanguage(request.text, request.lang);
        if (request.as !== "reply") {
            return { text: speakableMarkdown(request.text, written), language: written };
        }
        const language = request.asked === undefined ? written : guessLanguage(request.asked, written);
        const short = language === written ? spokenAsWritten(request.text, written) : undefined;
        if (short !== undefined) {
            return { text: short, language };
        }
        const composed = await deps
            .spokenReply?.({ reply: request.text, asked: request.asked, conversationId: request.conversationId, language })
            .catch((error: Error) => {
                log(`the spoken-reply job failed, saying the reply's opening instead: ${errorMessage(error)}`);
                return undefined;
            });
        const text = composed ?? spokenFallback(request.text, written);
        return { text, language: guessLanguage(text, language) };
    };

    // The model on disk, telling the listener how its download goes while they wait for the first word.
    const modelDir = async (voice: LocalVoice, events: SpeakEvents): Promise<string> => {
        const state = await store.state(voice.model);
        if (state.state === "ready") {
            return state.dir;
        }
        const tell = async (model: string): Promise<void> => {
            if (model !== voice.model.id) {
                return;
            }
            const now = await store.state(voice.model);
            if (now.state === "downloading") {
                events.status?.({ voice: voice.id, model: "downloading", received: now.received, total: now.total });
            }
        };
        const listener = (model: string): void => void tell(model);
        progress.add(listener);
        events.status?.({ voice: voice.id, model: "downloading", received: 0, total: voice.model.bytes });
        try {
            return await store.ensure(voice.model);
        } finally {
            progress.delete(listener);
        }
    };

    async function* speakLocal(voice: LocalVoice, sentences: readonly string[], speed: number, signal: AbortSignal, events: SpeakEvents): AsyncGenerator<VoiceChunk> {
        if (!isProvisioned()) {
            throw new VoiceUnprovisionedError();
        }
        const dir = await modelDir(voice, events);
        const spec = { kind: voice.model.kind, model: voice.model.id, dir, threads: THREADS };
        speaking.set(voice.model.id, (speaking.get(voice.model.id) ?? 0) + 1);
        try {
            for (const sentence of sentences) {
                if (signal.aborted) {
                    return;
                }
                const line = { text: sentence, sid: voice.sid, speed };
                yield await voiceProcess.say(spec, voice.kokoroLang === undefined ? line : { ...line, lang: voice.kokoroLang });
            }
        } finally {
            const left = (speaking.get(voice.model.id) ?? 1) - 1;
            if (left === 0) {
                speaking.delete(voice.model.id);
            } else {
                speaking.set(voice.model.id, left);
            }
        }
    }

    return {
        voices: async () => {
            const settings = await deps.settings();
            const installed = new Map<string, boolean>();
            for (const voice of LOCAL_VOICES) {
                if (!installed.has(voice.model.id)) {
                    installed.set(voice.model.id, (await store.state(voice.model)).state === "ready");
                }
            }
            const cloud = settings.cloud;
            const key = cloud === undefined ? undefined : await deps.secret(cloud.secret);
            const listing = {
                voices: LOCAL_VOICES.map((voice) => voiceInfo(voice, installed.get(voice.model.id))),
                defaults: { ...LOCAL_DEFAULTS },
                provisioned: isProvisioned(),
                ...(await connectionView(deps, settings.connection)),
            };
            return cloud === undefined
                ? listing
                : { ...listing, cloud: { provider: cloud.provider, ready: key !== undefined && key !== "", languages: [...CLOUD_VOICES[cloud.provider].languages] } };
        },
        async *speak (request, signal, events = {}) {
            const settings = await deps.settings();
            const preview = request.voice === undefined ? undefined : localVoice(request.voice);
            const words = await wordsOf(request, preview);
            if (words.text === "" || signal.aborted) {
                return;
            }
            const role = request.conversationId === undefined ? undefined : await deps.roleVoices?.(request.conversationId);
            let speaker = speakerFor(settings, words.language, { explicit: request.voice, role });
            events.spoken?.({ text: words.text, lang: words.language, voice: speakerId(speaker) });
            let sentences = sentencesOf(words.text);
            if (speaker.kind !== "local") {
                events.status?.({ voice: speakerId(speaker), model: "cloud" });
                const handover: Handover = { spoken: 0 };
                yield* speakAway(deps, speaker, sentences, { language: words.language, speed: settings.speed, conversationId: request.conversationId }, signal, handover);
                if (handover.why === undefined) {
                    return;
                }
                events.notice?.(handover.why);
                sentences = sentences.slice(handover.spoken);
                speaker = { kind: "local", voice: localDefault(words.language) };
            }
            yield* speakLocal(speaker.voice, sentences, settings.speed, signal, events);
        },
        models: async () => (isProvisioned() ? modelInfos(store, LISTED) : []),
        removeModel: async (id) => {
            const refused = await removeListed(store, LISTED, id, (model) => speaking.has(model.id));
            if (refused === undefined && voiceProcess.loaded(id) && speaking.size === 0) {
                // Its memory comes back only with the process; the next sentence starts one again.
                voiceProcess.close();
            }
            return refused;
        },
        close: () => voiceProcess.close(),
    };
};
