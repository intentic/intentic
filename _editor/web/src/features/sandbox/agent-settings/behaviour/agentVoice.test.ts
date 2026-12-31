import { VoiceSettingsSchema } from "@intentic/sandbox-contract/schemas/voice";
import { connectionsMaking, speakerValue, withCloudField, withSpeaker } from "./agentVoice";

const SETTINGS = VoiceSettingsSchema.parse({});
const ELEVEN = withSpeaker(SETTINGS, `elevenlabs`);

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
