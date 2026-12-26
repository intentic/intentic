import "@intentic/testing/dom";
import { realYield } from "@intentic/testing/bun";
import PrimeVue from "primevue/config";
import { LINK_HOST, type LocalHost, type LocalPlace } from "../app/environments/localHost";
import { mounting } from "../testing/mounting";

// The main window's empty folder on a first launch: it offers the folders this computer already works in, and opens the
// one pressed in its own place.

const { default: LocalEmptyFolder } = await import("./LocalEmptyFolder.vue");

const mount = mounting();

const SHOP: LocalPlace = { path: `C:\\code\\shop`, folder: true, openedAt: 1_789_000_000, exists: true, sandbox: true, holder: `mine` };
// Synced with the sandbox of another account than the one signed in (2026-10-25).
const OTHERS: LocalPlace = { ...SHOP, path: `C:\\code\\translate`, openedAt: 1_790_000_000, holder: `other`, owner: `ada@work.example` };

const point = jest.fn(async (_path: string): Promise<undefined> => undefined);

const shown = async (host: Partial<LocalHost> = {}, home = true) => {
    window.__INTENTIC_LOCAL__ = { daemonUrl: `http://127.0.0.1:1`, token: `t`, id: `f`, name: `local`, path: `C:\\local`, sandbox: false, home };
    window.__INTENTIC_LOCAL_HOST__ = {
        ...LINK_HOST,
        native: true,
        places: async () => [OTHERS, SHOP],
        found: async () => ({ providers: [], projects: [] }),
        facts: async () => ({ accountSeen: false, homeFolder: `C:\\local` }),
        roster: async () => ({ account: { email: `ada@home.example` }, sandboxes: [] }),
        point,
        ...host,
    };
    const el = mount(LocalEmptyFolder, {}, { plugins: [(app) => app.use(PrimeVue)] });
    await realYield();
    return {
        rows: () => [...el.querySelectorAll<HTMLElement>(`[data-test="found-project"]`)],
        press: async (selector: string): Promise<void> => {
            el.querySelector<HTMLButtonElement>(selector)?.click();
            await realYield();
        },
        panel: () => el.querySelector(`[data-test="other-account-panel"]`)?.textContent,
    };
};

const ROW = `[data-test="found-project"] button`;

beforeEach(() => {
    point.mockClear();
});

afterEach(() => {
    delete window.__INTENTIC_LOCAL__;
    delete window.__INTENTIC_LOCAL_HOST__;
});

it(`opens the folder pressed in this window's place, and says on its row why it could not`, async () => {
    const page = await shown({ places: async () => [SHOP] });
    point.mockRejectedValueOnce(new Error(`shop isn't there any more.`));
    await page.press(ROW);
    expect(point).toHaveBeenCalledWith(SHOP.path);
    expect(page.rows()[0]?.textContent).toContain(`shop isn't there any more.`);
});

it(`offers nothing in a folder window the reader opened to fill`, async () => {
    expect((await shown({}, false)).rows()).toHaveLength(0);
});

it(`opens a folder another account's sandbox syncs into the ways on, instead of into the folder`, async () => {
    const signIn = jest.fn(async () => undefined);
    const page = await shown({ signIn });
    await page.press(ROW);
    expect(point).not.toHaveBeenCalled();
    expect(page.panel()).toContain(`belongs to ada@work.example`);
    await page.press(`[data-test="switch-account"]`);
    expect(signIn).toHaveBeenCalledWith({ switchAccount: true });
    await page.press(`[data-test="open-files"]`);
    expect(point).toHaveBeenCalledWith(OTHERS.path);
});

it(`unlinks only on a second press, then reads the list again`, async () => {
    const unlink = jest.fn(async (_path: string) => undefined);
    const places = jest.fn(async () => [OTHERS]);
    const page = await shown({ unlink, places });
    await page.press(ROW);
    await page.press(`[data-test="unlink"]`);
    expect(unlink).not.toHaveBeenCalled();
    await page.press(`[data-test="unlink"]`);
    expect(unlink).toHaveBeenCalledWith(OTHERS.path);
    expect(places).toHaveBeenCalledTimes(2);
    expect(page.panel()).toBeUndefined();
});
