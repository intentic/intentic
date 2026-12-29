import "@intentic/testing/dom";
import { isLabel, isNamed, isPaid, mayBePaid } from "./slots.js";

const made = (html: string): Element => {
    document.body.innerHTML = html;
    // SAFETY: each test writes one element.
    return document.body.firstElementChild as Element;
};

describe(`the word over an advert`, () => {
    it(`is known in the languages of the lists, with what follows it between two paragraphs`, () => {
        const labels = [
            `REKLAMA`,
            ` – Reklama – `,
            `Advertisement`,
            `[ad]`,
            `ANZEIGE`,
            `Publicité`,
            `REKLAMA - czytaj dalej`,
            `Advertisement: scroll to continue`,
        ];
        expect(labels.filter((text) => !isLabel(text))).toEqual([]);
    });

    it(`is no sentence about one, and no other word`, () => {
        const others = [``, `Reklama w internecie`, `Ads Manager`, `Address`, `Oglądaj`, `Advertisement ${`x`.repeat(64)}`];
        expect(others.filter(isLabel)).toEqual([]);
    });

    it(`is looked for in all the words of a box at once, which run into each other there`, () => {
        for (const label of [`REKLAMA`, `Ad`, `Publicité`, `[ad]`, `Sponsored`, `Promoted by Ada`, `Artykuł sponsorowany`, `Gesponsert`, `إعلان`]) {
            expect([label, isPaid(label), mayBePaid(`News${label}Weather`)]).toEqual([label, true, true]);
        }
        expect(mayBePaid(`Something to do, and nothing else on this list`)).toBe(false);
    });

    it(`tells paid for from an advert`, () => {
        expect([isPaid(`Artykuł sponsorowany`), isPaid(`Sponsored`), isPaid(`Sponsor of the day`)]).toEqual([true, true, false]);
        expect(isLabel(`Artykuł sponsorowany`)).toBe(false);
    });
});

describe(`the name of a place for adverts`, () => {
    it(`is told however it is written`, () => {
        const named = [
            `<div class="ad-container"></div>`,
            `<div class="AdSlotPlaceholder_x1"></div>`,
            `<div id="div-gpt-ad-123"></div>`,
            `<div id="weatherWidget__ad"></div>`,
            `<ad-placeholder></ad-placeholder>`,
        ];
        expect(named.filter((html) => !isNamed(made(html)))).toEqual([]);
    });

    it(`is not found in other words`, () => {
        const others = [
            `<div class="header-container"></div>`,
            `<div class="download-box"></div>`,
            `<div id="roadblock"></div>`,
            `<p class="read"></p>`,
        ];
        expect(others.filter((html) => isNamed(made(html)))).toEqual([]);
    });
});
