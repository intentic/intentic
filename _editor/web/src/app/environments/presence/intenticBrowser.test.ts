import { freshImport } from "@intentic/testing/bun";
import { DESKTOP_APP, desktopPages } from "../../../testing/desktopPages";

const page = desktopPages();
const load = () => freshImport<typeof import("./intenticBrowser")>("./intenticBrowser", import.meta.url);
const SEARCH = { id: `search`, icon: `search`, label: `Search`, on: false };

test("the browser is told what this page has on its bar, and only one that has a bar", async () => {
    const { announceBrowserBar } = await load();
    const told = (app: object | undefined) => {
        const links = page({ __INTENTIC_DESKTOP__: app });
        announceBrowserBar([SEARCH]);
        return links().map((link) => JSON.parse(new URL(link).searchParams.get(`items`) ?? ``));
    };
    expect(told({ ...DESKTOP_APP, inBrowser: true, pageBar: true })).toEqual([[SEARCH]]);
    expect([undefined, DESKTOP_APP, { ...DESKTOP_APP, inBrowser: true }, { ...DESKTOP_APP, pageBar: true }].flatMap(told)).toEqual([]);
});

test("a press there is heard by its word until the page stops listening", async () => {
    const { onBrowserBar } = await load();
    const window = new EventTarget();
    page(window);
    const heard: string[] = [];
    const stop = onBrowserBar((id) => heard.push(id));
    const press = (detail: unknown): void => void window.dispatchEvent(new CustomEvent(`intentic-bar-press`, { detail }));
    press({ id: `search` });
    press({ id: 4 });
    press(null);
    stop();
    press({ id: `settings` });
    expect(heard).toEqual([`search`]);
});

test("a sign-in ends on a new tab only in a tab of an app that takes the page's word for it", async () => {
    const { endsOnNewTab, endSignIn } = await load();
    const ends = (app: object | undefined): boolean => {
        page({ __INTENTIC_DESKTOP__: app });
        return endsOnNewTab();
    };
    expect([undefined, DESKTOP_APP, { ...DESKTOP_APP, inBrowser: true }, { ...DESKTOP_APP, signInEnds: true }].map(ends)).toEqual([false, false, false, false]);
    const links = page({ __INTENTIC_DESKTOP__: { ...DESKTOP_APP, inBrowser: true, signInEnds: true } });
    expect(endsOnNewTab()).toBe(true);
    endSignIn();
    expect(links()).toEqual([`intentic://window?do=signed-in`]);
});
