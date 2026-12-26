import { engineOf, parseKeyword } from "./engines";

describe("keywords", () => {
    test("a keyword, a space and words searches that site", () => {
        expect(parseKeyword(`yt lofi beats`)).toMatchObject({ query: `lofi beats`, url: `https://www.youtube.com/results?search_query=lofi%20beats` });
        expect(parseKeyword(`gh vue router`)?.url).toBe(`https://github.com/search?q=vue%20router`);
        expect(parseKeyword(`w Gdańsk`)?.url).toBe(`https://en.wikipedia.org/wiki/Special:Search?search=Gda%C5%84sk`);
        expect(parseKeyword(`npm zod`)?.url).toBe(`https://www.npmjs.com/search?q=zod`);
        expect(parseKeyword(`mdn flexbox`)?.url).toBe(`https://developer.mozilla.org/en-US/search?q=flexbox`);
    });

    test("a keyword alone, an unknown word, or nothing after it is no keyword search", () => {
        expect(parseKeyword(`yt`)).toBeUndefined();
        expect(parseKeyword(`yt   `)).toBeUndefined();
        expect(parseKeyword(`ytx lofi`)).toBeUndefined();
        expect(parseKeyword(`how to yt`)).toBeUndefined();
        expect(parseKeyword(``)).toBeUndefined();
    });
});

describe("engines", () => {
    test("a setting this build does not know falls back to Brave", () => {
        expect(engineOf(`kagi`)).toBe(`kagi`);
        expect(engineOf(`yandex`)).toBe(`brave`);
        expect(engineOf(undefined)).toBe(`brave`);
    });
});
