import { draftChanged, draftOf, draftProblem, listingOf } from "./directory";

// What the listing form saves: its comma-separated fields read both ways, and why a draft cannot be saved.

describe(`the listing form`, () => {
    const saved = { listed: true, description: `Translations, EN↔PL.`, keywords: [`translation`, `polish`], languages: [`en`, `pl`], offers: [`message` as const, `task` as const] };

    it(`round-trips the saved listing, offers in the contract's order, and sees no change until one is made`, () => {
        const draft = draftOf(saved);
        expect(draft).toEqual({ listed: true, description: `Translations, EN↔PL.`, keywords: `translation, polish`, languages: `en, pl`, offers: [`message`, `task`], personal: undefined });
        expect(draftChanged(draft, saved)).toBe(false);
        draft.offers = [`task`, `message`];
        draft.keywords = ` translation,polish ,, translation`;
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
