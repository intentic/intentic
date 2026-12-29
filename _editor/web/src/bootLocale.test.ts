import "@intentic/testing/dom";
import { bootScript } from "./bootScript.test-helper";
import { LOCALE_CODES, LOCALE_KEY, negotiate } from "@intentic/ui/locales";

const script = await bootScript(`../index.html`);

/** Runs the pre-paint script with a browser that offers `languages` and a store holding `stored`. */
const paintedLang = (languages: readonly string[], stored?: string): string | null => {
    localStorage.clear();
    if (stored !== undefined) {
        localStorage.setItem(LOCALE_KEY, stored);
    }
    Object.defineProperty(globalThis.navigator, `languages`, { value: languages, configurable: true });
    document.documentElement.removeAttribute(`lang`);
    // running our own checked-in script, not input
    new Function(script)();
    return document.documentElement.getAttribute(`lang`);
};

afterEach(() => sessionStorage.clear());

it.each(LOCALE_CODES)(`offers %s, which the app ships`, (code) => {
    expect(paintedLang([code])).toBe(code);
});

it.each([
    [`a region tag, matched on its primary subtag`, [`pl-PL`, `pl`, `en-US`]],
    [`the first shipped language in the reader's order`, [`cs-CZ`, `sk`, `de-AT`]],
    [`nothing we ship`, [`ja`, `ko`]],
    [`a tag whose case is not ours`, [`FR-ca`]],
    [`no preference at all`, []],
])(`agrees with negotiate() on %s`, (_what, languages) => {
    expect(paintedLang(languages)).toBe(negotiate(languages));
});

it(`prefers a stored choice, unless the app no longer ships it`, () => {
    expect(paintedLang([`de-DE`, `de`], `pl`)).toBe(`pl`);
    expect(paintedLang([`de-DE`, `de`], `sv`)).toBe(`de`);
});

// The Android app's own screens are in the phone's language, so its pages are too, whatever was picked elsewhere.
it(`wears the phone's language inside the Android app, over a stored choice`, () => {
    sessionStorage.setItem(`intentic.embed`, `native`);
    expect(paintedLang([`de-DE`, `de`], `pl`)).toBe(`de`);
});
