import "@intentic/testing/dom";
import { foundWords } from "./foundWords";

// Words found where they are read: across bold and links, never across two paragraphs, whatever their case and accents,
// and each match placed on the letters it covers, which is what a highlight paints.

const drawn = (html: string): HTMLElement => {
    const root = document.createElement(`div`);
    root.innerHTML = html;
    document.body.append(root);
    return root;
};
/** The letters each match covers, as written. */
const covered = (html: string, words: string): string[] => {
    const range = document.createRange();
    return foundWords([drawn(html)], words).map((match) => {
        range.setStart(match.startContainer, match.startOffset);
        range.setEnd(match.endContainer, match.endOffset);
        return range.toString();
    });
};

afterEach(() => {
    document.body.innerHTML = ``;
});

it(`finds every place, in the order they are read, under each element in turn`, () => {
    const roots = [drawn(`<p>The header is in, a new Header</p>`), drawn(`<p>No match</p>`), drawn(`<p>header.svg</p>`)];
    const found = foundWords(roots, ` header `);
    expect(found.map(({ root, startOffset }) => [roots.indexOf(root as HTMLElement), startOffset])).toEqual([
        [0, 4],
        [0, 24],
        [2, 0],
    ]);
});

it(`finds nothing for no words`, () => {
    expect(foundWords([drawn(`<p>a b</p>`)], `  `)).toEqual([]);
});

it(`does not mind case or accents, and covers the letters as they are written`, () => {
    expect(covered(`<p>Kup Żółty ser</p>`, `zolty`)).toEqual([`Żółty`]);
    expect(covered(`<p>Kup zolty ser</p>`, `ŻÓŁTY`)).toEqual([`zolty`]);
    // A letter and its accent written apart, as a Mac's file names are.
    expect(covered(`<p>${`résumé`.normalize(`NFD`)}.pdf</p>`, `resume.`)).toEqual([`${`résumé`.normalize(`NFD`)}.`]);
});

it(`covers the whole of a letter that reads as two`, () => {
    expect(covered(`<p>die Straße dort</p>`, `strasse`)).toEqual([`Straße`]);
    expect(covered(`<p>die Straße dort</p>`, `stras`)).toEqual([`Straß`]);
});

it(`stands after an emoji where the page does`, () => {
    expect(covered(`<p>🎉🎉 Żaden błąd</p>`, `blad`)).toEqual([`błąd`]);
});

it(`reads through bold, code and links, and over a line the source broke`, () => {
    expect(covered(`<p>Move the <strong>total</strong> <a href="https://a.invalid">above\nthe</a> fold</p>`, `the total above the fold`)).toEqual([`the total above\nthe fold`]);
});

it(`never runs from one paragraph, item or line into the next`, () => {
    expect(covered(`<p>one</p><p>two</p><ul><li>three</li><li>four</li></ul>`, `onetwo`)).toEqual([]);
    expect(covered(`<ul><li>three</li><li>four</li></ul>`, `threefour`)).toEqual([]);
    expect(covered(`<p>one<br>two</p>`, `onetwo`)).toEqual([]);
});

it(`reads what the reader sees: no link's address, no glyph's title`, () => {
    expect(covered(`<p><a href="https://shop.invalid/">the shop</a><svg><title>shop</title></svg><i aria-hidden="true">shop</i></p>`, `shop`)).toEqual([`shop`]);
});
