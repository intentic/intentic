// What a person can open, on a new tab: every sandbox of theirs, or the way to have one.
import "@intentic/testing/dom";
import { installI18n } from "@intentic/ui/i18n";
import { IconStub } from "@intentic/ui/testing";
import PrimeVue from "primevue/config";
import { type App, createApp, h, nextTick } from "vue";
import type { LocalBrowserRoster } from "../../../app/environments/localHost";
import { BROWSING_SOURCE } from "../../../features/browsers/omnibox/browsingSource";
import NewTab from "./NewTab.vue";

let app: App | undefined;
afterEach(() => {
    app?.unmount();
    app = undefined;
    document.body.replaceChildren();
});

const NO_HISTORY = { profile: `_own`, cursor: `1`, full: true, entries: [], removed: [], terms: [], profiles: [`_own`] };
const mount = async (roster: LocalBrowserRoster | undefined) => {
    const went: string[] = [];
    const pinned: [sandbox: string, on: boolean][] = [];
    const place = document.createElement(`div`);
    document.body.append(place);
    app = createApp({ render: () => h(NewTab, { roster, onGo: (path: string) => void went.push(path), onPin: (sandbox: string, on: boolean) => void pinned.push([sandbox, on]) }) });
    app.use(PrimeVue, { unstyled: true });
    app.component(`Icon`, IconStub);
    app.directive(`tooltip`, {});
    app.provide(BROWSING_SOURCE, {
        history: async () => NO_HISTORY,
        forget: async () => 0,
        suggest: async (q: string) => ({ q, suggestions: [] }),
    });
    await installI18n(app);
    app.mount(place);
    await nextTick();
    const buttons = (): HTMLElement[] => [...place.querySelectorAll<HTMLElement>(`button`)];
    return {
        went,
        pinned,
        place,
        buttons,
        press: (words: string) =>
            buttons()
                .find((one) => one.textContent?.includes(words) === true)
                ?.click(),
    };
};
const ada = { signedIn: true, account: { email: `ada@example.com` } };

it(`has every sandbox of the person's, in their order, and opens the one pressed`, async () => {
    const tab = await mount({
        ...ada,
        sandboxes: [
            { id: `shop`, name: `Shop`, presence: `awake` },
            { id: `docs`, name: `Docs`, presence: `asleep` },
        ],
    });
    expect(tab.buttons().map((button) => button.textContent?.trim() || button.ariaLabel)).toEqual([
        expect.stringContaining(`Shop`),
        `Pin Shop`,
        expect.stringContaining(`Docs`),
        `Pin Docs`,
        `Add sandbox`,
    ]);
    tab.press(`Docs`);
    tab.press(`Add sandbox`);
    expect(tab.went[0]).toBe(`/?sandbox=docs`);
    expect(tab.went[1]).toContain(`add`);
});

it(`says of each the one thing that presses most: what waits, then its agents at work, then whether it is awake`, async () => {
    const { place } = await mount({
        ...ada,
        sandboxes: [
            { id: `a`, name: `One`, presence: `working`, working: 3, needsYou: 2 },
            { id: `b`, name: `Two`, presence: `working`, working: 3 },
            { id: `c`, name: `Three`, presence: `asleep` },
            { id: `d`, name: `Four` },
        ],
    });
    const said = [...place.querySelectorAll(`.sandbox-tile`)].map((tile) => [...tile.querySelectorAll(`.truncate`)].map((line) => line.textContent));
    expect(said).toEqual([
        [`One`, `2 need you`],
        [`Two`, `3 working`],
        [`Three`, `asleep`],
        [`Four`, ``],
    ]);
});

it(`is the way to a first one for a person with none, and to sign in for nobody`, async () => {
    const none = await mount({ ...ada, sandboxes: [] });
    none.press(`Add sandbox`);
    expect(none.went[0]).toContain(`add`);
    app?.unmount();
    const nobody = await mount({ signedIn: false, sandboxes: [] });
    nobody.press(`Sign in`);
    expect(nobody.went).toEqual([`/login`]);
});

it(`says nothing of sandboxes where it is not told of any`, async () => {
    expect((await mount(undefined)).buttons()).toEqual([]);
});

it(`pins a sandbox from its tile, and lets go of one that is pinned`, async () => {
    const tab = await mount({ ...ada, sandboxes: [{ id: `shop`, name: `Shop`, pinned: true }, { id: `docs`, name: `Docs` }] });
    const pin = (words: string): HTMLElement | undefined => tab.buttons().find((button) => button.ariaLabel === words);
    expect(pin(`Unpin Shop`)?.getAttribute(`aria-pressed`)).toBe(`true`);
    pin(`Unpin Shop`)?.click();
    pin(`Pin Docs`)?.click();
    expect(tab.pinned).toEqual([
        [`shop`, false],
        [`docs`, true],
    ]);
    // The tile under it was not pressed.
    expect(tab.went).toEqual([]);
});

const program = (key: string, name: string, running = false) => ({ key: `debian:${key}`, name, mark: { color: `#5c5543` }, running });
const SHOP = { id: `shop`, name: `Shop`, pinned: true, apps: [program(`gimp`, `GIMP`), { ...program(`code`, `Code`, true), where: `desktop` as const }] };

it(`offers the apps of a pinned sandbox, the ones that run first, and opens the one pressed`, async () => {
    const tab = await mount({ ...ada, sandboxes: [{ ...SHOP, presence: `awake` }, { id: `docs`, name: `Docs` }] });
    const offered = [...tab.place.querySelectorAll(`.pinned-app`)];
    expect(offered.map((one) => [one.textContent?.trim().slice(1), one.querySelector(`[data-running]`) !== null])).toEqual([
        [`Code`, true],
        [`GIMP`, false],
    ]);
    tab.press(`Code`);
    tab.press(`GIMP`);
    expect(tab.went).toEqual([`/s/shop/floating/app?app=debian%3Acode&name=Code&where=desktop`, `/s/shop/floating/app?app=debian%3Agimp&name=GIMP`]);
});

it(`says of no app that it runs in a sandbox that sleeps`, async () => {
    const { place } = await mount({ ...ada, sandboxes: [{ ...SHOP, presence: `asleep` }] });
    expect(place.querySelectorAll(`.pinned-app`)).toHaveLength(2);
    expect(place.querySelector(`[data-running]`)).toBeNull();
});
