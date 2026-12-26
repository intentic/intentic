import "@intentic/testing/dom";
import PrimeVue from "primevue/config";
import type { LocalBrowserRoster } from "../../../app/environments/localHost";
import { BROWSING_SOURCE } from "../../../features/browsers/omnibox/browsingSource";
import { provided } from "../../../testing/inSetup";
import { mounting } from "../../../testing/mounting";
import NewTab from "./NewTab.vue";

// What a person can open, on a new tab: every sandbox of theirs and the apps of the pinned ones, or the way to have one.

const mount = mounting();

const NOTHING_VISITED = provided(BROWSING_SOURCE, {
    history: async () => ({ profile: `_own`, cursor: `1`, full: true, entries: [], removed: [], terms: [], profiles: [`_own`] }),
    forget: async () => 0,
    suggest: async (q: string) => ({ q, suggestions: [] }),
});

const newTab = (roster: Partial<LocalBrowserRoster>) => {
    const went: string[] = [];
    const pinned: [sandbox: string, on: boolean][] = [];
    const place = mount(
        NewTab,
        {
            roster: { signedIn: true, sandboxes: [], ...roster },
            onGo: (path: string) => void went.push(path),
            onPin: (sandbox: string, on: boolean) => void pinned.push([sandbox, on]),
        },
        { plugins: [(app) => app.use(PrimeVue, { unstyled: true })], provides: [NOTHING_VISITED] },
    );
    const press = (words: string): void =>
        [...place.querySelectorAll<HTMLElement>(`button`)]
            .find((one) => one.ariaLabel === words || one.textContent?.includes(words) === true)
            ?.click();
    return { went, pinned, press };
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

it(`opens a pinned sandbox's app where that app runs`, () => {
    const app = (key: string, name: string) => ({ key: `debian:${key}`, name, mark: { color: `#5c5543` }, running: false });
    const tab = newTab({
        sandboxes: [{ id: `shop`, name: `Shop`, pinned: true, apps: [app(`gimp`, `GIMP`), { ...app(`code`, `Code`), where: `desktop` }] }],
    });
    tab.press(`Code`);
    tab.press(`GIMP`);
    expect(tab.went).toEqual([`/s/shop/floating/app?app=debian%3Acode&name=Code&where=desktop`, `/s/shop/floating/app?app=debian%3Agimp&name=GIMP`]);
});

it(`is the way to a first sandbox for a person with none, and to sign in for nobody`, () => {
    const none = newTab({});
    none.press(`Add sandbox`);
    expect(none.went[0]).toContain(`add`);
    const nobody = newTab({ signedIn: false });
    nobody.press(`Sign in`);
    expect(nobody.went).toEqual([`/login`]);
});
