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
import type { VoicesView } from "@intentic/sandbox-contract/schemas/voice";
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

// The voices a sandbox speaks with, as the Voice settings list them: a few of Kokoro's and Piper's, none of them
// installed yet, which is how a fresh sandbox reads. Speaking itself is voiceSay.ts.
const LOCAL_VOICES: VoicesView = {
    voices: [
        { id: `kokoro/af_heart`, label: `Heart`, languages: [`en`], accent: `US`, gender: `female`, model: `kokoro-multi-lang-v1_0`, bytes: 349_906_910, installed: false },
        { id: `kokoro/am_michael`, label: `Michael`, languages: [`en`], accent: `US`, gender: `male`, model: `kokoro-multi-lang-v1_0`, bytes: 349_906_910, installed: false },
        { id: `kokoro/bf_emma`, label: `Emma`, languages: [`en`], accent: `GB`, gender: `female`, model: `kokoro-multi-lang-v1_0`, bytes: 349_906_910, installed: false },
        { id: `kokoro/ef_dora`, label: `Dora`, languages: [`es`], gender: `female`, model: `kokoro-multi-lang-v1_0`, bytes: 349_906_910, installed: false },
        { id: `piper/pl_PL-gosia-medium`, label: `Gosia`, languages: [`pl`], accent: `PL`, gender: `female`, model: `vits-piper-pl_PL-gosia-medium`, bytes: 67_211_182, installed: false },
        { id: `piper/pl_PL-darkman-medium`, label: `Darkman`, languages: [`pl`], accent: `PL`, gender: `male`, model: `vits-piper-pl_PL-darkman-medium`, bytes: 67_215_635, installed: false },
        { id: `piper/de_DE-thorsten-medium`, label: `Thorsten`, languages: [`de`], accent: `DE`, gender: `male`, model: `vits-piper-de_DE-thorsten-medium`, bytes: 67_214_254, installed: false },
    ],
    defaults: { en: `kokoro/af_heart`, es: `kokoro/ef_dora`, pl: `piper/pl_PL-gosia-medium`, de: `piper/de_DE-thorsten-medium` },
    provisioned: true,
};

// What the Voice settings read: the voices here, and where a model of a connection stands once one was chosen to speak or
// to write down dictation. The shop's own GPU box answers for both, with the few voices its speech model has.
export const voicesView = (): VoicesView => {
    const { connection, dictation } = currentSettings().voice ?? {};
    return {
        ...LOCAL_VOICES,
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
        { id: `kokoro-multi-lang-v1_0`, use: `voice`, name: `Kokoro`, languages: [`en`, `es`, `fr`, `hi`, `it`, `ja`, `pt`, `zh`], bytes: 349_906_910, state: `absent` },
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
