import { directoryHit } from "./directory.testing";
import { directoryGroups, draftChanged, draftOf, draftProblem, listingOf, listingStateShown, listingStateWords, searchWords, vouchLine, wordsOf } from "./directory";

// THE DIRECTORY in words: where this sandbox's listing stands, the profile's comma-separated fields read both ways, why a
// draft cannot be saved, a search hit's vouches as a trust hint, and the words a search asks by.

describe(`listingStateWords`, () => {
    const view = (state: `off` | `announcing` | `listed` | `hidden` | `failed` | `no-platform`, error?: string) => ({
        directory: error === undefined ? { state } : { state, error },
    });

    it(`says each state as a badge and the sentence the switch reads with`, () => {
        expect(listingStateWords(view(`off`))).toEqual({ badge: `Not listed`, tone: `neutral`, line: `Only those who have its address can ask to connect.` });
        expect(listingStateWords(view(`announcing`))).toEqual({ badge: `Being announced`, tone: `info`, line: `Listed as soon as the directory answers.` });
        expect(listingStateWords(view(`listed`))).toEqual({ badge: `Listed`, tone: `success`, line: `Anyone with a sandbox can find it and ask to connect.` });
        expect(listingStateWords(view(`hidden`))).toEqual({ badge: `Hidden by the platform`, tone: `warning`, line: `The directory holds the card but does not show it in searches.` });
        expect(listingStateWords(view(`no-platform`))).toEqual({ badge: `No platform`, tone: `neutral`, line: `This sandbox has no platform to be listed on.` });
    });

    it(`keeps what a refused announce was told apart from the sentence, and says when nothing was`, () => {
        expect(listingStateWords(view(`failed`, `directory unreachable`))).toEqual({
            badge: `Failed`,
            tone: `danger`,
            line: `The last announcement didn't land. It is tried again by itself.`,
            problem: `directory unreachable`,
        });
        expect(listingStateWords(view(`failed`)).problem).toBe(`the directory gave no reason`);
    });

    it(`badges only the states the switch alone does not say`, () => {
        expect(([`off`, `announcing`, `listed`, `hidden`, `failed`, `no-platform`] as const).filter(listingStateShown)).toEqual([`announcing`, `hidden`, `failed`, `no-platform`]);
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
        expect(draft).toEqual({ listed: true, description: `Translations, EN↔PL.`, keywords: `translation, polish`, languages: `en, pl`, offers: [`message`, `task`], personal: undefined });
        expect(draftChanged(draft, saved)).toBe(false);
        draft.offers = [`task`, `message`];
        draft.keywords = `translation,polish`;
        expect(draftChanged(draft, saved)).toBe(false);
        draft.languages = `en, pl, de`;
        expect(draftChanged(draft, saved)).toBe(true);
        expect(listingOf(draft)).toEqual({ ...saved, languages: [`en`, `pl`, `de`] });
    });

    it(`carries the personal mark both ways, and sends none to a daemon that answered none`, () => {
        expect(`personal` in listingOf(draftOf(saved))).toBe(false);
        const marked = { ...saved, personal: false };
        const draft = draftOf(marked);
        expect(draftChanged(draft, marked)).toBe(false);
        draft.personal = true;
        expect(draftChanged(draft, marked)).toBe(true);
        expect(listingOf(draft)).toEqual({ ...saved, personal: true });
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

describe(`searchWords`, () => {
    it(`asks by no words, the recent cards, until there are two letters, then by the words trimmed`, () => {
        expect(searchWords(``)).toBe(``);
        expect(searchWords(`  a `)).toBe(``);
        expect(searchWords(` ad `)).toBe(`ad`);
        expect(searchWords(`legal translation`)).toBe(`legal translation`);
    });
});

describe(`directoryGroups`, () => {
    const met = directoryHit({ contact: { id: `c`, state: `accepted` } }, { address: `met.example` });
    const ledger = directoryHit({}, { address: `ledger.example` });
    const marta = directoryHit({}, { address: `marta.example`, personal: true });
    const drawn = (browsing: boolean): [string, string[]][] => directoryGroups([met, ledger, marta], browsing).map((group) => [group.kind, group.hits.map((hit) => hit.card.address)]);

    it(`sets people apart, first, and while browsing puts whom the reader knows last`, () => {
        expect(drawn(true)).toEqual([[`people`, [`marta.example`]], [`projects`, [`ledger.example`, `met.example`]]]);
    });

    it(`keeps a search in the order it was answered in`, () => {
        expect(drawn(false)).toEqual([[`people`, [`marta.example`]], [`projects`, [`met.example`, `ledger.example`]]]);
    });

    it(`leaves out a kind nobody is in`, () => {
        expect(directoryGroups([ledger], true).map((group) => group.kind)).toEqual([`projects`]);
        expect(directoryGroups([], true)).toEqual([]);
    });
});
