import { ownSearch } from "./ownSearch";

const page = (html: string): HTMLElement => {
    document.body.innerHTML = html;
    return document.body;
};

it(`gives Ctrl+F to the viewer that has a search`, () => {
    const shown = page(`<div class="pdf-reader"></div>`);
    const pressed: string[] = [];
    shown.querySelector(`div`)!.addEventListener(`keydown`, (event) => {
        pressed.push(`${event.ctrlKey ? `ctrl+` : ``}${event.key}`);
        event.preventDefault();
    });
    expect(ownSearch(shown)).toBe(true);
    expect(pressed).toEqual([`ctrl+f`]);
});

it(`leaves a file whose viewer has none to the browser's`, () => {
    expect(ownSearch(page(`<article>high water</article>`))).toBe(false);
    // Nor has one that shows no document yet.
    expect(ownSearch(page(`<div class="pdf-reader"></div>`))).toBe(false);
});
