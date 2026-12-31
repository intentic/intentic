// Pins that the app opens in Sunset until somebody chooses, and that choosing a look sets data-skin and data-mode together.
// jsdom: the composable writes directly to the document. A skin used to fetch a webfont as it was applied and these
// also pinned that; every face is served from the app's own origin now, so there is no link left to assert on.
import "@intentic/testing/dom";
import { receivePreferenceChange } from "@intentic/ui/preference";
import { useTheme } from "@intentic/ui/theme";
import { THEME_ROW, themeRowLook } from "./themeRow";
import { useSkin } from "./useSkin";

// One instance for the file, as in a window: a second evaluation would dress the same document beside the first.
const root = () => document.documentElement;
const worn = () => [root().getAttribute(`data-mode`), root().getAttribute(`data-skin`)];
const stored = () => [localStorage.getItem(`ui-color-scheme`), localStorage.getItem(`ui-skin`)];

const SUNSET = [`dark`, `sanctum-sunset`];
const SANCTUM = [`dark`, `sanctum`];
const LIGHT = [null, null];

/** Both halves as this browser holds them, told to this window as another one would tell it. */
const store = (scheme: string | null, skin: string | null): void => {
    localStorage.clear();
    for (const [key, raw] of [
        [`ui-color-scheme`, scheme],
        [`ui-skin`, skin],
    ] as const) {
        if (raw !== null) {
            localStorage.setItem(key, raw);
        }
        receivePreferenceChange({ key, raw });
    }
};

beforeEach(() => store(null, null));

describe(`what the page wears`, () => {
    it.each<[string | null, string | null, (string | null)[]]>([
        [null, null, SUNSET],
        [`system`, `system`, SUNSET],
        [null, `neon`, SUNSET],
        [null, `sanctum`, SANCTUM],
        // The plain look has no dark of its own (2026-12-03: it is Sanctum).
        [`dark`, `none`, SANCTUM],
        [`light`, `none`, LIGHT],
        [`dark`, `silver`, [`dark`, `silver`]],
    ])(`with %s and %s stored`, (scheme, skin, expected) => {
        store(scheme, skin);

        expect(worn()).toEqual(expected);
        expect(stored()).toEqual([scheme, skin]);
    });
});

describe(`choosing a look`, () => {
    it.each(THEME_ROW)(`wears %s at once and stores both halves, over no choice and over an old System`, (name) => {
        const { scheme, skin } = themeRowLook(name);
        for (const before of [null, `system`]) {
            store(before, before);
            expect(useSkin().row.value).toBe(`sunset`);

            useSkin().setLook(name);

            expect(stored()).toEqual([scheme, skin]);
            expect(useSkin().row.value).toBe(name);
            expect(useTheme().scheme.value).toBe(scheme);
            expect(worn()).toEqual([scheme === `dark` ? `dark` : null, skin === `none` ? null : skin]);
        }
    });

    it(`goes from any look to any other`, () => {
        for (const from of THEME_ROW) {
            for (const to of THEME_ROW) {
                useSkin().setLook(from);
                useSkin().setLook(to);
                expect(useSkin().row.value).toBe(to);
            }
        }
    });
});

describe(`a choice made in another window`, () => {
    it(`is followed half by half, and back to Sunset once both are cleared`, () => {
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

// The Android app hands its WebView the look it wears (app/environments/nativeApp.ts): worn over the setting, writes
// nothing, and leaves the setting where it was once handed back.
describe(`a look the Android app handed over`, () => {
    it(`is worn over the setting without storing it`, () => {
        store(null, `sanctum`);

        useSkin().handLook(`light`);

        expect(useSkin().row.value).toBe(`light`);
        expect(worn()).toEqual(LIGHT);
        expect(stored()).toEqual([null, `sanctum`]);

        useSkin().handLook(undefined);

        expect(worn()).toEqual(SANCTUM);
    });
});
