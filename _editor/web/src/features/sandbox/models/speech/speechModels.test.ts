import type { SpeechModelInfo } from "@intentic/sandbox-contract/schemas/speech";
import { speechModelLine, speechModelRemovable, speechModelStatus } from "./speechModels";

const model = (over: Partial<SpeechModelInfo>): SpeechModelInfo => ({ id: `m`, use: `voice`, name: `Gosia`, languages: [`pl`], bytes: 200, state: `ready`, ...over });

describe(`the line under a speech model`, () => {
    it(`names a few languages and counts many`, () => {
        expect(speechModelLine(model({}))).toBe(`Speaking · Polish`);
        expect(speechModelLine(model({ use: `dictation`, languages: [`pl`, `en`, `de`, `fr`] }))).toBe(`Dictation · 4 languages`);
    });

    it(`says a dictation model tied to no list hears the rest, and nothing of languages for one that only tells speakers apart`, () => {
        expect(speechModelLine(model({ use: `dictation`, languages: [] }))).toBe(`Dictation · every other language`);
        expect(speechModelLine(model({ use: `speakers`, languages: [] }))).toBe(`Tells speakers apart`);
    });

    it(`says a model not here yet downloads when it is first used`, () => {
        expect(speechModelLine(model({ state: `absent` }))).toBe(`Speaking · Polish · downloads when first used`);
    });
});

describe(`where its download stands`, () => {
    it(`tags one on its way, one that failed and one that came with the sandbox, and no other`, () => {
        expect(speechModelStatus(model({ state: `downloading`, received: 51 }))).toMatchObject({ variant: `info`, label: `25%` });
        expect(speechModelStatus(model({ state: `failed`, error: `no space left` }))).toMatchObject({ variant: `danger` });
        expect(speechModelStatus(model({ builtIn: true }))).toMatchObject({ label: `Built in` });
        expect(speechModelStatus(model({}))).toBeUndefined();
        expect(speechModelStatus(model({ state: `absent` }))).toBeUndefined();
    });

    it(`gives back a download, a stopped or failed one included, never what came with the sandbox`, () => {
        expect(([`ready`, `downloading`, `failed`, `absent`] as const).map((state) => speechModelRemovable(model({ state })))).toEqual([true, true, true, false]);
        expect(speechModelRemovable(model({ builtIn: true }))).toBe(false);
    });
});
