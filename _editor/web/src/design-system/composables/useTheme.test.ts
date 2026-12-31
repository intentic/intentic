import "@intentic/testing/dom";
import { freshImport, stubGlobal, unstubAllGlobals } from "@intentic/testing/bun";

// The module reads the announcement and storage once, at module scope, so each case needs its own evaluation of it;
// freshImport takes a URL, which is what the package subpath resolves to.
const THEME = import.meta.resolve("@intentic/ui/theme");
const load = () => freshImport<typeof import("@intentic/ui/theme")>(THEME, import.meta.url);
const root = () => document.documentElement;

beforeEach(() => {
    localStorage.clear();
    root().removeAttribute(`data-mode`);
    unstubAllGlobals();
});

describe(`the scheme nobody has chosen`, () => {
    it.each([null, `system`])(`is dark on a light system, with %s stored`, async (stored) => {
        stubGlobal(`matchMedia`, (query: string) => ({ matches: query.includes(`light`), addEventListener: () => undefined, removeEventListener: () => undefined }));
        if (stored !== null) {
            localStorage.setItem(`ui-color-scheme`, stored);
        }
        const { useTheme } = await load();

        expect(useTheme().scheme.value).toBe(`dark`);
        expect(useTheme().storedChoice.value).toBeNull();
        expect(root().getAttribute(`data-mode`)).toBe(`dark`);
        expect(localStorage.getItem(`ui-color-scheme`)).toBe(stored);
    });
});

describe(`a scheme somebody chose`, () => {
    it(`is worn and stored`, async () => {
        const { useTheme } = await load();

        useTheme().set(`light`);

        expect(useTheme().scheme.value).toBe(`light`);
        expect(root().hasAttribute(`data-mode`)).toBe(false);
        expect(localStorage.getItem(`ui-color-scheme`)).toBe(`light`);
    });

    it(`is stored even where it is the one already worn`, async () => {
        const { useTheme } = await load();

        useTheme().set(`dark`);

        expect(localStorage.getItem(`ui-color-scheme`)).toBe(`dark`);
    });
});

// The desktop app's own faces stand INSIDE a workspace and are handed its scheme by the binary before they paint
// (windows.rs `face_init_script`); that is a fact about the window, not a preference this page may hold.
describe(`a scheme the desktop app announced`, () => {
    it(`outranks the setting`, async () => {
        localStorage.setItem(`ui-color-scheme`, `light`);
        stubGlobal(`__INTENTIC_MODE__`, `dark`);
        const { useTheme } = await load();

        expect(useTheme().scheme.value).toBe(`dark`);
        expect(root().getAttribute(`data-mode`)).toBe(`dark`);
    });
});

// The Android app hands its WebView the look it wears (web's app/environments/nativeApp.ts). Worn, never stored: the
// reader's own choice is still underneath once it is handed back.
describe(`a scheme the Android app handed over`, () => {
    it(`outranks the setting, and writes nothing`, async () => {
        localStorage.setItem(`ui-color-scheme`, `light`);
        const { useTheme } = await load();

        useTheme().hand(`dark`);

        expect(useTheme().scheme.value).toBe(`dark`);
        expect(useTheme().handed.value).toBe(`dark`);
        expect(root().getAttribute(`data-mode`)).toBe(`dark`);
        expect(useTheme().choice.value).toBe(`light`);
        expect(localStorage.getItem(`ui-color-scheme`)).toBe(`light`);
    });
});
