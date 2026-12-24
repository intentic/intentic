import { errorMessage } from "@intentic/base/errors";
import type { CloudVoiceProvider, ConnectedVoice, VoicesView } from "@intentic/sandbox-contract/schemas/voice";
import { CLOUD_CHUNK_CHARS, type CloudVoiceAdapter, CloudVoiceError, type HttpFetch, type VoiceChunk } from "./cloud-voices.js";
import { speakConnected, type VoiceServer } from "./connected-voice.js";

// An utterance said by a provider: a model on one of the owner's connections, or a speech service with an adapter of its
// own. Its text passes the privacy shield first, what it cost is told afterwards, and whatever stops it part way hands the
// rest back for this machine's voice to say (voice.ts).

// A connection a voice setting names, as it stands now: where to ask it, and what it publishes for the model.
export interface VoiceConnection {
    readonly server: VoiceServer;
    // Whether it lists the model named; a connection that lists nothing yet is asked anyway.
    readonly listed: boolean;
    readonly voices: readonly string[];
}

// Text about to leave this machine to be spoken: who would read it, and for which conversation.
export interface SpeechEgress {
    readonly provider: string;
    readonly text: string;
    readonly conversationId: string | undefined;
}

// What a provider spoke, for the ledger: `generations` are the ids its requests can be priced by, where it names them.
export interface VoiceSpend {
    readonly provider: string;
    readonly model: string;
    readonly conversationId: string | undefined;
    readonly durationMs: number;
    readonly generations: readonly string[];
}

export interface AwayVoiceDeps {
    readonly log: (message: string) => void;
    // A stored secret's value by name, for a provider's key.
    readonly secret: (name: string) => Promise<string | undefined>;
    // The connection a setting names by its provider id; undefined once its card is gone. Absent, nothing is connected.
    readonly connection?: (voice: Pick<ConnectedVoice, "provider" | "model">) => Promise<VoiceConnection | undefined>;
    // Whether text may be read by a provider as it is. Speech can carry no token (one would be read aloud), so a text the
    // privacy shield would mask is spoken here instead. A throw keeps it here too: what leaves cannot be taken back.
    readonly mayLeave?: (egress: SpeechEgress) => Promise<boolean>;
    readonly spent?: (spend: VoiceSpend) => void;
    // Injectable for tests.
    readonly fetch?: HttpFetch;
}

// Who speaks an utterance that is not said on this machine.
export type AwaySpeaker =
    | { readonly kind: "connected"; readonly connection: ConnectedVoice }
    | {
          readonly kind: "cloud";
          readonly provider: CloudVoiceProvider;
          readonly adapter: CloudVoiceAdapter;
          readonly voice: string;
          readonly model: string;
          readonly secret: string;
      };

// One utterance's away voice, ready to be asked: its name, who reads the text, and how to have a stretch spoken.
interface AwayVoice {
    readonly label: string;
    readonly provider: string;
    readonly model: string;
    readonly say: (text: string, language: string, speed: number, signal: AbortSignal) => AsyncIterable<VoiceChunk>;
    readonly generations: readonly string[];
}

// What a failed or kept utterance's rest is handed on with: how many sentences were fully spoken, and the words said
// about it.
export interface Handover {
    spoken: number;
    why?: string;
}

// Its name before it was reached, for a failure to be said about.
const awayLabel = (speaker: AwaySpeaker): string => (speaker.kind === "cloud" ? speaker.adapter.label : speaker.connection.model);

// Sentences grouped up to a provider request's size, in order.
const groupsOf = (sentences: readonly string[], limit: number): string[][] => {
    const groups: string[][] = [];
    let size = 0;
    for (const sentence of sentences) {
        const last = groups.at(-1);
        if (last !== undefined && size + sentence.length <= limit) {
            last.push(sentence);
            size += sentence.length + 1;
        } else {
            groups.push([sentence]);
            size = sentence.length;
        }
    }
    return groups;
};

const connectedVoice = async (deps: AwayVoiceDeps, { provider, model, voice }: ConnectedVoice): Promise<AwayVoice> => {
    const connection = await deps.connection?.({ provider, model });
    if (connection === undefined) {
        throw new CloudVoiceError("its connection is gone from this sandbox");
    }
    const generations: string[] = [];
    // The first voice the model publishes; `alloy` where it publishes none, which every server modelled on OpenAI's takes.
    const name = voice === "" ? (connection.voices[0] ?? "alloy") : voice;
    return {
        label: connection.server.label,
        provider,
        model,
        generations,
        say: (text, _language, speed, signal) =>
            speakConnected(connection.server, { text, model, voice: name, speed, signal, onGeneration: (id) => generations.push(id) }),
    };
};

const serviceVoice = async (deps: AwayVoiceDeps, speaker: Extract<AwaySpeaker, { kind: "cloud" }>): Promise<AwayVoice> => {
    const key = await deps.secret(speaker.secret);
    if (key === undefined || key === "") {
        throw new CloudVoiceError(`the secret ${speaker.secret} holding its key is not stored`);
    }
    return {
        label: speaker.adapter.label,
        provider: speaker.provider,
        model: speaker.model === "" ? "default" : speaker.model,
        generations: [],
        say: (text, language, speed, signal) =>
            speaker.adapter.speak({ text, language, voice: speaker.voice, model: speaker.model, speed, key, signal }, deps.fetch ?? ((url, init) => fetch(url, init))),
    };
};

const awayVoice = (deps: AwayVoiceDeps, speaker: AwaySpeaker): Promise<AwayVoice> =>
    speaker.kind === "connected" ? connectedVoice(deps, speaker.connection) : serviceVoice(deps, speaker);

/**
 * A provider's audio, a request per group of sentences. It ends with `handover.why` set where the rest is the local
 * voice's to say: the shield kept the text here, or the provider failed, part way through included.
 */
export async function* speakAway(
    deps: AwayVoiceDeps,
    speaker: AwaySpeaker,
    sentences: readonly string[],
    said: { readonly language: string; readonly speed: number; readonly conversationId: string | undefined },
    signal: AbortSignal,
    handover: Handover,
): AsyncGenerator<VoiceChunk> {
    const from = Date.now();
    let voice: AwayVoice | undefined;
    try {
        voice = await awayVoice(deps, speaker);
        if ((await deps.mayLeave?.({ provider: voice.provider, text: sentences.join(" "), conversationId: said.conversationId })) === false) {
            handover.why = `The privacy shield found personal data in this, so this sandbox's own voice is speaking it instead of ${voice.label}.`;
            return;
        }
        for (const group of groupsOf(sentences, CLOUD_CHUNK_CHARS)) {
            if (signal.aborted) {
                return;
            }
            yield* voice.say(group.join(" "), said.language, said.speed, signal);
            handover.spoken += group.length;
        }
    } catch (error) {
        if (signal.aborted) {
            return;
        }
        const label = voice?.label ?? awayLabel(speaker);
        const message = errorMessage(error);
        deps.log(`${label} could not speak, this sandbox's voice takes over: ${message}`);
        handover.why = `${label} could not speak (${message}), so this sandbox's own voice is speaking instead.`;
    } finally {
        if (voice !== undefined && (handover.spoken > 0 || voice.generations.length > 0)) {
            deps.spent?.({ provider: voice.provider, model: voice.model, conversationId: said.conversationId, durationMs: Date.now() - from, generations: voice.generations });
        }
    }
}

/** What the settings page needs to know of the connection that speaks: whether it can be asked, and its voices. */
export const connectionView = async (deps: AwayVoiceDeps, connection: ConnectedVoice | undefined): Promise<Pick<VoicesView, "connection">> => {
    if (connection === undefined) {
        return {};
    }
    const { provider, model } = connection;
    const held = await deps.connection?.({ provider, model });
    return {
        connection: { provider, model, label: held?.server.label ?? provider, ready: held?.listed === true, voices: [...(held?.voices ?? [])] },
    };
};
