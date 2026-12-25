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
    const place = document.createElement(`div`);
    document.body.append(place);
    app = createApp({ render: () => h(NewTab, { roster, onGo: (path: string) => void went.push(path) }) });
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
    expect(tab.buttons().map((button) => button.textContent?.trim())).toEqual([
        expect.stringContaining(`Shop`),
        expect.stringContaining(`Docs`),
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
