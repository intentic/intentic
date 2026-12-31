import "@intentic/testing/dom";
import PrimeVue from "primevue/config";
import type { LocalBrowserRoster } from "../../../app/environments/localHost";
import { BROWSING_SOURCE } from "../../../features/browsers/omnibox/browsingSource";
import { provided } from "../../../testing/inSetup";
import { mounting } from "../../../testing/mounting";
import NewTab from "./NewTab.vue";

// What a person can open, on a new tab: every sandbox of theirs and the apps of the pinned ones, or the way to have one.

const mount = mounting();

// On Intentic OS the app says so before the page loads (app/environments/osScreen.ts).
const onIntenticOs = (): void => {
    window.__INTENTIC_DESKTOP__ = { version: `1.0.0`, installId: `i-1`, update: null, osScreen: true };
};
afterEach(() => {
    delete window.__INTENTIC_DESKTOP__;
});
const named = (place: HTMLElement): (string | undefined)[] =>
    [...place.querySelectorAll<HTMLElement>(`button`)].map((one) => one.textContent?.trim());

const NOTHING_VISITED = provided(BROWSING_SOURCE, {
    history: async () => ({ profile: `_own`, cursor: `1`, full: true, entries: [], removed: [], terms: [], profiles: [`_own`] }),
    forget: async () => 0,
    suggest: async (q: string) => ({ q, suggestions: [] }),
});

const newTab = (roster: Partial<LocalBrowserRoster>) => {
    const went: string[] = [];
    const opened: string[] = [];
    const pinned: [sandbox: string, on: boolean][] = [];
    const passwords: true[] = [];
    const place = mount(
        NewTab,
        {
            roster: { signedIn: true, sandboxes: [], ...roster },
            onGo: (path: string) => void went.push(path),
            onOpen: (url: string) => void opened.push(url),
            onPin: (sandbox: string, on: boolean) => void pinned.push([sandbox, on]),
            onPasswords: () => void passwords.push(true),
        },
        { plugins: [(app) => app.use(PrimeVue, { unstyled: true })], provides: [NOTHING_VISITED] },
    );
    const press = (words: string): void =>
        [...place.querySelectorAll<HTMLElement>(`button`)]
            .find((one) => one.ariaLabel === words || one.textContent?.includes(words) === true)
            ?.click();
    return { place, went, opened, pinned, passwords, press };
};

it(`opens the sandbox pressed, and pins one without opening it`, () => {
    const tab = newTab({
        sandboxes: [
            { id: `shop`, name: `Shop`, pinned: true },
            { id: `docs`, name: `Docs` },
        ],
    });
    tab.press(`Docs`);
    expect(tab.went).toEqual([`/?sandbox=docs`]);
    tab.press(`Unpin Shop`);
    tab.press(`Pin Docs`);
    expect(tab.pinned).toEqual([
        [`shop`, false],
        [`docs`, true],
    ]);
    expect(tab.went).toHaveLength(1);
});

it(`opens a pinned sandbox's app in that sandbox`, () => {
    const app = (key: string, name: string) => ({ key: `debian:${key}`, name, mark: { color: `#5c5543` }, running: false });
    const tab = newTab({
        sandboxes: [{ id: `shop`, name: `Shop`, pinned: true, apps: [app(`gimp`, `GIMP`), app(`code`, `Code`)] }],
    });
    tab.press(`Code`);
    tab.press(`GIMP`);
    expect(tab.went).toEqual([`/s/shop/floating/app?app=debian%3Acode&name=Code`, `/s/shop/floating/app?app=debian%3Agimp&name=GIMP`]);
});

it(`is the way to a first sandbox for a person with none, and to sign in for nobody`, () => {
    const none = newTab({});
    none.press(`Add sandbox`);
    expect(none.went[0]).toContain(`add`);
    const nobody = newTab({ signedIn: false });
    nobody.press(`Sign in`);
    expect(nobody.went).toEqual([`/login`]);
});

it(`has nothing of a PC's where that has a desktop of its own`, () => {
    expect(named(newTab({ sandboxes: [{ id: `shop`, name: `Shop` }] }).place)).toEqual([expect.stringContaining(`Shop`), ``, `Add sandbox`]);
});

/* ---- On Intentic OS, whose desktop it is ------------------------------------------------------------------------- */

const DOWNLOADS = `file:///var/home/intentic/Downloads/`;

it(`is a way to files, sites and settings before there is a sandbox, an account or a site gone to`, () => {
    onIntenticOs();
    const nobody = newTab({ signedIn: false, downloads: DOWNLOADS });
    expect(named(nobody.place).slice(0, 4)).toEqual([`Sign in`, `Downloads`, `Passwords`, `Settings`]);
    nobody.press(`Downloads`);
    nobody.press(`Wikipedia`);
    nobody.press(`Passwords`);
    expect(nobody.passwords).toHaveLength(1);
    expect(nobody.opened).toEqual([DOWNLOADS, `https://www.wikipedia.org/`]);
});

it(`leads to this PC's files and apps, then the web, and last to an agent`, () => {
    onIntenticOs();
    const tab = newTab({ downloads: DOWNLOADS, sandboxes: [OWN] });
    const all = named(tab.place);
    expect(all.slice(0, 6)).toEqual([`Files`, `Downloads`, `Contacts`, `Get apps`, `Passwords`, `Settings`]);
    expect(all.at(-1)).toBe(`Ask an agent to do something`);
    tab.press(`Files`);
    tab.press(`Contacts`);
    tab.press(`Get apps`);
    tab.press(`Ask an agent`);
    expect(tab.went).toEqual([`/s/own1/floating/files`, `/s/own1/floating/contacts`, `/s/own1/ext/run?get=apps`, `/s/own1/chat`]);
});

it(`has the folders the person goes to beside this PC's files, and each opens where the files do`, () => {
    onIntenticOs();
    const folders = [{ path: `notes/2026`, pinned: true as const }, { path: `shop`, often: true as const }, { path: `seldom` }];
    const tab = newTab({ downloads: DOWNLOADS, sandboxes: [{ ...OWN, folders }] });
    expect(named(tab.place).slice(0, 6)).toEqual([`Files`, `Downloads`, `Contacts`, `2026`, `shop`, `Get apps`]);
    tab.press(`Files`);
    tab.press(`2026`);
    expect(tab.went).toEqual([`/s/own1/floating/files`, `/s/own1/floating/files/notes/2026`]);
});

/* ---- The sandbox an Intentic OS PC came with ---------------------------------------------------------------------- */

const program = (key: string, name: string, more = {}) => ({ key: `debian:${key}`, name, mark: { color: `#5c5543` }, ...more });
const MARTA = { id: `marta`, name: `Marta`, pinned: true, apps: [program(`discord`, `Discord`), program(`gimp`, `GIMP`)] };
const OWN = { id: `own1`, name: `Office PC`, own: true, here: true };

it(`says how far this PC's sandbox is, and offers nothing of it that cannot be done yet`, () => {
    onIntenticOs();
    const tab = newTab({ sandboxes: [MARTA, { ...OWN, making: { share: 0.4 } }] });
    expect(tab.place.querySelector(`[role="meter"]`)?.getAttribute(`aria-valuenow`)).toBe(`40`);
    // Neither its tile, which opens nothing, nor a way to bring Marta's apps into it.
    expect(tab.place.textContent).not.toContain(`Office PC`);
    expect(tab.place.querySelector(`[aria-label="Copy Discord to this PC"]`)).toBeNull();
});

it(`offers a person whose only sandbox is the one being made what needs none`, () => {
    onIntenticOs();
    const tab = newTab({ downloads: DOWNLOADS, sandboxes: [{ ...OWN, id: `own`, making: {} }] });
    expect(named(tab.place)).toEqual([
        `Downloads`,
        `Passwords`,
        `Settings`,
        `Gmail`,
        `YouTube`,
        `WhatsApp`,
        `Google Maps`,
        `Wikipedia`,
        `Google Drive`,
    ]);
});

it(`says why it stopped, and opens it to go on`, () => {
    onIntenticOs();
    const tab = newTab({ sandboxes: [MARTA, { ...OWN, making: { failed: `The disk is full.` } }] });
    expect(tab.place.textContent).toContain(`The disk is full.`);
    tab.press(`Try again`);
    expect(tab.went).toEqual([`/?sandbox=own1`]);
});

it(`offers a PC with no apps yet what the person has elsewhere, or a new one`, () => {
    onIntenticOs();
    const tab = newTab({ sandboxes: [{ id: `shop`, name: `Shop` }, MARTA, OWN] });
    tab.press(`Copy from Marta`);
    tab.press(`Get apps`);
    tab.press(`Copy Discord to this PC`);
    expect(tab.went).toEqual([`/s/own1/settings/copy?from=marta`, `/s/own1/ext/run?get=apps`, `/s/own1/settings/copy?from=marta&pick=app%3ADiscord`]);
    // It stands on this PC's strip by itself, so there is nothing to pin.
    expect(tab.place.querySelector(`[aria-label="Pin Office PC"]`)).toBeNull();
});

it(`names no sandbox to copy from where that would be a guess`, () => {
    onIntenticOs();
    const several = newTab({ sandboxes: [{ id: `shop`, name: `Shop` }, { ...MARTA, pinned: false }, OWN] });
    several.press(`Copy from another sandbox`);
    expect(several.went).toEqual([`/s/own1/settings/copy`]);
    expect(newTab({ sandboxes: [OWN] }).place.textContent).not.toContain(`Copy from`);
});

it(`offers an app that is here once, from here, with the other one a press away`, () => {
    onIntenticOs();
    // Another source's key, the same program.
    const tab = newTab({ sandboxes: [MARTA, { ...OWN, apps: [{ ...program(`x`, `discord`), key: `flatpak:com.discordapp.Discord` }] }] });
    expect([...tab.place.querySelectorAll(`.tab-app`)].map((app) => app.lastElementChild?.textContent)).toEqual([`discord`, `GIMP`]);
    tab.press(`Open discord in Marta`);
    tab.press(`Copy GIMP to this PC`);
    expect(tab.went).toEqual([`/s/marta/floating/app?app=debian%3Adiscord&name=Discord`, `/s/own1/settings/copy?from=marta&pick=app%3AGIMP`]);
});
