import { darkFor, siteOf } from "./settings.js";

const at = (hostname: string, ...around: readonly string[]) => ({
    hostname,
    ancestorOrigins: { length: around.length, item: (index: number) => around[index] ?? null, contains: () => false } as unknown as DOMStringList,
});

describe(`the site a page is of`, () => {
    it(`is its host, without www`, () => {
        expect(siteOf(at(`www.example.test`))).toBe(`example.test`);
        expect(siteOf({ hostname: `news.example.test` })).toBe(`news.example.test`);
    });

    it(`is, for a frame, the one of the page it stands in`, () => {
        expect(siteOf(at(`ads.test`, `https://widget.test`, `https://www.example.test`))).toBe(`example.test`);
    });
});

describe(`whether a site is shown in the dark`, () => {
    it(`is what was said of it, and what all are where nothing was`, () => {
        const settings = { dark: { on: true, sites: { "example.test": false } } };
        expect(darkFor(settings, at(`www.example.test`))).toBe(false);
        expect(darkFor(settings, at(`ads.test`, `https://example.test`))).toBe(false);
        expect(darkFor(settings, at(`other.test`))).toBe(true);
    });
});
