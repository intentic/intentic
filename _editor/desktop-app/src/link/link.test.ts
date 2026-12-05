import { registerDesktopCatalog } from "../i18n";
import { secure, securityWords, shownAddress, titleOf, type LinkShown } from "./link";

// The link card's strip in the reader's words: the page's headline while it has a title and before, and its address
// as a person reads one.

await registerDesktopCatalog();

const shown = (url: string, title: string | null = null): LinkShown => ({ url, title, back: false, loading: false });

it(`heads the strip with the page's title, else its host while it has none`, () => {
    expect(titleOf(shown(`https://intentic.dev/terms/`, `Terms of service`))).toBe(`Terms of service`);
    expect(titleOf(shown(`https://intentic.dev/terms/`, `  Terms  `))).toBe(`Terms`);
    expect(titleOf(shown(`https://intentic.dev/terms/`))).toBe(`intentic.dev`);
    expect(titleOf(shown(`https://intentic.dev/terms/`, `   `))).toBe(`intentic.dev`);
    expect(titleOf(shown(`not a url`))).toBe(`not a url`);
});

it(`says the address without its scheme or a front page's slash`, () => {
    expect(shownAddress(`https://intentic.dev/`)).toBe(`intentic.dev`);
    expect(shownAddress(`https://intentic.dev/terms/`)).toBe(`intentic.dev/terms/`);
    expect(shownAddress(`http://localhost:8080/a?b=c#top`)).toBe(`localhost:8080/a?b=c`);
    expect(shownAddress(`about:blank`)).toBe(`about:blank`);
    expect(shownAddress(`not a url`)).toBe(`not a url`);
});

it(`marks a page that did not come encrypted`, () => {
    expect(secure(`https://intentic.dev/`)).toBe(true);
    expect(secure(`http://intentic.dev/`)).toBe(false);
    expect(securityWords(`https://intentic.dev/`)).toBe(`Secure connection`);
    expect(securityWords(`http://intentic.dev/`)).toBe(`Not secure: this page is not encrypted`);
});
