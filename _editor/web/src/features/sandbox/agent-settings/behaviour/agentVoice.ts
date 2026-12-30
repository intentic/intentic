import { makes, type ModelKind } from "@intentic/sandbox-contract/models/endpoints/model-kinds";
import { modelPinKey, parsePinned } from "@intentic/sandbox-contract/models/model-pins";
import {
    type CloudVoice,
    type CloudVoiceProvider,
    CloudVoiceProviderSchema,
    CONNECTED_VOICE,
    type ConnectedModel,
    isCloudVoiceEngine,
    VOICE_ID,
    type VoiceId,
    type VoiceInfo,
    type VoicePicks,
    type VoiceSettings,
    type VoicesView,
    voiceEngineOf,
    voiceNameOf,
} from "@intentic/sandbox-contract/schemas/voice";
import { formatCount, formatFixed } from "@intentic/ui/format";
import { t } from "@intentic/ui/i18n";

// The choices of the Voice card and of a role's own voice (roles/speaks/RoleByVoice.vue), worked out from the sandbox's answer to GET /speech/voices and the voice settings
// (schemas/voice.ts). What speaks a language follows the daemon's own rule (speech/voice/voice.ts `speakerFor`): the
// owner's pick for it, else a model on one of their connections, else their speech service where it speaks the language,
// else this sandbox's default for it.

/** What of the settings speaks beside this sandbox's own voices. */
type Away = Pick<VoiceSettings, `cloud` | `connection`>;

/** The picks being made, and what speaks a language without one. The voice settings are such; so is a role over them. */
export interface Speaking extends Away {
    readonly voices: VoicePicks;
    /** For a role's picks, the sandbox's own: they speak every language the role says nothing about. */
    readonly under?: VoicePicks;
}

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

// What speaks a language no local voice does, as the daemon falls back.
const FALLBACK_LANGUAGE = `en`;

/** `pl-PL` → `pl`: the language a voice speaks, from a locale tag. */
const primaryLanguage = (tag: string): string => (tag.split(`-`)[0] ?? tag).toLowerCase();

/** A language's name in the reader's language, capitalised for a list ("Polish", "Polski"). */
const languageName = (language: string, locale: string): string => {
    const name = new Intl.DisplayNames([locale], { type: `language` }).of(language) ?? language;
    return name.charAt(0).toLocaleUpperCase(locale) + name.slice(1);
};

/** The pace as a multiplier, written the reader's way ("1,25×" in Polish), with only the decimals it has. */
const speedLabel = (speed: number): string => `${formatFixed(speed, (String(speed).split(`.`)[1] ?? ``).length > 1 ? 2 : speed % 1 === 0 ? 0 : 1)}×`;

export const speedChoices = (current: number): Choice[] => {
    const speeds = SPEEDS.includes(current) ? SPEEDS : [...SPEEDS, current].toSorted((a, b) => a - b);
    return speeds.map((speed) => ({ value: String(speed), label: speedLabel(speed) }));
};

// The provider's languages, only while the voices read and the settings agree on which provider it is: a read from
// before the provider changed speaks for the old one.
const cloudLanguages = (view: VoicesView | undefined, cloud: CloudVoice | undefined): readonly string[] =>
    view?.cloud !== undefined && cloud !== undefined && view.cloud.provider === cloud.provider ? view.cloud.languages : [];

// What the owner set to speak a language: a connection's model, taken to speak every one, or their service where it does.
const awaySpeaker = (view: VoicesView | undefined, { cloud, connection }: Away, language: string): `connection` | CloudVoice | undefined =>
    connection !== undefined ? `connection` : cloud !== undefined && cloudLanguages(view, cloud).includes(language) ? cloud : undefined;

/** Every language something can speak: this sandbox's voices', and the speech service's. */
export const languageChoices = (view: VoicesView, away: Away, locale: string): Choice[] =>
    [...new Set([...Object.keys(view.defaults), ...cloudLanguages(view, away.cloud)])]
        .map((language) => ({ value: language, label: languageName(language, locale) }))
        .toSorted((a, b) => a.label.localeCompare(b.label, locale));

/** The language the card opens on: the reader's own where something speaks it, English otherwise. */
export const initialLanguage = (choices: readonly Choice[], locale: string): string => {
    const own = primaryLanguage(locale);
    return choices.some((choice) => choice.value === own) ? own : FALLBACK_LANGUAGE;
};

/** A provider's voice as an id, `<provider>/default` for its own default; undefined for a name the id cannot carry. */
const cloudVoiceId = (provider: CloudVoiceProvider, name: string): VoiceId | undefined => {
    const id = `${provider}/${name === `` ? `default` : name}`;
    return VOICE_ID.test(id) ? id : undefined;
};

const genderWord = (gender: NonNullable<VoiceInfo[`gender`]>): string =>
    gender === `female` ? t(`sandbox.agentVoice.female`) : t(`sandbox.agentVoice.male`);

/** A local voice as a person tells it apart: "Heart · US · female". */
const localVoiceLabel = (info: VoiceInfo): string =>
    [info.label, info.accent, info.gender === undefined ? undefined : genderWord(info.gender)].filter((part) => part !== undefined).join(` · `);

// Decimal megabytes, the size a download is quoted in: Kokoro is "350 MB", as its release lists it.
const downloadSize = (bytes: number): string => `${formatCount(Math.round(bytes / 1_000_000))} MB`;

// A voice whose model is not here yet says what the first preview of it costs.
const localChoiceLabel = (info: VoiceInfo): string =>
    info.installed === false && info.bytes !== undefined
        ? t(`sandbox.agentVoice.downloads`, { voice: localVoiceLabel(info), size: downloadSize(info.bytes) })
        : localVoiceLabel(info);

const awayVoiceLabel = (provider: string, name: string): string =>
    name === `` || name === `default`
        ? t(`sandbox.agentVoice.providerDefault`, { provider })
        : t(`sandbox.agentVoice.providerVoice`, { provider, voice: name });

// The connection by the name the daemon reads it under, and its provider id until that read lands.
const connectionLabel = (view: VoicesView | undefined): string => view?.connection?.label ?? t(`sandbox.agentVoice.connection`);

/** Any voice id in words: a connection's, a service's, or one of this sandbox's by its name, accent and gender. */
const voiceLabel = (id: VoiceId, view: VoicesView | undefined, connected = ``): string => {
    const engine = voiceEngineOf(id);
    if (engine === `connected`) {
        return awayVoiceLabel(connectionLabel(view), connected);
    }
    if (isCloudVoiceEngine(engine)) {
        return awayVoiceLabel(PROVIDER_NAMES[engine], voiceNameOf(id));
    }
    const info = view?.voices.find((voice) => voice.id === id);
    return info === undefined ? voiceNameOf(id) : localVoiceLabel(info);
};

/** What speaks a language nobody picked a voice for. */
export const defaultVoiceFor = (view: VoicesView, speaking: Omit<Speaking, `voices`>, language: string): VoiceId | undefined => {
    const under = speaking.under?.[language];
    if (under !== undefined) {
        return under;
    }
    const speaker = awaySpeaker(view, speaking, language);
    if (speaker === `connection`) {
        return CONNECTED_VOICE;
    }
    return speaker === undefined ? (view.defaults[language] ?? view.defaults[FALLBACK_LANGUAGE]) : cloudVoiceId(speaker.provider, speaker.voice);
};

// The default's own name inside "Default (…)": the provider by name alone, so the option does not nest brackets.
const defaultLabel = (view: VoicesView, speaking: Speaking, language: string): string => {
    const fallback = defaultVoiceFor(view, speaking, language);
    if (fallback === undefined) {
        return ``;
    }
    const engine = voiceEngineOf(fallback);
    const named = speaking.connection?.voice ?? ``;
    if (engine === `connected` && named === ``) {
        return connectionLabel(view);
    }
    if (isCloudVoiceEngine(engine) && voiceNameOf(fallback) === `default`) {
        return PROVIDER_NAMES[engine];
    }
    return voiceLabel(fallback, view, named);
};

// The service's own default and the voice the settings name, as choices for a language it speaks. A connection needs none:
// it speaks every language nobody picked a voice for, which the default says already.
const serviceChoices = (view: VoicesView, away: Away, language: string): Choice[] => {
    const cloud = awaySpeaker(view, away, language);
    if (cloud === undefined || cloud === `connection`) {
        return [];
    }
    const own = cloud.voice === `` ? undefined : cloudVoiceId(cloud.provider, cloud.voice);
    return [
        { value: `${cloud.provider}/default`, label: awayVoiceLabel(PROVIDER_NAMES[cloud.provider], ``) },
        ...(own === undefined ? [] : [{ value: own, label: awayVoiceLabel(PROVIDER_NAMES[cloud.provider], cloud.voice) }]),
    ];
};

/**
 * The voices a language can be given, in the order the card offers them: the default (which writes no pick), the
 * service's default and the voice the settings name, where the service speaks the language, then this sandbox's own. A
 * pick none of those covers (a voice since dropped) is kept as an option, so the select still says it.
 */
export const voiceChoices = (view: VoicesView, speaking: Speaking, language: string): Choice[] => {
    const choices: Choice[] = [
        { value: ``, label: t(`sandbox.agentVoice.defaultVoice`, { voice: defaultLabel(view, speaking, language) }) },
        ...serviceChoices(view, speaking, language),
        ...view.voices.filter((info) => info.languages.includes(language)).map((info) => ({ value: info.id, label: localChoiceLabel(info) })),
    ];
    const picked = speaking.voices[language];
    if (picked !== undefined && !choices.some((choice) => choice.value === picked)) {
        choices.push({ value: picked, label: voiceLabel(picked, view, speaking.connection?.voice) });
    }
    return choices;
};

/** One language the owner picked a voice for, as the list under the picker shows it. */
export interface PickedVoice {
    readonly language: string;
    readonly languageLabel: string;
    readonly voice: VoiceId;
    readonly voiceLabel: string;
}

export const pickedVoices = (speaking: Pick<Speaking, `voices` | `connection`>, view: VoicesView | undefined, locale: string): PickedVoice[] =>
    Object.entries(speaking.voices)
        .map(([language, voice]) => ({
            language,
            languageLabel: languageName(language, locale),
            voice,
            voiceLabel: voiceLabel(voice, view, speaking.connection?.voice),
        }))
        .toSorted((a, b) => a.languageLabel.localeCompare(b.languageLabel, locale));

/** The picks with this language's set to `voice`, or removed when `voice` is empty (the default). */
export const withVoiceFor = (voices: VoicePicks, language: string, voice: string): VoicePicks => {
    const kept = Object.fromEntries(Object.entries(voices).filter(([held]) => held !== language));
    if (voice === ``) {
        return kept;
    }
    // A value the select did not offer is not a voice; the picks stay as they were.
    if (!VOICE_ID.test(voice)) {
        return { ...voices };
    }
    kept[language] = voice;
    return kept;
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

// What a preview says, in the language it previews, since a voice reading another language's words is no preview of
// it. Each says what the voice is for; a language not written here hears the English one.
const SAMPLES = new Map([
    [`en`, `Hello. This is how I sound when I answer you out loud.`],
    [`pl`, `Cześć. Tak brzmię, kiedy odpowiadam ci na głos.`],
    [`de`, `Hallo. So klinge ich, wenn ich dir laut antworte.`],
    [`es`, `Hola. Así sueno cuando te respondo en voz alta.`],
    [`fr`, `Bonjour. Voici ma voix quand je te réponds à voix haute.`],
    [`it`, `Ciao. Ecco come suono quando ti rispondo ad alta voce.`],
    [`pt`, `Olá. É assim que eu soo quando te respondo em voz alta.`],
    [`nl`, `Hallo. Zo klink ik als ik je hardop antwoord.`],
    [`cs`, `Ahoj. Takhle zním, když ti odpovídám nahlas.`],
    [`sk`, `Ahoj. Takto znie môj hlas, keď ti odpovedám nahlas.`],
    [`sv`, `Hej. Så här låter jag när jag svarar dig högt.`],
    [`da`, `Hej. Sådan lyder jeg, når jeg svarer dig højt.`],
    [`no`, `Hei. Slik høres jeg ut når jeg svarer deg høyt.`],
    [`fi`, `Hei. Tältä kuulostan, kun vastaan sinulle ääneen.`],
    [`ru`, `Привет. Так звучит мой голос, когда я отвечаю тебе вслух.`],
    [`uk`, `Привіт. Ось так звучить мій голос, коли я відповідаю тобі вголос.`],
    [`hu`, `Szia. Így hangzom, amikor hangosan válaszolok neked.`],
    [`ro`, `Salut. Așa sun când îți răspund cu voce tare.`],
    [`tr`, `Merhaba. Sana sesli yanıt verdiğimde sesim böyle duyulur.`],
    [`el`, `Γεια σου. Έτσι ακούγομαι όταν σου απαντώ φωναχτά.`],
    [`ca`, `Hola. Així sono quan et responc en veu alta.`],
    [`id`, `Halo. Beginilah suaraku saat aku menjawabmu dengan lantang.`],
    [`vi`, `Xin chào. Đây là giọng của tôi khi tôi trả lời bạn thành tiếng.`],
    [`ar`, `مرحبًا. هكذا يبدو صوتي عندما أجيبك بصوت عالٍ.`],
    [`hi`, `नमस्ते। बोलकर जवाब देते समय मेरी आवाज़ ऐसी सुनाई देती है।`],
    [`ja`, `こんにちは。声で答えるときは、こんなふうに聞こえます。`],
    [`zh`, `你好。我大声回答你的时候，听起来就是这样。`],
    [`ko`, `안녕하세요. 소리 내어 대답할 때 제 목소리는 이렇게 들려요.`],
]);

export const sampleSentence = (language: string): string => SAMPLES.get(language) ?? SAMPLES.get(FALLBACK_LANGUAGE) ?? ``;
