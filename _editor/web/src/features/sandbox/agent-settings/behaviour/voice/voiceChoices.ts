import {
    CONNECTED_VOICE,
    type CloudVoice,
    type CloudVoiceProvider,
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
import { formatCount } from "@intentic/ui/format";
import { t } from "@intentic/ui/i18n";
import { PROVIDER_NAMES } from "../agentVoice";

// Which languages the voice list has a line for, and which voices each can be given, worked out from the sandbox's answer
// to GET /speech/voices and the picks being made: the sandbox's own (AgentVoice.vue) or a role's over them
// (roles/speaks/RoleByVoice.vue). What speaks a language follows the daemon's own rule (speech/voice/voice.ts
// `speakerFor`): the pick for it, else a model on a connection, else the speech service where it speaks the language, else
// this sandbox's default for it.

/** What of the settings speaks beside this sandbox's own voices. */
type Away = Pick<VoiceSettings, `cloud` | `connection`>;

/** The picks being made, and what speaks a language without one. The voice settings are such; so is a role over them. */
export interface Speaking extends Away {
    readonly voices: VoicePicks;
    /** For a role's picks, the sandbox's own: they speak every language the role says nothing about. */
    readonly under?: VoicePicks;
}

/** One voice, as a person tells it from the others. */
export interface VoiceChoice {
    readonly id: VoiceId;
    readonly name: string;
    /** What tells it from its namesakes: where it sounds from (where the language has several) and its gender, or the voice
     *  a provider was told to use. */
    readonly about: string | undefined;
    /** The model the first word of it has to fetch, while that is not on this sandbox. */
    readonly download: { readonly model: string; readonly bytes: number } | undefined;
}

export interface VoiceGroup {
    /** Left out where there is one kind of voice, which needs no heading. */
    readonly label: string | undefined;
    /** The heading says what its voices are, so their lines are their names. */
    readonly sorted: boolean;
    readonly voices: readonly VoiceChoice[];
}

/** What one language can be spoken by, and is. */
export interface LanguageVoices {
    readonly groups: readonly VoiceGroup[];
    /** What speaks it with nothing picked. */
    readonly usual: VoiceId | undefined;
    /** What speaks it now: the pick, else the usual one. */
    readonly now: VoiceChoice | undefined;
}

export interface Language {
    readonly language: string;
    readonly label: string;
}

// What speaks a language no local voice does, as the daemon falls back.
const FALLBACK_LANGUAGE = `en`;

const capitalised = (name: string, locale: string): string => name.charAt(0).toLocaleUpperCase(locale) + name.slice(1);

/** A language's name in the reader's language, capitalised for a list: "Polish", and with a region "British English". */
const languageName = (tag: string, locale: string): string => capitalised(new Intl.DisplayNames([locale], { type: `language` }).of(tag) ?? tag, locale);

/** The languages a reader uses, as the languages voices speak (`pl-PL` → `pl`): the editor's first, then their browser's. */
export const readersLanguages = (locale: string, browser: readonly string[]): string[] => [
    ...new Set([locale, ...browser].map((tag) => (tag.split(`-`)[0] ?? tag).toLowerCase())),
];

// The provider's languages, only while the voices read and the settings agree on which provider it is: a read from
// before the provider changed speaks for the old one.
const cloudLanguages = (view: VoicesView, cloud: CloudVoice | undefined): readonly string[] =>
    view.cloud !== undefined && cloud !== undefined && view.cloud.provider === cloud.provider ? view.cloud.languages : [];

// Every language something can speak: this sandbox's voices, and the speech service.
const spokenLanguages = (view: VoicesView, away: Away): ReadonlySet<string> => new Set([...Object.keys(view.defaults), ...cloudLanguages(view, away.cloud)]);

const byLabel =
    (locale: string) =>
    (a: Language, b: Language): number =>
        a.label.localeCompare(b.label, locale);

/**
 * The languages with a line of their own: the reader's, which are theirs to hear without asking, then every other one
 * given a voice or `added` on this visit. Until the voices are read, all of the reader's stand; then those something speaks.
 */
export const listedLanguages = (
    view: VoicesView | undefined,
    speaking: Speaking,
    { reader, added, locale }: { readonly reader: readonly string[]; readonly added: readonly string[]; readonly locale: string },
): Language[] => {
    const spoken = view === undefined ? undefined : spokenLanguages(view, speaking);
    const named = (language: string): Language => ({ language, label: languageName(language, locale) });
    const own = reader.filter((language) => spoken === undefined || spoken.has(language) || speaking.voices[language] !== undefined);
    const others = [...new Set([...Object.keys(speaking.voices), ...added])].filter((language) => !own.includes(language));
    return [...own.map(named), ...others.map(named).toSorted(byLabel(locale))];
};

/** The languages without a line, for the list's own Add. */
export const unlistedLanguages = (view: VoicesView, away: Away, listed: readonly Language[], locale: string): Language[] =>
    [...spokenLanguages(view, away)]
        .filter((language) => !listed.some((line) => line.language === language))
        .map((language) => ({ language, label: languageName(language, locale) }))
        .toSorted(byLabel(locale));

/** A provider's voice as an id, `<provider>/default` for its own default; undefined for a name the id cannot carry. */
const cloudVoiceId = (provider: CloudVoiceProvider, name: string): VoiceId | undefined => {
    const id = `${provider}/${name === `` ? `default` : name}`;
    return VOICE_ID.test(id) ? id : undefined;
};

// What the owner set to speak a language: a connection's model, taken to speak every one, or their service where it does.
const awaySpeaker = (view: VoicesView, { cloud, connection }: Away, language: string): `connection` | CloudVoice | undefined =>
    connection !== undefined ? `connection` : cloud !== undefined && cloudLanguages(view, cloud).includes(language) ? cloud : undefined;

/** What speaks a language nobody picked a voice for. */
const defaultVoiceFor = (view: VoicesView, speaking: Omit<Speaking, `voices`>, language: string): VoiceId | undefined => {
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

const genderWord = (gender: VoiceInfo[`gender`]): string | undefined => {
    switch (gender) {
        case undefined:
            return undefined;
        case `female`:
            return t(`sandbox.agentVoice.female`);
        case `male`:
            return t(`sandbox.agentVoice.male`);
    }
};

// "US · male", of the parts there are.
const joined = (...parts: readonly (string | undefined)[]): string | undefined => parts.filter((part) => part !== undefined).join(` · `) || undefined;

const localChoice = (info: VoiceInfo, accented: boolean): VoiceChoice => ({
    id: info.id,
    name: info.label,
    about: joined(accented ? info.accent : undefined, genderWord(info.gender)),
    download: info.installed === false && info.model !== undefined && info.bytes !== undefined ? { model: info.model, bytes: info.bytes } : undefined,
});

// A voice made elsewhere, by whose it is, and by its own name where the settings or the pick give one. A pick this sandbox
// no longer has is said by what is left of it, its id.
const otherChoice = (id: VoiceId, view: VoicesView, { connection }: Away): VoiceChoice => {
    const engine = voiceEngineOf(id);
    const said = (name: string, voice = ``): VoiceChoice => ({
        id,
        name,
        about: voice === `` || voice === `default` ? undefined : voice,
        download: undefined,
    });
    if (engine === `connected`) {
        return said(view.connection?.label ?? t(`sandbox.agentVoice.connection`), connection?.voice);
    }
    return isCloudVoiceEngine(engine) ? said(PROVIDER_NAMES[engine], voiceNameOf(id)) : said(voiceNameOf(id));
};

// The voices made elsewhere a language can be given: the connection's, or the service's default and the one the settings name.
const awayVoices = (view: VoicesView, away: Away, language: string): VoiceId[] => {
    const speaker = awaySpeaker(view, away, language);
    if (speaker === undefined) {
        return [];
    }
    return speaker === `connection` ? [CONNECTED_VOICE] : [cloudVoiceId(speaker.provider, ``), cloudVoiceId(speaker.provider, speaker.voice)].filter((id) => id !== undefined);
};

// From here on a list is read by its headings (English has 28 voices, Chinese eight); a shorter one line by line.
const SORTED_FROM = 8;

// This sandbox's voices of one language: as they are while they are few, else by where they sound from and their gender.
const localGroups = (infos: readonly VoiceInfo[], language: string, locale: string): VoiceGroup[] => {
    const accented = new Set(infos.map((info) => info.accent)).size > 1;
    if (infos.length < SORTED_FROM) {
        return infos.length === 0 ? [] : [{ label: undefined, sorted: false, voices: infos.map((info) => localChoice(info, accented)) }];
    }
    const heading = ({ accent, gender }: VoiceInfo): string =>
        capitalised(joined(accented ? languageName(accent === undefined ? language : `${language}-${accent}`, locale) : undefined, genderWord(gender)) ?? ``, locale);
    return [...Map.groupBy(infos, heading)].map(([label, held]) => ({
        label: label === `` ? undefined : label,
        sorted: true,
        voices: held.map((info) => localChoice(info, accented)),
    }));
};

/**
 * The voices a language can be given: those made elsewhere, then this sandbox's. The usual one leads its group. A voice
 * that is picked, or usual, and nothing here has any more is listed still, so the list always holds the one it is on.
 */
export const voicesFor = (view: VoicesView, speaking: Speaking, language: string, locale: string): LanguageVoices => {
    const usual = defaultVoiceFor(view, speaking, language);
    const picked = speaking.voices[language];
    const infos = view.voices.filter((info) => info.languages.includes(language));
    const here = new Set(infos.map((info) => info.id));
    const elsewhere = [...new Set([...awayVoices(view, speaking, language), usual, picked])]
        .filter((id) => id !== undefined)
        .filter((id) => !here.has(id))
        .map((id) => {
            // English standing in for a language no voice here speaks is still one of this sandbox's, with a name.
            const info = view.voices.find((voice) => voice.id === id);
            return info === undefined ? otherChoice(id, view, speaking) : localChoice(info, false);
        });

    const local = localGroups(infos, language, locale).map((group) =>
        group.label === undefined && elsewhere.length > 0 ? { ...group, label: t(`sandbox.agentVoice.thisSandbox`) } : group,
    );
    const groups = [...(elsewhere.length > 0 ? [{ label: undefined, sorted: false, voices: elsewhere }] : []), ...local].map((group) => ({
        ...group,
        voices: group.voices.toSorted((a, b) => Number(b.id === usual) - Number(a.id === usual)),
    }));
    return { groups, usual, now: groups.flatMap((group) => group.voices).find((voice) => voice.id === (picked ?? usual)) };
};

/** What one press of play fetches for all of these at once, where they share a model that is not here (Kokoro's voices do). */
export const sharedDownload = (groups: readonly VoiceGroup[]): number | undefined => {
    const [first, ...rest] = groups.flatMap((group) => group.voices).flatMap((voice) => voice.download ?? []);
    return first !== undefined && rest.length > 0 && rest.every((download) => download.model === first.model) ? first.bytes : undefined;
};

/** Decimal megabytes, the size a download is quoted in: Kokoro is "350 MB", as its release lists it. */
export const downloadSize = (bytes: number): string => `${formatCount(Math.round(bytes / 1_000_000))} MB`;

/** The picks with this language spoken by `voice`; by its usual one, which is no pick, the language's is dropped. */
export const withVoiceFor = (voices: VoicePicks, language: string, voice: VoiceId, usual: VoiceId | undefined): VoicePicks => {
    const others = Object.fromEntries(Object.entries(voices).filter(([held]) => held !== language));
    return voice === usual ? others : { ...others, [language]: voice };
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
