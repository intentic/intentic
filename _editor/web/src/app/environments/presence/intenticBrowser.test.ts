import { freshImport } from "@intentic/testing/bun";

const APP = { version: `1.0.0`, installId: `id`, update: null };
const load = async (app: object | undefined) => {
    const sent: string[] = [];
    const window = Object.assign(new EventTarget(), { __INTENTIC_DESKTOP__: app });
    Object.assign(globalThis, {
        window,
        document: { readyState: `complete` },
        location: {
            set href(link: string) {
                sent.push(link);
            },
        },
    });
    const module = await freshImport<typeof import("./intenticBrowser")>("./intenticBrowser", import.meta.url);
    return { ...module, sent, window };
};
const SEARCH = { id: `search`, icon: `search`, label: `Search`, on: false };

test("the browser is told what this page has on its bar, and only one that has a bar", async () => {
    const here = await load({ ...APP, inBrowser: true, pageBar: true });
    here.announceBrowserBar([SEARCH]);
    const link = new URL(here.sent[0] ?? ``);
    expect([link.host, link.searchParams.get(`do`), JSON.parse(link.searchParams.get(`items`) ?? ``)]).toEqual([`window`, `bar`, [SEARCH]]);
    for (const app of [undefined, APP, { ...APP, inBrowser: true }, { ...APP, pageBar: true }]) {
        // oxlint-disable-next-line no-await-in-loop -- each has the window the module reads
        const other = await load(app);
        other.announceBrowserBar([SEARCH]);
        expect(other.sent).toEqual([]);
    }
});

test("a press there is heard by its word until the page stops listening", async () => {
    const { onBrowserBar, window } = await load({ ...APP, inBrowser: true, pageBar: true });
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
