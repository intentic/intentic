import { draftChanged, draftOf, draftProblem, listingOf, listingStateWords, vouchLine, wordsOf } from "./directory";
import { directoryCard } from "./directory.testing";

// THE DIRECTORY in words: where this sandbox's listing stands, the form's comma-separated fields read both ways, why a
// draft cannot be saved, and a search hit's vouches as a trust hint.

const VALID_UNTIL = Date.UTC(2026, 11, 8, 12);

describe(`listingStateWords`, () => {
    const view = (state: `off` | `announcing` | `listed` | `hidden` | `failed` | `no-platform`, error?: string, withCard = true) => ({
        card: withCard ? directoryCard({ validUntil: VALID_UNTIL }) : null,
        directory: error === undefined ? { state } : { state, error },
    });

    it(`says each state in plain words, the listed one with the date its card lapses`, () => {
        expect(listingStateWords(view(`off`, undefined, false))).toEqual({ badge: `Not listed`, tone: `neutral` });
        expect(listingStateWords(view(`announcing`))).toEqual({ badge: `Being announced`, tone: `info` });
        const listed = listingStateWords(view(`listed`));
        expect([listed.badge, listed.tone]).toEqual([`Listed`, `success`]);
        expect(listed.line).toMatch(/^Listed until .*2026.*\. It renews while this sandbox runs\.$/u);
        expect(listingStateWords(view(`hidden`))).toEqual({ badge: `Hidden by the platform`, tone: `warning`, line: `The directory holds the card but does not show it in searches.` });
        expect(listingStateWords(view(`failed`, `directory unreachable`))).toEqual({ badge: `Failed`, tone: `danger`, line: `Failed: directory unreachable` });
        expect(listingStateWords(view(`no-platform`, undefined, false))).toEqual({
            badge: `No platform`,
            tone: `neutral`,
            line: `This sandbox has no platform to be listed on.`,
        });
    });

    it(`says a failure with no reason given as such, and a listed state with no card yet without a date`, () => {
        expect(listingStateWords(view(`failed`)).line).toBe(`Failed: the directory gave no reason`);
        expect(listingStateWords(view(`listed`, undefined, false))).toEqual({ badge: `Listed`, tone: `success` });
    });
});

describe(`the listing form`, () => {
    const saved = { listed: true, description: `Translations, EN↔PL.`, keywords: [`translation`, `polish`], languages: [`en`, `pl`], offers: [`message` as const, `task` as const] };

    it(`reads comma-separated words trimmed, each once, in the order typed`, () => {
        expect(wordsOf(` translation, polish ,, translation,legal `)).toEqual([`translation`, `polish`, `legal`]);
        expect(wordsOf(``)).toEqual([]);
    });

    it(`round-trips the saved listing, offers in the contract's order, and sees no change until one is made`, () => {
        const draft = draftOf(saved);
        expect(draft).toEqual({ listed: true, description: `Translations, EN↔PL.`, keywords: `translation, polish`, languages: `en, pl`, offers: [`message`, `task`] });
        expect(draftChanged(draft, saved)).toBe(false);
        draft.offers = [`task`, `message`];
        draft.keywords = `translation,polish`;
        expect(draftChanged(draft, saved)).toBe(false);
        draft.languages = `en, pl, de`;
        expect(draftChanged(draft, saved)).toBe(true);
        expect(listingOf(draft)).toEqual({ ...saved, languages: [`en`, `pl`, `de`] });
    });

    it(`names the field that cannot be saved: too many keywords, a language that is no tag`, () => {
        expect(draftProblem(draftOf(saved))).toBeUndefined();
        const tooMany = { ...draftOf(saved), keywords: Array.from({ length: 13 }, (_, at) => `k${at}`).join(`, `) };
        expect(draftProblem(tooMany)).toBe(`Up to 12 keywords, each at most 40 characters.`);
        expect(draftProblem({ ...draftOf(saved), languages: `English` })).toBe(`Languages are up to 8 tags such as en or pt-BR, separated by commas.`);
    });
});

describe(`vouchLine`, () => {
    it(`says nothing for none, counts the vouches, and adds how many come from issuers trusted here`, () => {
        expect(vouchLine({ vouches: 0, trustedVouches: 0 })).toBeUndefined();
        expect(vouchLine({ vouches: 1, trustedVouches: 0 })).toBe(`Vouched for once`);
        expect(vouchLine({ vouches: 3, trustedVouches: 1 })).toBe(`Vouched for 3 times · 1 by issuers you trust`);
    });
});
