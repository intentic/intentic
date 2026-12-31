import { makes, type ModelKind } from "@intentic/sandbox-contract/models/endpoints/model-kinds";
import { modelPinKey, parsePinned } from "@intentic/sandbox-contract/models/model-pins";
import {
    type CloudVoiceProvider,
    CloudVoiceProviderSchema,
    type ConnectedModel,
    isCloudVoiceEngine,
    type VoicePicks,
    type VoiceSettings,
    voiceEngineOf,
} from "@intentic/sandbox-contract/schemas/voice";
import { formatFixed } from "@intentic/ui/format";

// The choices of the Voice settings (AgentVoice.vue): the pace, and who speaks and hears in this sandbox's place. Which voice
// speaks each language is voice/voiceChoices.ts.

/** What of the settings speaks beside this sandbox's own voices. */
type Away = Pick<VoiceSettings, `cloud` | `connection`>;

/** One option of a select: the value written, and the words shown. */
export interface Choice {
    readonly value: string;
    readonly label: string;
}

/** Proper names, the same in every language. */
export const PROVIDER_NAMES = {
    elevenlabs: `ElevenLabs`,
    cartesia: `Cartesia`,
    deepgram: `Deepgram`,
} as const satisfies Record<CloudVoiceProvider, string>;

// The secret name a newly picked provider starts on: the name its own documentation gives the key, so a key stored
// the obvious way is found without the owner typing anything.
const PROVIDER_SECRETS = {
    elevenlabs: `ELEVENLABS_API_KEY`,
    cartesia: `CARTESIA_API_KEY`,
    deepgram: `DEEPGRAM_API_KEY`,
} as const satisfies Record<CloudVoiceProvider, string>;

/** The paces offered; a speed set some other way (0.5–2) is offered beside them rather than shown as something else. */
const SPEEDS: readonly number[] = [0.8, 0.9, 1, 1.1, 1.25, 1.5];

/** The pace as a multiplier, written the reader's way ("1,25×" in Polish), with only the decimals it has. */
const speedLabel = (speed: number): string => `${formatFixed(speed, (String(speed).split(`.`)[1] ?? ``).length > 1 ? 2 : speed % 1 === 0 ? 0 : 1)}×`;

export const speedChoices = (current: number): Choice[] => {
    const speeds = SPEEDS.includes(current) ? SPEEDS : [...SPEEDS, current].toSorted((a, b) => a - b);
    return speeds.map((speed) => ({ value: String(speed), label: speedLabel(speed) }));
};

// A pick naming a provider that no longer speaks would be passed over by the daemon in silence, and go on being listed
// here as if it spoke; dropped with the provider instead.
const keptFor = (voices: VoicePicks, speaker: CloudVoiceProvider | `connected` | undefined): VoicePicks =>
    Object.fromEntries(
        Object.entries(voices).filter(([, voice]) => {
            const engine = voiceEngineOf(voice);
            return (engine !== `connected` && !isCloudVoiceEngine(engine)) || engine === speaker;
        }),
    );

/** A connection's models of one kind, as a group of a select: each valued `<provider>:<model>`, as a model pin is keyed. */
export interface ConnectionModels {
    readonly provider: string;
    readonly label: string;
    readonly models: readonly Choice[];
}

interface Listed {
    readonly value: string;
    readonly label: string;
    readonly produces?: readonly string[];
}

/**
 * The connections that serve a kind of model, with the models. A setting naming one a connection no longer lists (or whose
 * list was not read yet) keeps it as an option, so the select still says what is set.
 */
export const connectionsMaking = (
    kind: ModelKind,
    endpoints: readonly { readonly id: string; readonly label: string }[],
    others: Readonly<Record<string, readonly Listed[]>>,
    set: ConnectedModel | undefined,
): ConnectionModels[] => {
    const groups = endpoints.map(({ id, label }) => {
        const listed = (others[id] ?? []).filter((option) => makes(option, kind)).map((option) => ({ value: modelPinKey({ provider: id, model: option.value }), label: option.label }));
        const key = set?.provider === id ? modelPinKey(set) : undefined;
        return { provider: id, label, models: key === undefined || listed.some((choice) => choice.value === key) ? listed : [...listed, { value: key, label: set?.model ?? `` }] };
    });
    const gone = set !== undefined && !endpoints.some((endpoint) => endpoint.id === set.provider);
    return [
        ...groups.filter((group) => group.models.length > 0),
        ...(gone ? [{ provider: set.provider, label: set.provider, models: [{ value: modelPinKey(set), label: set.model }] }] : []),
    ];
};

/** What the speaking select shows as chosen: a connection's model, a service, or nothing. */
export const speakerValue = ({ connection, cloud }: Away): string => (connection === undefined ? (cloud?.provider ?? ``) : modelPinKey(connection));

/** The settings with what speaks them changed: a connection's model or a service, in place of any other, or neither. */
export const withSpeaker = (settings: VoiceSettings, chosen: string): VoiceSettings => {
    if (chosen === speakerValue(settings)) {
        return settings;
    }
    const { cloud: _service, connection: _connection, ...rest } = settings;
    const service = CloudVoiceProviderSchema.safeParse(chosen);
    if (service.success) {
        // Model and voice ids are each provider's own, so a new one starts on its defaults.
        return {
            ...rest,
            voices: keptFor(settings.voices, service.data),
            cloud: { provider: service.data, secret: PROVIDER_SECRETS[service.data], model: ``, voice: `` },
        };
    }
    const connected = parsePinned(chosen);
    if (connected === undefined) {
        return { ...rest, voices: keptFor(settings.voices, undefined) };
    }
    return { ...rest, voices: keptFor(settings.voices, `connected`), connection: { provider: connected.provider, model: connected.model, voice: `` } };
};

/** The settings with the connection's voice changed. */
export const withConnectedVoice = (settings: VoiceSettings, voice: string): VoiceSettings => {
    const { connection } = settings;
    const trimmed = voice.trim();
    return connection === undefined || connection.voice === trimmed ? settings : { ...settings, connection: { ...connection, voice: trimmed } };
};

/** The settings with what writes down dictation changed; empty is this sandbox's own model. */
export const withDictation = (settings: VoiceSettings, chosen: string): VoiceSettings => {
    const connected = parsePinned(chosen);
    const { dictation: _replaced, ...rest } = settings;
    return connected === undefined ? rest : { ...rest, dictation: { provider: connected.provider, model: connected.model } };
};

/** The settings with one of the provider's fields changed; a secret is a name, so an emptied one is not written. */
export const withCloudField = (settings: VoiceSettings, field: `secret` | `model` | `voice`, value: string): VoiceSettings => {
    const cloud = settings.cloud;
    const trimmed = value.trim();
    if (cloud === undefined || cloud[field] === trimmed || (field === `secret` && trimmed === ``)) {
        return settings;
    }
    return { ...settings, cloud: { ...cloud, [field]: trimmed } };
};
