// Pins that the skin follows the scheme until somebody pins it, and that pinning it sets and clears data-skin.
// jsdom: the composable writes directly to the document. A skin used to fetch a webfont as it was applied and these
// also pinned that; every face is served from the app's own origin now, so there is no link left to assert on.
import "@intentic/testing/dom";
import { receivePreferenceChange } from "@intentic/ui/preference";
import { freshImport, stubGlobal } from "@intentic/testing/bun";

// Both modules are module-scope singletons. The theme is evaluated once, over a `prefers-color-scheme` this file can
// flip live, and the skin gets its own evaluation per case, since what it reads from storage as it loads is half of
// what these pin. useSkin must keep reaching useTheme through @intentic/ui/theme, not the barrel, or each evaluation
// drags in the whole component graph.

/** What the OS says. jsdom has no `matchMedia`, and the preload's stand-in never changes. */
const listeners = new Set<(event: { matches: boolean }) => void>();
let dark = false;
stubGlobal(`matchMedia`, (query: string) => ({
    get matches(): boolean {
        return dark && query.includes(`dark`);
    },
    addEventListener: (_name: string, listener: (event: { matches: boolean }) => void): void => void listeners.add(listener),
    removeEventListener: (_name: string, listener: (event: { matches: boolean }) => void): void => void listeners.delete(listener),
}));

const systemIs = (scheme: "light" | "dark"): void => {
    dark = scheme === `dark`;
    for (const listener of listeners) {
        listener({ matches: dark });
    }
};

// Imported after the stub above, so the one instance this file holds reads and follows it.
const { useTheme } = await import("@intentic/ui/theme");

const load = () => freshImport<typeof import("./useSkin")>("./useSkin", import.meta.url);
const root = () => document.documentElement;

beforeEach(() => {
    // The scheme is handed back to the system first, then what that wrote is cleared: the theme is one instance for
    // the whole file, so a case that pinned it would otherwise carry into the next.
    useTheme().set(`system`);
    systemIs(`light`);
    localStorage.clear();
    root().removeAttribute(`data-skin`);
    root().removeAttribute(`data-mode`);
});

describe(`useSkin`, () => {
    it(`wears sanctum when System is selected and the OS is dark`, async () => {
        systemIs(`dark`);
        const { useSkin } = await load();

        expect(useSkin().skin.value).toBe(`sanctum`);
        expect(root().getAttribute(`data-skin`)).toBe(`sanctum`);
    });

    it(`wears Sunset when nobody has chosen and the system is dark`, async () => {
        receivePreferenceChange({ key: `ui-color-scheme`, raw: null });
        systemIs(`dark`);
        const { useSkin } = await load();

        expect(useSkin().skin.value).toBe(`sanctum-sunset`);
        expect(root().getAttribute(`data-skin`)).toBe(`sanctum-sunset`);
    });

    it(`keeps an explicit dark scheme when switching from the default to Silver`, async () => {
        receivePreferenceChange({ key: `ui-color-scheme`, raw: null });
        const { useSkin } = await load();
        expect(useSkin().row.value).toBe(`sunset`);
        expect(useTheme().scheme.value).toBe(`dark`);

        useSkin().setLook(`silver`);

        expect(localStorage.getItem(`ui-color-scheme`)).toBe(`dark`);
        expect(localStorage.getItem(`ui-skin`)).toBe(`silver`);
    });

    it(`restores a pinned skin over what the system would have asked for`, async () => {
        systemIs(`light`);
        localStorage.setItem(`ui-skin`, `sanctum`);
        const { useSkin } = await load();

        expect(useSkin().skin.value).toBe(`sanctum`);
        expect(root().getAttribute(`data-skin`)).toBe(`sanctum`);
    });

    // The plain look has no dark of its own (2026-12-03: Dark is Sanctum), so a stored "none" is plain only by day.
    it(`wears sanctum over a stored "none" once the scheme is dark`, async () => {
        systemIs(`dark`);
        localStorage.setItem(`ui-skin`, `none`);
        const { useSkin } = await load();

        expect(useSkin().skin.value).toBe(`sanctum`);
        expect(root().getAttribute(`data-skin`)).toBe(`sanctum`);
    });

    it(`follows the system for an unknown stored skin`, async () => {
        systemIs(`dark`);
        localStorage.setItem(`ui-skin`, `neon`);
        const { useSkin } = await load();

        expect(useSkin().choice.value).toBe(`system`);
        expect(useSkin().skin.value).toBe(`sanctum`);
    });

    it(`turns the skin on: attribute, storage, and the dark scheme it is built for`, async () => {
        systemIs(`light`);
        const { useSkin } = await load();

        useSkin().setLook(`dark`);

        expect(root().getAttribute(`data-skin`)).toBe(`sanctum`);
        expect(root().getAttribute(`data-mode`)).toBe(`dark`);
        expect(localStorage.getItem(`ui-skin`)).toBe(`sanctum`);
    });

    it(`wears Sunset, Sanctum cut in slate, under its own name`, async () => {
        // Dark already, so pinning the scheme moves nothing: an instance an earlier case loaded would answer the move too.
        systemIs(`dark`);
        const { useSkin } = await load();

        useSkin().setLook(`sunset`);

        expect(root().getAttribute(`data-skin`)).toBe(`sanctum-sunset`);
        expect(localStorage.getItem(`ui-color-scheme`)).toBe(`dark`);
        expect(localStorage.getItem(`ui-skin`)).toBe(`sanctum-sunset`);
    });

    it(`receives "none" without moving the scheme, and keeps sanctum on while that scheme is dark`, async () => {
        systemIs(`dark`);
        localStorage.setItem(`ui-skin`, `sanctum`);
        const { useSkin } = await load();

        receivePreferenceChange({ key: `ui-skin`, raw: `none` });

        expect(root().getAttribute(`data-skin`)).toBe(`sanctum`);
        expect(useSkin().choice.value).toBe(`none`);
        expect(root().getAttribute(`data-mode`)).toBe(`dark`);
    });

    // Handing the skin back to the system must not pin the very scheme the reader just released.
    it(`hands the skin back to the system without pinning the scheme`, async () => {
        systemIs(`light`);
        localStorage.setItem(`ui-skin`, `sanctum`);
        const { useSkin } = await load();

        useSkin().setLook(`system`);

        expect(useSkin().skin.value).toBe(`none`);
        expect(root().hasAttribute(`data-skin`)).toBe(false);
        expect(localStorage.getItem(`ui-color-scheme`)).toBeNull();
    });
});

// The Android app hands its WebView the look it wears (app/environments/nativeApp.ts): the skin half of it is worn over
// the setting, writes nothing, and leaves the setting where it was once handed back.
describe(`a skin the Android app handed over`, () => {
    it(`is worn over the setting without storing it or pinning the scheme`, async () => {
        systemIs(`dark`);
        localStorage.setItem(`ui-skin`, `sanctum`);
        const { useSkin } = await load();

        useSkin().handLook(`silver`);

        expect(useSkin().skin.value).toBe(`silver`);
        expect(useSkin().handed.value).toBe(`silver`);
        expect(root().getAttribute(`data-skin`)).toBe(`silver`);
        expect(localStorage.getItem(`ui-skin`)).toBe(`sanctum`);
        expect(localStorage.getItem(`ui-color-scheme`)).toBeNull();

        useSkin().handLook(undefined);

        expect(useSkin().skin.value).toBe(`sanctum`);
    });
});

describe(`starting without a saved theme`, () => {
    it.each([`dark`, `silver`, `sunset`, `system`, `light`] as const)(`stores both halves when choosing %s`, async (name) => {
        receivePreferenceChange({ key: `ui-color-scheme`, raw: null });
        const { useSkin } = await load();
        const { row, setLook } = useSkin();
        expect(row.value).toBe(`sunset`);
        expect(useTheme().scheme.value).toBe(`dark`);
        expect(localStorage.getItem(`ui-color-scheme`)).toBeNull();
        expect(localStorage.getItem(`ui-skin`)).toBeNull();

        setLook(name);

        const pair = { dark: `sanctum`, silver: `silver`, sunset: `sanctum-sunset`, light: `none`, system: `system` };
        expect(localStorage.getItem(`ui-skin`)).toBe(pair[name]);
        expect(localStorage.getItem(`ui-color-scheme`)).toBe(name === `light` || name === `system` ? name : `dark`);
        expect(row.value).toBe(name);
    });

    it(`follows a partial preference arriving from another window and returns to Sunset on clear`, async () => {
        receivePreferenceChange({ key: `ui-color-scheme`, raw: null });
        const { useSkin } = await load();
        const { row } = useSkin();
        receivePreferenceChange({ key: `ui-color-scheme`, raw: `light` });
        expect(row.value).toBe(`light`);
        receivePreferenceChange({ key: `ui-color-scheme`, raw: null });
        expect(row.value).toBe(`sunset`);
        receivePreferenceChange({ key: `ui-skin`, raw: `silver` });
        expect(row.value).toBe(`silver`);
        expect(useTheme().scheme.value).toBe(`dark`);
        receivePreferenceChange({ key: null, raw: null });
        expect(row.value).toBe(`sunset`);
    });
});

describe(`System on Intentic OS`, () => {
    it(`is Sunset, whatever light the engine says after Light was worn`, async () => {
        stubGlobal(`__INTENTIC_DESKTOP__`, { osScreen: true });
        const { useSkin } = await load();
        useSkin().setLook(`system`);
        expect(root().getAttribute(`data-skin`)).toBe(`sanctum-sunset`);
        expect(useSkin().row.value).toBe(`system`);

        useSkin().setLook(`light`);
        expect(root().hasAttribute(`data-skin`)).toBe(false);
        systemIs(`dark`);
        systemIs(`light`);

        useSkin().setLook(`system`);
        expect(root().getAttribute(`data-mode`)).toBe(`dark`);
        expect(root().getAttribute(`data-skin`)).toBe(`sanctum-sunset`);
        useTheme().ownSystem.value = undefined;
    });
});
