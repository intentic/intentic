import { type VoiceInfo, VoiceSettingsSchema, type VoicesView } from "@intentic/sandbox-contract/schemas/voice";
import { withSpeaker } from "../agentVoice";
import { listedLanguages, readersLanguages, sharedDownload, unlistedLanguages, voicesFor, withVoiceFor } from "./voiceChoices";

// What speaks a language here is the daemon's own rule read the other way round: these hold the two to the same answer for
// the cases an owner meets (nothing picked, a provider connected, a pick of a voice that is gone).

const kokoro = (name: string, accent: string, gender: `female` | `male`): VoiceInfo => ({
    id: `kokoro/${name}`,
    label: name,
    languages: [`en`],
    accent,
    gender,
    model: `kokoro`,
    bytes: 349_894_751,
    installed: false,
});
const VIEW: VoicesView = {
    voices: [
        ...[`aoede`, `bella`, `heart`].map((name) => kokoro(name, `US`, `female`)),
        ...[`adam`, `fenrir`, `michael`].map((name) => kokoro(name, `US`, `male`)),
        ...[`emma`, `lily`].map((name) => kokoro(name, `GB`, `female`)),
        { id: `piper/pl_PL-gosia-medium`, label: `Gosia`, languages: [`pl`], accent: `PL`, gender: `female`, model: `gosia`, bytes: 67_211_182, installed: false },
        { id: `piper/pl_PL-darkman-medium`, label: `Darkman`, languages: [`pl`], accent: `PL`, gender: `male`, model: `darkman`, bytes: 67_215_635, installed: false },
        { id: `piper/nl_NL-ronnie-medium`, label: `Ronnie`, languages: [`nl`], accent: `NL`, gender: `male`, model: `ronnie`, bytes: 67_194_164, installed: true },
        { id: `piper/nl_BE-nathalie-medium`, label: `Nathalie`, languages: [`nl`], accent: `BE`, gender: `female`, model: `nathalie`, bytes: 67_226_472, installed: true },
    ],
    defaults: { en: `kokoro/heart`, pl: `piper/pl_PL-gosia-medium`, nl: `piper/nl_NL-ronnie-medium` },
    provisioned: true,
};
const SETTINGS = VoiceSettingsSchema.parse({});
const ELEVEN = withSpeaker(SETTINGS, `elevenlabs`);
const VIEW_ELEVEN: VoicesView = { ...VIEW, cloud: { provider: `elevenlabs`, ready: true, languages: [`en`, `pl`, `ko`] } };

const drawn = (...asked: Parameters<typeof voicesFor>): (string | undefined)[][] =>
    voicesFor(...asked).groups.map((group) => [group.label, ...group.voices.map((voice) => [voice.name, voice.about].filter((part) => part !== undefined).join(` `))]);

describe(`the languages with a line`, () => {
    const at = { reader: [`en`], added: [], locale: `en` };
    const names = (...asked: Parameters<typeof listedLanguages>): string[] => listedLanguages(...asked).map((line) => line.language);

    test(`are the reader's, the editor's language first, then every other one given a voice`, () => {
        expect(readersLanguages(`en`, [`pl-PL`, `pl`, `en-US`])).toEqual([`en`, `pl`]);
        expect(names(VIEW, { ...SETTINGS, voices: { pl: `piper/pl_PL-darkman-medium` } }, at)).toEqual([`en`, `pl`]);
        expect(names(VIEW, SETTINGS, { ...at, added: [`pl`, `nl`] })).toEqual([`en`, `nl`, `pl`]);
    });

    test(`leave out one of the reader's nothing speaks, once that is known`, () => {
        const reads = { ...at, reader: [`en`, `ko`] };
        expect(names(undefined, SETTINGS, reads)).toEqual([`en`, `ko`]);
        expect(names(VIEW, SETTINGS, reads)).toEqual([`en`]);
        expect(names(VIEW_ELEVEN, ELEVEN, reads)).toEqual([`en`, `ko`]);
    });

    test(`leave the rest to Add, a connected provider's once the read agrees on the provider`, () => {
        const listed = listedLanguages(VIEW, SETTINGS, at);
        expect(unlistedLanguages(VIEW_ELEVEN, ELEVEN, listed, `en`).map((line) => line.label)).toEqual([`Dutch`, `Korean`, `Polish`]);
        expect(unlistedLanguages(VIEW_ELEVEN, withSpeaker(SETTINGS, `cartesia`), listed, `en`).map((line) => line.label)).toEqual([`Dutch`, `Polish`]);
    });
});

describe(`the voices of a language`, () => {
    test(`are read by their headings once they are many, the usual one leading`, () => {
        expect(drawn(VIEW, SETTINGS, `en`, `en`).map(([label, first]) => [label, first])).toEqual([
            [`American English · female`, `heart US · female`],
            [`American English · male`, `adam US · male`],
            [`British English · female`, `emma GB · female`],
        ]);
        expect(voicesFor(VIEW, SETTINGS, `en`, `en`).groups.every((group) => group.sorted)).toBe(true);
    });

    test(`are told apart line by line while they are few, by region only where they differ in it`, () => {
        expect(drawn(VIEW, SETTINGS, `pl`, `en`)).toEqual([[undefined, `Gosia female`, `Darkman male`]]);
        expect(drawn(VIEW, SETTINGS, `nl`, `en`)).toEqual([[undefined, `Ronnie NL · male`, `Nathalie BE · female`]]);
    });

    test(`start with those made elsewhere, by whose they are`, () => {
        expect(drawn(VIEW_ELEVEN, ELEVEN, `pl`, `en`)).toEqual([
            [undefined, `ElevenLabs`],
            [`This sandbox`, `Gosia female`, `Darkman male`],
        ]);
        expect(voicesFor(VIEW_ELEVEN, ELEVEN, `pl`, `en`).now?.id).toBe(`elevenlabs/default`);
    });

    test(`keep a pick nothing here has any more, so the list still holds the one it is on`, () => {
        const picked = { ...SETTINGS, voices: { pl: `piper/pl_PL-someone-medium` } };
        expect(voicesFor(VIEW, picked, `pl`, `en`).now?.name).toBe(`pl_PL-someone-medium`);
    });

    test(`for a role are the sandbox's until it picks its own`, () => {
        const role = { voices: {}, under: { pl: `piper/pl_PL-darkman-medium` } };
        expect(voicesFor(VIEW, role, `pl`, `en`)).toMatchObject({ usual: `piper/pl_PL-darkman-medium`, now: { name: `Darkman` } });
        expect(voicesFor(VIEW, { ...role, voices: { pl: `piper/pl_PL-gosia-medium` } }, `pl`, `en`).now?.name).toBe(`Gosia`);
    });
});

test(`one download is said once for every voice it brings, and of each voice where each is its own`, () => {
    expect(sharedDownload(voicesFor(VIEW, SETTINGS, `en`, `en`).groups)).toBe(349_894_751);
    expect(sharedDownload(voicesFor(VIEW, SETTINGS, `pl`, `en`).groups)).toBeUndefined();
    expect(sharedDownload(voicesFor(VIEW, SETTINGS, `nl`, `en`).groups)).toBeUndefined();
});

test(`a pick is written for its language, and its usual voice is no pick`, () => {
    const picked = withVoiceFor({ en: `kokoro/emma` }, `pl`, `piper/pl_PL-darkman-medium`, `piper/pl_PL-gosia-medium`);
    expect(picked).toEqual({ en: `kokoro/emma`, pl: `piper/pl_PL-darkman-medium` });
    expect(withVoiceFor(picked, `pl`, `piper/pl_PL-gosia-medium`, `piper/pl_PL-gosia-medium`)).toEqual({ en: `kokoro/emma` });
});
