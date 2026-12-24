import { VoiceSettingsSchema, type VoicesView } from "@intentic/sandbox-contract/schemas/voice";
import {
    connectionsMaking,
    defaultVoiceFor,
    languageChoices,
    speakerValue,
    voiceChoices,
    withCloudField,
    withSpeaker,
    withVoiceFor,
} from "./agentVoice";

// The card's choices are the daemon's rule for who speaks a language, read the other way round: these hold the two
// to the same answer for the cases an owner meets (nothing picked, a provider connected, a pick for another provider).

const VIEW: VoicesView = {
    voices: [
        { id: `kokoro/af_heart`, label: `Heart`, languages: [`en`], accent: `US`, gender: `female`, model: `kokoro`, bytes: 349_906_910, installed: true },
        { id: `kokoro/bm_george`, label: `George`, languages: [`en`], accent: `GB`, gender: `male`, model: `kokoro`, bytes: 349_906_910, installed: true },
        { id: `piper/pl_PL-gosia-medium`, label: `Gosia`, languages: [`pl`], accent: `PL`, gender: `female`, model: `gosia`, bytes: 67_211_182, installed: false },
        { id: `piper/pl_PL-darkman-medium`, label: `Darkman`, languages: [`pl`], accent: `PL`, gender: `male`, model: `darkman`, bytes: 67_215_635, installed: false },
    ],
    defaults: { en: `kokoro/af_heart`, pl: `piper/pl_PL-gosia-medium` },
    provisioned: true,
};

const SETTINGS = VoiceSettingsSchema.parse({});
const ELEVEN = withSpeaker(SETTINGS, `elevenlabs`);
const VIEW_ELEVEN: VoicesView = { ...VIEW, cloud: { provider: `elevenlabs`, ready: true, languages: [`en`, `pl`, `ko`] } };

describe(`the languages offered`, () => {
    test(`take in what the connected provider speaks, once the read agrees on the provider`, () => {
        expect(languageChoices(VIEW_ELEVEN, ELEVEN, `en`).map((choice) => choice.value)).toEqual([`en`, `ko`, `pl`]);
        expect(languageChoices(VIEW_ELEVEN, withSpeaker(SETTINGS, `cartesia`), `en`).map((choice) => choice.value)).toEqual([`en`, `pl`]);
    });
});

describe(`the voices offered for a language`, () => {
    test(`keep a pick nothing else offers, so the select still says what is set`, () => {
        const picked = { ...SETTINGS, voices: { pl: `piper/pl_PL-someone-medium` } };
        expect(voiceChoices(VIEW, picked, `pl`).at(-1)).toEqual({ value: `piper/pl_PL-someone-medium`, label: `pl_PL-someone-medium` });
    });

    test(`name the same default the daemon speaks with`, () => {
        expect(defaultVoiceFor(VIEW, SETTINGS, `pl`)).toBe(`piper/pl_PL-gosia-medium`);
        expect(defaultVoiceFor(VIEW, SETTINGS, `ko`)).toBe(`kokoro/af_heart`);
        expect(defaultVoiceFor(VIEW_ELEVEN, ELEVEN, `pl`)).toBe(`elevenlabs/default`);
    });
});

describe(`a pick`, () => {
    test(`is written for its language, and the default removes it`, () => {
        const picked = withVoiceFor({}, `pl`, `piper/pl_PL-darkman-medium`);
        expect(picked).toEqual({ pl: `piper/pl_PL-darkman-medium` });
        expect(withVoiceFor(picked, `pl`, ``)).toEqual({});
        expect(withVoiceFor(picked, `en`, `not a voice`)).toEqual(picked);
    });
});

describe(`the provider`, () => {
    test(`takes the picks of its voices with it when it changes or goes, and leaves this sandbox's`, () => {
        const picked = { ...ELEVEN, voices: { en: `elevenlabs/default`, pl: `piper/pl_PL-darkman-medium` } };
        expect(withSpeaker(picked, `deepgram`).voices).toEqual({ pl: `piper/pl_PL-darkman-medium` });
        const none = withSpeaker(picked, ``);
        expect(none.voices).toEqual({ pl: `piper/pl_PL-darkman-medium` });
        expect(`cloud` in none).toBe(false);
        expect(withSpeaker(picked, `elevenlabs`)).toBe(picked);
    });

    test(`never stores an empty secret name`, () => {
        expect(withCloudField(ELEVEN, `secret`, `  `)).toBe(ELEVEN);
        expect(withCloudField(ELEVEN, `secret`, ` MY_KEY `).cloud?.secret).toBe(`MY_KEY`);
        expect(withCloudField(ELEVEN, `model`, ``)).toBe(ELEVEN);
        expect(withCloudField(SETTINGS, `model`, `eleven_flash_v2_5`)).toBe(SETTINGS);
    });
});

describe(`a connection's models`, () => {
    const OPENROUTER = { id: `endpoint/openrouter`, label: `OpenRouter` };
    const GROK = `endpoint/openrouter:x-ai/grok-voice`;

    test(`keep the one that is set in the list when its connection stops offering it, or goes`, () => {
        const set = { provider: OPENROUTER.id, model: `retired` };
        expect(connectionsMaking(`speech`, [OPENROUTER], {}, set)).toEqual([
            { provider: OPENROUTER.id, label: `OpenRouter`, models: [{ value: `endpoint/openrouter:retired`, label: `retired` }] },
        ]);
        expect(connectionsMaking(`speech`, [], {}, set).map((group) => group.models[0]?.value)).toEqual([`endpoint/openrouter:retired`]);
    });

    test(`speak in place of a service, which leaves with its picks`, () => {
        const picked = { ...ELEVEN, voices: { en: `elevenlabs/default`, pl: `piper/pl_PL-darkman-medium` } };
        const next = withSpeaker(picked, GROK);
        expect(next.connection).toEqual({ provider: OPENROUTER.id, model: `x-ai/grok-voice`, voice: `` });
        expect(`cloud` in next).toBe(false);
        expect(next.voices).toEqual({ pl: `piper/pl_PL-darkman-medium` });
        expect(speakerValue(next)).toBe(GROK);
        expect(`connection` in withSpeaker(next, `elevenlabs`)).toBe(false);
    });
});
