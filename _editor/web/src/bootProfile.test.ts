import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { PROFILE_COOKIE, PROFILE_IDS, PROFILE_PARAM, PROFILE_STORAGE_KEY } from "@intentic/constants";
import { THEME_ROW, type ThemeRow, themeRowLook } from "./skins/themeRow";
import { bootScript } from "./bootScript.test-helper";

const read = (path: string): string => readFileSync(resolve(import.meta.dirname, path), `utf8`);
const html = read(`../index.html`);
const SCRIPT = await bootScript(`../index.html`);
const CARD = await bootScript(`../../desktop-app/index.html`);

const APP = `https://app.intentic.dev`;
const SCHEME = `ui-color-scheme`; // _editor/ui/src/composables/useTheme.ts
const SKIN = `ui-skin`; // src/skins/useSkin.ts
const AUDIENCE = `ui-audience`; // src/app/useAudience.ts

/** What the browser holds for this origin, and what the app around it says. */
interface Browser {
    readonly stored?: Record<string, string>;
    readonly cookie?: string;
    readonly readOnly?: boolean;
    /** This tab's session storage, where the Android app's WebView is remembered (app/environments/nativeApp.ts). */
    readonly tab?: Record<string, string>;
    /** The Android app's own object, as it injects it before any script runs. */
    readonly app?: { readonly look: () => string };
    /** The look the desktop app hands every page it builds before any script runs (windows/mode.rs `look_init_script`). */
    readonly desktopLook?: string;
    readonly carried?: { version: number; values: Record<string, string | null> };
    readonly name?: string;
}

/** What the reader's OS says; `silent` is a browser with no `matchMedia` at all. */
type Os = "light" | "dark" | "silent";

/** Boots `path`: what is stored, what the first frame wears, the address replaced (if it was) and the manifest named. */
const boot = (path: string, browser: Browser = {}, os: Os = `light`, script = SCRIPT) => {
    const stored = { ...browser.stored };
    // The served markup's own attributes: the script corrects these, it does not write them from nothing.
    const worn = new Map(
        [...(/<html([^>]*)>/u.exec(html)?.[1] ?? ``).matchAll(/([\w-]+)="([^"]*)"/gu)].map(([, name = ``, value = ``]) => [name, value]),
    );
    let url: string | undefined;
    let manifest: string | undefined;
    const storageOver = (held: Record<string, string>) => ({
        getItem: (key: string) => held[key] ?? null,
        setItem: (key: string, value: string) => {
            if (browser.readOnly) {
                throw new Error(`Storage is read-only`);
            }
            held[key] = value;
        },
        removeItem: (key: string) => void delete held[key],
    });
    const document = {
        documentElement: {
            setAttribute: (name: string, value: string) => worn.set(name, value),
            removeAttribute: (name: string) => worn.delete(name),
        },
        querySelector: (selector: string) => ({
            setAttribute: (_name: string, value: string) => void (manifest = selector.includes(`manifest`) ? value : manifest),
        }),
        cookie: browser.cookie ?? ``,
    };
    const window = {
        location: { href: `${APP}${path}` },
        history: { replaceState: (_state: null, _title: string, next: string) => void (url = next) },
        localStorage: storageOver(stored),
        sessionStorage: storageOver({ ...browser.tab }),
        intenticNative: browser.app,
        __INTENTIC_LOOK__: browser.desktopLook,
        __INTENTIC_WEAR__: undefined as (() => void) | undefined,
        __INTENTIC_PREFS__: browser.carried,
        name: browser.name,
        ...(os === `silent` ? {} : { matchMedia: (query: string) => ({ matches: os === `dark` && query.includes(`dark`) }) }),
    };
    // running our own checked-in script, with its globals shadowed by arguments
    new Function(`globalThis`, `document`, `window`, `navigator`, script)(window, document, window, { languages: [`en`] });
    const look = () => [worn.get(`data-mode`), worn.get(`data-skin`)];
    /** What the page wears once the app has set `handed` on it and asked it to paint again. */
    const wear = (handed: string) => {
        Object.assign(window, { __INTENTIC_LOOK__: handed });
        window[`__INTENTIC_WEAR__`]?.();
        return look();
    };
    return { stored, url, manifest, offline: worn.get(`data-look`), look: look(), wear };
};

const DAYLIGHT = [undefined, undefined];
const SANCTUM = [`dark`, `sanctum`];
const SUNSET = [`dark`, `sanctum-sunset`];

/** What the first frame of a look is dressed in. */
const wornOf = (row: ThemeRow) => {
    const { scheme, skin } = themeRowLook(row);
    return [scheme === `dark` ? scheme : undefined, skin === `none` ? undefined : skin];
};
/** Each look, under each light the OS may be in: no look follows it. */
const EVERY_LOOK = THEME_ROW.flatMap((row) => ([`light`, `dark`] as const).map((os) => [row, os] as const));

/** A link into the app that names a profile, as intentic.dev wrote them until 2026-12-13. */
const link = (path: string, profile: string): string => `${path}${path.includes(`?`) ? `&` : `?`}${PROFILE_PARAM}=${profile}`;

// What a desk link left in a browser until 2026-11: daylight, unskinned and a maker's words, under the profile's name.
const DESK_SEEDED = { [SCHEME]: `light`, [SKIN]: `none`, [AUDIENCE]: `maker`, [PROFILE_STORAGE_KEY]: `desk` };

describe(`arriving with a profile`, () => {
    // The reader's look is their own and the words follow the sandbox: a link names neither, and the newer link wins.
    it.each(PROFILE_IDS)(`remembers %s, takes it off the address, and leaves everything else the browser holds`, (profile) => {
        const browsers: Record<string, string>[] = [{}, { [SCHEME]: `dark`, [SKIN]: `sanctum`, [AUDIENCE]: `developer` }, DESK_SEEDED];
        for (const held of browsers) {
            expect(boot(link(`/setup?machine=hosted`, profile), { stored: held })).toMatchObject({
                stored: { ...held, [PROFILE_STORAGE_KEY]: profile },
                url: `/setup?machine=hosted`,
            });
        }
    });

    // The cookie is the site's memory of its own skin, on the domain both origins share: only a link preselects here.
    it.each([
        [`no profile`, `/login`, {}],
        [`a profile it does not ship`, link(`/login`, `constructor`), {}],
        [`only the site's cookie`, `/login`, { cookie: `_ga=GA1.1.1; ${PROFILE_COOKIE}=desk; other=1` }],
    ])(`stores nothing and leaves the address alone for %s`, (_what, path, browser) => {
        expect(boot(path, browser, `dark`)).toMatchObject({ stored: {}, url: undefined, look: SUNSET });
    });
});

describe(`the light the first frame is painted in`, () => {
    it.each<[string, Record<string, string>, Os, (string | undefined)[]]>([
        [`the Sunset default on a dark system`, {}, `dark`, SUNSET],
        [`the Sunset default on a light system`, {}, `light`, SUNSET],
        [`the Sunset default without a system query`, {}, `silent`, SUNSET],
        // What every link from intentic.dev wrote until 2026-11: nobody's choice.
        [`Sunset over an old System on a dark system`, { [SCHEME]: `system`, [SKIN]: `system` }, `dark`, SUNSET],
        [`Sunset over an old System on a light system`, { [SCHEME]: `system`, [SKIN]: `system` }, `light`, SUNSET],
        [`Sunset over half an old System`, { [SCHEME]: `system` }, `dark`, SUNSET],
        [`light pinned over a dark system`, { [SCHEME]: `light` }, `dark`, DAYLIGHT],
        [`dark pinned over a light system`, { [SCHEME]: `dark` }, `light`, SANCTUM],
        [`dark with no skin`, { [SCHEME]: `dark`, [SKIN]: `none` }, `light`, SANCTUM],
        [`sanctum pinned under a light system`, { [SKIN]: `sanctum` }, `light`, SANCTUM],
        // Every setting is the signed-in account's (_editor/ui/src/lib/browserStorage.ts), never another's on this browser.
        [
            `the signed-in account's own`,
            { "intentic.signedInAs": `b`, [`intentic@a/${SCHEME}`]: `dark`, [`intentic@b/${SCHEME}`]: `light` },
            `dark`,
            DAYLIGHT,
        ],
        [`the whole browser's, where that account has none`, { "intentic.signedInAs": `b`, [SCHEME]: `dark` }, `light`, SANCTUM],
    ])(`follows %s`, (_what, stored, os, look) => {
        const booted = boot(`/login`, { stored }, os);
        expect(booted.look).toEqual(look);
        // An installed app's Android navigation bar takes the manifest's theme_color, and a manifest cannot say "in the dark".
        expect(booted.manifest).toBe(look[0] === `dark` ? `/manifest-dark.webmanifest` : undefined);
    });

    it(`ships a dark manifest that differs from the light one in its colours alone`, () => {
        const uncoloured = (name: string) => ({ ...JSON.parse(read(`../public/${name}`)), theme_color: ``, background_color: `` });
        expect(uncoloured(`manifest-dark.webmanifest`)).toEqual(uncoloured(`manifest.webmanifest`));
    });
});

// The Android app's WebView wears the app's look over the one stored here, and writes nothing.
describe(`the first frame inside the Android app`, () => {
    const chosen = { [SCHEME]: `light`, [SKIN]: `none` };

    it.each(EVERY_LOOK)(`wears %s under a %s system, over the reader's own choice`, (row, os) => {
        expect(boot(`/settings?embed=native&look=${row}`, { stored: chosen }, os)).toMatchObject({ look: wornOf(row), stored: chosen });
    });

    it.each<[string, string, Browser, (string | undefined)[]]>([
        [`the app's object over the address`, `/settings?embed=native&look=light`, { app: { look: () => `silver` } }, wornOf(`silver`)],
        [`the tab's memory after a reload`, `/settings`, { tab: { "intentic.embed": `native`, "intentic.embed.look": `dark` } }, SANCTUM],
        [`a browser's own choice, whatever look the address names`, `/settings?look=dark`, { stored: chosen }, DAYLIGHT],
        [
            `a browser's own choice over a look with no app to go with it`,
            `/settings`,
            { stored: chosen, tab: { "intentic.embed.look": `dark` } },
            DAYLIGHT,
        ],
    ])(`takes %s`, (_what, path, browser, look) => {
        expect(boot(path, browser).look).toEqual(look);
    });
});

// The desktop app's pages are origins with a storage each. The app hands each the look the reader was last seen in, which
// a page adopts while its origin holds no look the reader chose, so a first sandbox opens in the look the app just showed.
describe(`the first frame of a page the desktop app built`, () => {
    it.each(EVERY_LOOK.filter(([row]) => row !== `sunset`))(`adopts and stores %s under a %s system`, (row, os) => {
        const { scheme, skin } = themeRowLook(row);
        expect(boot(`/`, { desktopLook: row }, os)).toMatchObject({ look: wornOf(row), stored: { [SCHEME]: scheme, [SKIN]: skin } });
    });

    // Nobody need have picked either: the default, and System, which an app from before 2026-12-31 may still hold.
    it.each([`sunset`, `system`])(`opens in the default and stores nothing when handed %s`, (desktopLook) => {
        const first = boot(`/`, { desktopLook }, `dark`);
        expect(first.look).toEqual(SUNSET);
        expect(first.stored).toEqual({});
    });

    // The daylight a desk link wrote before 2026-11 was never the reader's; the same pair anywhere else is one they picked.
    it.each<[string, string, Record<string, string>, boolean]>([
        [`nothing, on the page a desk sign-in opens`, link(`/desktop-auth/complete?handoff=h`, `desk`), {}, true],
        [`what an old desk link wrote`, `/`, DESK_SEEDED, true],
        [`Dark picked since over what an old desk link wrote`, `/`, { ...DESK_SEEDED, [SCHEME]: `dark` }, false],
        [`Light picked`, `/`, { [SCHEME]: `light`, [SKIN]: `none` }, false],
        [`Light picked under another profile`, `/`, { [SCHEME]: `light`, [SKIN]: `none`, [PROFILE_STORAGE_KEY]: `default` }, false],
    ])(`over %s`, (_what, path, held, adopted) => {
        const { stored } = boot(path, { stored: held, desktopLook: `silver` });
        expect([stored[SKIN], stored[AUDIENCE]]).toEqual([adopted ? `silver` : held[SKIN], held[AUDIENCE]]);
    });

    it(`keeps the first frame in sync with the editor when a desktop look cannot be saved`, () => {
        expect(boot(`/`, { readOnly: true, desktopLook: `light` })).toMatchObject({ stored: {}, look: SUNSET });
    });

    it(`ignores a look it cannot name, and one handed to a page the Android app dresses`, () => {
        expect(boot(`/`, { desktopLook: `neon` }).stored).toEqual({});
        expect(boot(`/settings?embed=native&look=light`, { desktopLook: `sanctum` })).toMatchObject({ look: DAYLIGHT, stored: {} });
    });
});

it.each([`local`, `sandbox`, `browser`, `copy`, `offline`, `demo`])(`%s honors the default and saved choices before paint`, async (page) => {
    const script = await bootScript(page === `demo` ? `../../../_site/demo/index.html` : `../../desktop-app/${page}.html`);
    for (const [stored, expected] of [
        [{}, SUNSET],
        [{ [SCHEME]: `system`, [SKIN]: `system` }, SUNSET],
        [{ [SCHEME]: `light`, [SKIN]: `none` }, DAYLIGHT],
        [{ [SKIN]: `sanctum` }, SANCTUM],
    ] as const) {
        const first = boot(`/`, { stored }, `light`, script);
        expect(first.stored).toEqual(stored);
        if (page === `offline`) {
            expect(first.offline).toBe(expected[1] ?? `light`);
        } else {
            expect(first.look).toEqual(expected);
        }
    }
});

// The quit question, the sign-in card, the file picker and This computer: the app says what they wear.
describe(`a card of the desktop app's own`, () => {
    it.each(EVERY_LOOK)(`wears %s under a %s system, and stores nothing`, (row, os) => {
        const card = boot(`/`, { desktopLook: row }, os, CARD);
        expect(card.look).toEqual(wornOf(row));
        expect(card.stored).toEqual({});
    });

    it(`is Sunset where the app says nothing, and changes with the reader's look while it is up`, () => {
        const card = boot(`/`, {}, `light`, CARD);
        expect(card.look).toEqual(SUNSET);
        expect(card.wear(`light`)).toEqual(DAYLIGHT);
        expect(card.wear(`silver`)).toEqual(wornOf(`silver`));
    });
});

it(`keeps an account's own look when the desktop offers another`, () => {
    const stored = { "intentic.signedInAs": `a`, "intentic@a/ui-color-scheme": `light`, "intentic@a/ui-skin": `none` };
    expect(boot(`/`, { stored, desktopLook: `sunset` })).toMatchObject({ stored, look: DAYLIGHT });
});

it(`replaces only the old browser-wide Desk seed, even for an account whose ID needs escaping`, () => {
    const seeded = { ...DESK_SEEDED, "intentic.signedInAs": `a/b` };
    const saved = { ...seeded, "intentic@a%2Fb/ui-color-scheme": `light`, "intentic@a%2Fb/ui-skin": `none` };
    expect(boot(`/`, { stored: saved, desktopLook: `dark` })).toMatchObject({ stored: saved, look: DAYLIGHT });
    const first = boot(`/`, { stored: seeded, desktopLook: `dark` });
    expect(first.look).toEqual(SANCTUM);
    expect(first.stored).toEqual({
        "intentic.signedInAs": `a/b`,
        "intentic@a%2Fb/ui-color-scheme": `dark`,
        "intentic@a%2Fb/ui-skin": `sanctum`,
        [PROFILE_STORAGE_KEY]: `desk`,
        [AUDIENCE]: `maker`,
    });
});

it(`paints the newer desktop preferences before considering the last window's look`, async () => {
    const script = await bootScript(`../../desktop-app/local.html`);
    const stored = { [SCHEME]: `light`, [SKIN]: `none`, "intentic.prefs-version": `12` };
    const carried = { version: 13, values: { [SCHEME]: `dark`, [SKIN]: `sanctum` } };
    expect(boot(`/`, { stored, carried, desktopLook: `sunset` }, `light`, script)).toMatchObject({
        look: SANCTUM,
        stored: { ...carried.values, "intentic.prefs-version": `13` },
    });
    expect(boot(`/`, { stored, carried: { ...carried, version: 12 } }, `light`, script)).toMatchObject({ stored, look: DAYLIGHT });
});

it(`opens the isolated hero in Sunset without changing the visitor's demo`, async () => {
    const script = await bootScript(`../../../_site/demo/index.html`);
    const stored = { [SCHEME]: `dark`, [SKIN]: `sanctum` };
    expect(boot(`/?mode=desk`, { name: `intentic-demo-hero`, stored }, `light`, script)).toMatchObject({ stored, look: SUNSET });
    expect(boot(`/?mode=desk`, { stored }, `light`, script).look).toEqual(DAYLIGHT);
});
