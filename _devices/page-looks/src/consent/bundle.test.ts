import { type CompactCMPRuleset, decodeRules } from "@duckduckgo/autoconsent";
import { refusals } from "./bundle.js";

describe(`the rules the app picks a page's from`, () => {
    const { page, frame, sites } = refusals();
    // SAFETY: what `refusals` wrote.
    const read = (text: string) => decodeRules(JSON.parse(text) as CompactCMPRuleset);

    it(`are apart by where they are for, and none is lost`, () => {
        expect(read(page).length).toBeGreaterThan(900);
        expect(read(page).every((rule) => rule.runContext?.main !== false)).toBe(true);
        expect(read(frame).length).toBeGreaterThan(0);
        expect(sites.length).toBeGreaterThan(1000);
        expect(sites.every((site) => site.page || site.frame)).toBe(true);
    });

    it(`are whole, so one can be handed on alone`, () => {
        const one = sites.find((site) => new RegExp(site.at).test(`https://auctionet.com/en`));
        const rule = JSON.parse(one?.rule ?? `{}`);
        expect(rule.optOut.length).toBeGreaterThan(0);
        // Its steps are in words, not places in a list of strings nobody handed on.
        expect(JSON.stringify(sites.map((site) => site.rule))).not.toMatch(/\\"(?:e|v|c|k|w|wv|h|cc)\\":\d/);
        expect(sites.reduce((sum, site) => sum + site.rule.length, 0)).toBeLessThan(1_000_000);
    });

    it(`are for addresses the app's own reader of expressions can read`, () => {
        expect(sites.filter((site) => /\(\?|\\[1-9]/.test(site.at.replaceAll(`(?:`, ``))).map((site) => site.at)).toEqual([]);
    });
});
