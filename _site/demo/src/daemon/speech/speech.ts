import {
    PARAKEET_LANGUAGES,
    SpeechClientMessageSchema,
    type SpeechModelInfo,
    type SpeechModelsView,
    type SpeechServerMessage,
    type SpeechStatus,
    speechEngineFor,
    speechLanguage,
    type SpeechWakeGrant,
} from "@intentic/sandbox-contract/schemas/speech";
import type { RawJsonOutput } from "@intentic/sandbox-contract/protocol/raw/raw-json-routes";
import type { VoiceInfo, VoicesView } from "@intentic/sandbox-contract/schemas/voice";
import { endpointIdOf } from "@intentic/sandbox-contract/models/agent-catalog";
import type { DemoSession, DemoSocket } from "../../transport";
import { currentSettings } from "../account/preferences";
import { frameJson } from "../machine/machineKit";

// Speech on the sandbox (the daemon's speech/ and voice/): dictation heard by a model on this machine, a wake word
// claimed by one device, and replies spoken back. The demo hears nothing, so dictation answers with phrases a person
// at this shop would plausibly say, a word at a time as the live stream does; speaking sends the audio's length in
// silence for the player's clock and, on the demo's side only, has the browser's own voice say the words.

// The dictation model is on disk here from the start, as on a provisioned sandbox; arming it loads it into memory.
const armed = new Set<string>();

export const speechStatus = (lang: string | undefined): SpeechStatus => {
    const language = speechLanguage(lang) ?? `en`;
    return { provisioned: true, model: `ready`, engine: speechEngineFor(language), loaded: armed.has(language) };
};

export const prepareSpeech = (lang: string | undefined): SpeechStatus => {
    armed.add(speechLanguage(lang) ?? `en`);
    return speechStatus(lang);
};

// The voices a sandbox speaks with, as the Voice settings list them: Kokoro's English and Spanish, some of Piper's one
// voice a model, none of them installed yet, which is how a fresh sandbox reads. Speaking itself is voiceSay.ts.
const KOKORO = { model: `kokoro-multi-lang-v1_0`, bytes: 349_894_751 };
type Told = Pick<VoiceInfo, `accent` | `gender`>;
const kokoro = (language: string, told: Told, names: readonly string[]): VoiceInfo[] =>
    names.map((name) => ({ id: `kokoro/${name}`, label: name.charAt(3).toUpperCase() + name.slice(4), languages: [language], ...told, ...KOKORO }));
const piper = (name: string, label: string, gender: NonNullable<VoiceInfo[`gender`]>, bytes: number): VoiceInfo => ({
    id: `piper/${name}`,
    label,
    languages: [name.slice(0, 2)],
    accent: name.slice(3, 5),
    gender,
    model: `vits-piper-${name}`,
    bytes,
});
const LOCAL_VOICES: readonly VoiceInfo[] = [
    ...kokoro(`en`, { accent: `US`, gender: `female` }, [`af_alloy`, `af_aoede`, `af_bella`, `af_heart`, `af_jessica`, `af_nicole`, `af_nova`, `af_sarah`]),
    ...kokoro(`en`, { accent: `US`, gender: `male` }, [`am_adam`, `am_echo`, `am_eric`, `am_fenrir`, `am_liam`, `am_michael`, `am_onyx`, `am_puck`]),
    ...kokoro(`en`, { accent: `GB`, gender: `female` }, [`bf_alice`, `bf_emma`, `bf_isabella`, `bf_lily`]),
    ...kokoro(`en`, { accent: `GB`, gender: `male` }, [`bm_daniel`, `bm_fable`, `bm_george`, `bm_lewis`]),
    ...kokoro(`es`, { gender: `female` }, [`ef_dora`]),
    ...kokoro(`es`, { gender: `male` }, [`em_alex`]),
    ...kokoro(`fr`, { gender: `female` }, [`ff_siwis`]),
    piper(`pl_PL-gosia-medium`, `Gosia`, `female`, 67_211_182),
    piper(`pl_PL-darkman-medium`, `Darkman`, `male`, 67_215_635),
    piper(`de_DE-thorsten-medium`, `Thorsten`, `male`, 67_214_254),
    piper(`de_DE-kerstin-low`, `Kerstin`, `female`, 67_107_768),
    piper(`cs_CZ-jirka-medium`, `Jirka`, `male`, 67_212_775),
    piper(`uk_UA-ukrainian_tts-medium`, `Ukrainian TTS`, `female`, 80_355_083),
    piper(`sv_SE-lisa-medium`, `Lisa`, `female`, 67_223_955),
    piper(`tr_TR-dfki-medium`, `DFKI`, `male`, 67_201_221),
];
const DEFAULTS = {
    en: `kokoro/af_heart`,
    es: `kokoro/ef_dora`,
    fr: `kokoro/ff_siwis`,
    pl: `piper/pl_PL-gosia-medium`,
    de: `piper/de_DE-thorsten-medium`,
    cs: `piper/cs_CZ-jirka-medium`,
    uk: `piper/uk_UA-ukrainian_tts-medium`,
    sv: `piper/sv_SE-lisa-medium`,
    tr: `piper/tr_TR-dfki-medium`,
};

// The voice models fetched on this visit, by the first word asked of a voice in them.
const fetched = new Set<string>();

/** The download a voice still waits on, and what to call once it is here; undefined for one that can speak now. */
export const voiceDownload = (id: string | undefined): { readonly bytes: number; readonly done: () => void } | undefined => {
    const { model, bytes } = LOCAL_VOICES.find((voice) => voice.id === id) ?? {};
    return model === undefined || bytes === undefined || fetched.has(model) ? undefined : { bytes, done: () => void fetched.add(model) };
};

// What the Voice settings read: the voices here, and where a model of a connection stands once one was chosen to speak or
// to write down dictation. The shop's own GPU box answers for both, with the few voices its speech model has.
export const voicesView = (): VoicesView => {
    const { connection, dictation } = currentSettings().voice ?? {};
    return {
        voices: LOCAL_VOICES.map((voice) => ({ ...voice, installed: voice.model !== undefined && fetched.has(voice.model) })),
        defaults: DEFAULTS,
        provisioned: true,
        ...(connection === undefined ? {} : { connection: { ...connection, label: endpointIdOf(connection.provider) ?? connection.provider, ready: true, voices: [`af_heart`, `am_michael`, `ef_dora`] } }),
        ...(dictation === undefined ? {} : { dictation: { ...dictation, label: endpointIdOf(dictation.provider) ?? dictation.provider, state: `ready` } }),
    };
};

// The models behind both, as Models ▸ Local models lists them: dictation's came with the image, somebody once dictated in
// Japanese, and nothing was spoken yet. Deleting one is real here: the list answers without it.
const speech: { models: readonly SpeechModelInfo[] } = {
    models: [
        { id: `parakeet`, use: `dictation`, name: `Parakeet`, languages: [...PARAKEET_LANGUAGES], bytes: 670_478_772, state: `ready`, builtIn: true },
        { id: `whisper`, use: `dictation`, name: `Whisper`, languages: [], bytes: 1_036_613_791, state: `ready` },
        { id: `kokoro-multi-lang-v1_0`, use: `voice`, name: `Kokoro`, languages: [`en`, `es`, `fr`, `hi`, `it`, `ja`, `pt`, `zh`], bytes: 349_894_751, state: `absent` },
    ],
};

export const speechModels = (): SpeechModelsView => ({ models: [...speech.models] });

export const removeSpeechModel = (id: string): SpeechModelsView => {
    speech.models = speech.models.filter((model) => model.id !== id || model.builtIn === true);
    return speechModels();
};

// What a person at acme-shop says to its agents, in turn; Polish for a Polish reader, English for everyone else.
const PHRASES = {
    en: [
        `Check why the checkout still shows free shipping to Germany.`,
        `Run the checkout tests again and tell me what failed.`,
        `Draft a reply to the supplier about the late September delivery.`,
        `Open a pull request with the shipping rate fix when the tests pass.`,
    ],
    pl: [
        `Sprawdź, dlaczego koszyk nadal pokazuje darmową wysyłkę do Niemiec.`,
        `Uruchom jeszcze raz testy koszyka i powiedz mi, co nie przeszło.`,
        `Przygotuj odpowiedź do dostawcy w sprawie spóźnionej dostawy.`,
    ],
} satisfies Readonly<Record<string, readonly string[]>>;
const heard = { next: 0 };

const phrase = (lang: string | undefined): string => {
    const list = speechLanguage(lang) === `pl` ? PHRASES.pl : PHRASES.en;
    const said = list[heard.next % list.length] ?? ``;
    heard.next += 1;
    return said;
};

export const transcribe = (lang: string | undefined): RawJsonOutput<`POST /speech/transcribe`> => ({ text: phrase(lang) });

// Two devices hearing the same wake word: the first to claim it acts, the others stay quiet for the hold it asked.
const LONE_WAKE_MS = 4_000;
const claim = { device: ``, until: 0 };

export const claimWake = (device: string, holdMs: number | undefined): SpeechWakeGrant => {
    const now = Date.now();
    if (claim.device !== device && claim.until > now) {
        return { granted: false };
    }
    claim.device = device;
    claim.until = now + (holdMs ?? LONE_WAKE_MS);
    return { granted: true };
};

// THE LIVE PHRASE STREAM (GET /speech/stream): status first, then for each phrase the device begins, its words as
// running guesses while it is spoken and the whole phrase once it ends.
const PARTIAL_MS = 380;

// One phrase being spoken: its words, how many the running guess has shown, and the clock showing the next.
interface LivePhrase {
    readonly words: readonly string[];
    shown: number;
    timer: ReturnType<typeof setInterval> | undefined;
}

const streamFrame = (message: SpeechServerMessage): string => JSON.stringify(message);

export const speechStreamSession: DemoSession = (socket: DemoSocket) => {
    const lang = new URL(socket.url).searchParams.get(`lang`) ?? undefined;
    const guesses = new URL(socket.url).searchParams.get(`guesses`) !== `0`;
    armed.add(speechLanguage(lang) ?? `en`);
    socket.emit(streamFrame({ type: `status`, status: speechStatus(lang) }));
    const phrases = new Map<number, LivePhrase>();
    const begin = (id: number): void => {
        const words = phrase(lang).split(` `);
        const live: LivePhrase = { words, shown: 0, timer: undefined };
        phrases.set(id, live);
        if (guesses) {
            live.timer = setInterval(() => {
                live.shown = Math.min(live.words.length, live.shown + 1);
                socket.emit(streamFrame({ type: `partial`, id, text: live.words.slice(0, live.shown).join(` `) }));
            }, PARTIAL_MS);
        }
    };
    const end = (id: number, keep: boolean): void => {
        const live = phrases.get(id);
        clearInterval(live?.timer);
        phrases.delete(id);
        if (keep && live !== undefined) {
            socket.emit(streamFrame({ type: `final`, id, text: live.words.join(` `), decodeMs: 140 + live.words.length * 9 }));
        }
    };
    socket.addEventListener(`client`, (event) => {
        // Binary frames are the audio itself, which there is nothing here to hear.
        if (!(event instanceof MessageEvent) || event.data instanceof ArrayBuffer || ArrayBuffer.isView(event.data)) {
            return;
        }
        const message = SpeechClientMessageSchema.safeParse(frameJson(String(event.data)));
        if (!message.success) {
            return;
        }
        switch (message.data.type) {
            case `ping`:
                socket.emit(streamFrame({ type: `pong` }));
                return;
            case `begin`:
                begin(message.data.id);
                return;
            default:
                end(message.data.id, message.data.type === `end`);
        }
    });
    socket.addEventListener(`close`, () => {
        for (const id of phrases.keys()) {
            end(id, false);
        }
    });
};
