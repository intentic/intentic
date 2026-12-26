import "@intentic/testing/dom";
import { receivePreferenceChange } from "@intentic/ui/preference";
import { freshImport } from "@intentic/testing/bun";

// Never imports the settings page: calls installDocumentAppearance directly, mirroring main.ts, so a preference wired
// only into that page's import graph would fail here too.
const { installDocumentAppearance } = await import("./documentAppearance");

const root = () => document.documentElement;

// The skin reads storage and paints <html> as it is evaluated, so each case gets its own evaluation of it; the newest
// one is the one a change from another window reaches, since a preference holds the last that claimed its key. The
// scheme and text size stay the one instance per window, which is what those changes reach.
const boot = async (): Promise<void> => {
    await freshImport<typeof import("../../skins/useSkin")>("../../skins/useSkin", import.meta.url);
    await freshImport<typeof import("../../skins/useWallpaper")>("../../skins/useWallpaper", import.meta.url);
    installDocumentAppearance();
};

// A storage event arrives after the other window has updated the shared preferences.
const changeElsewhere = (key: string, raw: string | null): void => {
    if (raw === null) {
        localStorage.removeItem(key);
    } else {
        localStorage.setItem(key, raw);
    }
    receivePreferenceChange({ key, raw });
};

beforeEach(() => {
    localStorage.clear();
    root().removeAttribute(`data-skin`);
    root().removeAttribute(`data-mode`);
    root().removeAttribute(`data-text-size`);
    root().removeAttribute(`data-wallpaper`);
    root().removeAttribute(`data-motion`);
});

describe(`installDocumentAppearance`, () => {
    it(`applies a stored skin`, async () => {
        localStorage.setItem(`ui-skin`, `sanctum`);
        await boot();

        // beforeEach strips the attribute, so it can only be back because useSkin read storage and wrote it —
        // this is not the anti-flash markup surviving.
        expect(root().getAttribute(`data-skin`)).toBe(`sanctum`);
    });

    it.each([
        [`ui-skin`, `sanctum`, `data-skin`],
        [`ui-wallpaper`, `mist`, `data-wallpaper`],
        [`ui-color-scheme`, `dark`, `data-mode`],
        [`ui-text-size`, `large`, `data-text-size`],
    ])(`makes %s, set to %s in another window, land here`, async (key, raw, attribute) => {
        await boot();
        if (key === `ui-color-scheme`) {
            changeElsewhere(key, `light`);
        }
        changeElsewhere(key, raw);

        expect(root().getAttribute(attribute)).toBe(raw);
    });

    // The Theme row's Light stores both halves. Dark is Sanctum (2026-12-03), so `none` is plain only under a light
    // scheme, and the scheme is one instance per window that an earlier case may have left dark.
    it(`drops a skin back to none when Light is chosen`, async () => {
        localStorage.setItem(`ui-skin`, `sanctum`);
        await boot();
        changeElsewhere(`ui-color-scheme`, `light`);
        changeElsewhere(`ui-skin`, `none`);

        expect(root().hasAttribute(`data-skin`)).toBe(false);
    });

    it(`follows the stored dark scheme when another window clears the skin`, async () => {
        localStorage.setItem(`ui-skin`, `silver`);
        await boot();
        changeElsewhere(`ui-color-scheme`, `dark`);
        changeElsewhere(`ui-skin`, null);

        expect(root().getAttribute(`data-skin`)).toBe(`sanctum`);
    });

    it(`returns to Sunset when another window clears both preferences`, async () => {
        await boot();
        changeElsewhere(`ui-color-scheme`, `light`);
        changeElsewhere(`ui-skin`, `none`);
        localStorage.clear();
        receivePreferenceChange({ key: null, raw: null });

        expect(root().getAttribute(`data-skin`)).toBe(`sanctum-sunset`);
        expect(root().getAttribute(`data-mode`)).toBe(`dark`);
    });
});
