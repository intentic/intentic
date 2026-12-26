import "@intentic/testing/dom";
import { shownWords } from "./shownWords";

afterEach(() => document.body.replaceChildren());

const drawn = (html: string): HTMLElement => {
    const card = document.createElement(`div`);
    card.dataset[`peek`] = ``;
    card.innerHTML = html;
    document.body.append(card);
    return card;
};

it(`runs together the words a card shows, and none it hides, measures or floats over itself`, () => {
    const card = drawn(`
        <b>Add Stripe</b><b> checkout</b>
        <i class="sr-only">reading</i><i data-cut-out>agent/mill</i><i data-card-bar>Archive</i><i style="visibility: hidden">Stop</i><i style="display: none">Opus</i>
        <u data-peek>a row of its tray</u>`);
    expect(shownWords(card).trim().replaceAll(/\s+/gu, ` `)).toBe(`Add Stripe checkout`);
});

it(`takes words cut at a box's edge as not shown`, () => {
    const card = drawn(`<span style="overflow: hidden">a very long branch</span><span>Opus 5.5</span>`);
    const [cut] = card.children;
    cut!.getBoundingClientRect = () => DOMRect.fromRect({ x: 0, y: 0, width: 60, height: 14 });
    // The DOM here measures no text.
    const text = { selectNodeContents: () => {}, getBoundingClientRect: () => DOMRect.fromRect({ x: 0, y: 0, width: 140, height: 14 }) } as unknown as Range;
    const ranges = jest.spyOn(document, `createRange`).mockReturnValue(text);
    expect(shownWords(card)).toBe(`Opus 5.5`);
    ranges.mockRestore();
});
