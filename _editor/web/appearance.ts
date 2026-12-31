// Runs before stylesheets and Vue. Vite inlines only the branches for this page (vite.appearance.ts).
import { isLocale, LOCALE_KEY, negotiate } from "@intentic/ui/locales";
import { deviceKey, peekSetting, removeStoredValue, storedValue, storeValue } from "@intentic/ui/storage";
import { lookName, resolveLook, themeRowLook, type ThemeRow } from "./src/skins/themeRow";

// `card` is a card of the desktop app's own (its index.html), which is handed what it wears and keeps nothing.
declare const APPEARANCE_PAGE: "web" | "local" | "browser" | "sandbox" | "copy" | "offline" | "demo" | "card";
declare global {
    interface Window {
        __INTENTIC_LOOK__?: unknown;
        /** Paints a card that is up again, in what the app has just set (windows/mode.rs `wear_script`). */
        __INTENTIC_WEAR__?: () => void;
    }
}

const root = document.documentElement;
const hero = APPEARANCE_PAGE === `demo` && window.name === `intentic-demo-hero`;
const profileKey = deviceKey(`ui-profile`);
const schemeKey = `ui-color-scheme`;
const skinKey = `ui-skin`;

const saveLook = (name: ThemeRow): void => {
    const pair = themeRowLook(name);
    storeValue(schemeKey, pair.scheme);
    storeValue(skinKey, pair.skin);
};

const restoreLocal = (): void => {
    const carried = window.__INTENTIC_PREFS__;
    if (
        !carried ||
        typeof carried !== `object` ||
        !(`version` in carried) ||
        typeof carried.version !== `number` ||
        !(`values` in carried) ||
        !carried.values ||
        typeof carried.values !== `object` ||
        carried.version <= (Number(storedValue(`intentic.prefs-version`)) || 0)
    ) {
        return;
    }
    for (const [key, value] of Object.entries(carried.values)) {
        if (/^ui-[a-z0-9-]+$/u.test(key)) {
            if (value === null) {
                removeStoredValue(key);
            } else if (typeof value === `string`) {
                storeValue(key, value);
            }
        }
    }
    storeValue(`intentic.prefs-version`, String(carried.version));
};

const url = new URL(window.location.href);
const query = url.searchParams;
const native = APPEARANCE_PAGE === `web` && (query.get(`embed`) ?? storedValue(`intentic.embed`, `session`)) === `native`;
const nativeLook = (): ThemeRow | undefined => {
    if (!native) {
        return undefined;
    }
    try {
        const name = lookName(window.intenticNative?.look?.());
        if (name !== undefined) {
            return name;
        }
    } catch {
        // A WebView bridge may not be ready yet.
    }
    return lookName(query.get(`look`)) ?? lookName(storedValue(`intentic.embed.look`, `session`));
};

if (APPEARANCE_PAGE === `local`) {
    restoreLocal();
}
if (APPEARANCE_PAGE === `web`) {
    const profile = query.get(`profile`);
    if (profile === `default` || profile === `desk`) {
        storeValue(profileKey, profile);
        query.delete(`profile`);
        try {
            window.history.replaceState(null, ``, url.pathname + url.search + url.hash);
        } catch {
            // A restricted frame can still paint its preferences.
        }
    }
}
if (APPEARANCE_PAGE === `demo` && !hero && (query.get(`mode`) || storedValue(`intentic.demo.mode`, `session`)) === `desk`) {
    saveLook(`light`);
    storeValue(`ui-audience`, `maker`);
    storeValue(`ui-diff-prose`, `on`);
}

if (APPEARANCE_PAGE !== `demo` && APPEARANCE_PAGE !== `offline`) {
    const size = native ? null : peekSetting(`ui-text-size`).value;
    if (size && [`90`, `default`, `large`, `135`, `150`, `175`, `200`].includes(size)) {
        root.setAttribute(`data-text-size`, size);
    }
    const locale = native ? undefined : peekSetting(LOCALE_KEY).value;
    root.setAttribute(`lang`, isLocale(locale) ? locale : negotiate(navigator.languages ?? [navigator.language]));
}

const initialLook = (): ThemeRow => {
    const handed = nativeLook();
    if (handed) {
        return handed;
    }
    if (hero) {
        return resolveLook(null, null);
    }
    let scheme = peekSetting(schemeKey);
    let skin = peekSetting(skinKey);
    const desktop = lookName(window[`__INTENTIC_LOOK__`]);
    if (APPEARANCE_PAGE === `card`) {
        return desktop ?? resolveLook(null, null);
    }
    if (desktop && APPEARANCE_PAGE !== `demo` && APPEARANCE_PAGE !== `copy`) {
        if (APPEARANCE_PAGE === `offline`) {
            return desktop;
        }
        // Old desk links seeded browser-wide Light. Never replace a signed-in account's own choice.
        const seeded =
            APPEARANCE_PAGE === `web` &&
            storedValue(profileKey) === `desk` &&
            !scheme.fromAccount &&
            !skin.fromAccount &&
            (scheme.value === undefined || scheme.value === `light`) &&
            (skin.value === undefined || skin.value === `none`);
        // The default is kept as nobody's choice, or the next one would never reach this page.
        const picked = desktop !== resolveLook(null, null);
        if ((picked && scheme.value === undefined && skin.value === undefined) || seeded) {
            saveLook(desktop);
            // Storage can be read-only. Paint what the running editor will read.
            scheme = peekSetting(schemeKey);
            skin = peekSetting(skinKey);
        }
    }
    return resolveLook(scheme.value ?? null, skin.value ?? null);
};

const paint = (): void => {
    const { scheme, skin } = themeRowLook(initialLook());
    if (APPEARANCE_PAGE === `offline`) {
        root.setAttribute(`data-look`, skin === `none` ? `light` : skin);
        return;
    }
    if (scheme === `dark`) {
        root.setAttribute(`data-mode`, scheme);
    } else {
        root.removeAttribute(`data-mode`);
    }
    if (skin === `none`) {
        root.removeAttribute(`data-skin`);
    } else {
        root.setAttribute(`data-skin`, skin);
    }
    const canvas = skin === themeRowLook(`sunset`).skin ? `#090c15` : scheme === `dark` ? `#141210` : `#f4f1ec`;
    document.querySelector('meta[name="theme-color"]')?.setAttribute(`content`, canvas);
    if (scheme === `dark`) {
        document.querySelector('link[rel="manifest"]')?.setAttribute(`href`, `/manifest-dark.webmanifest`);
    }
};
paint();
if (APPEARANCE_PAGE === `card`) {
    window[`__INTENTIC_WEAR__`] = paint;
}
