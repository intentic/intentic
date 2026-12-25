import { secure, shownAddress } from "./link";

// What a reader judges a linked page by before trusting it.
it(`shows a page's address without its scheme or a front page's slash, and marks one that did not come encrypted`, () => {
    const shown = [`https://intentic.dev/`, `https://intentic.dev/terms/`, `http://localhost:8080/a?b=c#top`, `about:blank`, `not a url`].map(shownAddress);
    expect(shown).toEqual([`intentic.dev`, `intentic.dev/terms/`, `localhost:8080/a?b=c`, `about:blank`, `not a url`]);
    expect([secure(`https://intentic.dev/`), secure(`http://intentic.dev/`)]).toEqual([true, false]);
});
