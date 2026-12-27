//
/* THE BROWSERS VIEW'S STRIP, AND THE WELCOME THAT MUST NOT BECOME A HABIT. */
import "@intentic/testing/dom";
import { freshImport, mocked } from "@intentic/testing/bun";
import { ref } from "vue";
import { insidePath, page } from "@intentic/sandbox-contract/app-routes";
import { activeSandboxId } from "../../app/storage/activeSandbox";
import { parseTabKey, tabKey, type LiveTab } from "./browsersPaths";

const SANDBOX = `sbx-1`;
// The active sandbox's row, whose `tier` decides whether the reader may see the view at all. A ref, as the real row is:
// the reader's access is one answer for the page, which follows the row rather than reading it once.
const active = ref<{ tier: string } | undefined>(undefined);

jest.doMock(`../../client/sandbox/useSandbox`, () => ({ useSandbox: () => ({ activeSandboxId: { value: SANDBOX }, active }) }));

// Where the reader stands decides whether a tab comes to front in place or the view opens beside.
// The page the reader stands on, as the route's record names it in either frame.
const currentRoute = { value: { meta: { page: `agents` } } };
// SAFETY: the openers reach only `push` and `currentRoute.value.meta` of a router; nothing else is called here.
const router = { push: jest.fn(), currentRoute } as unknown as import("vue-router").Router;

const { closeAllTabs, sideDocked, sideTabId, useSidePanel } = await import("../../workbench/side/sideTabs");

// The view's state is module state, so a case that asks what a fresh window does needs a fresh evaluation.
const load = () => freshImport<typeof import("./browsersSurface")>("./browsersSurface", import.meta.url);

const landing: LiveTab = { kind: `preview`, id: `app:site/landing` };

// A tab's address, inside the sandbox open: with no route of the shell's to read, links are made there (links.ts `here`).
const tabPath = (key?: string): string => insidePath(SANDBOX, page.browsers(key));

beforeEach(() => {
    activeSandboxId.value = SANDBOX;
    localStorage.clear();
    mocked(router.push).mockClear();
    sideDocked.value = false;
    currentRoute.value = { meta: { page: `agents` } };
    active.value = undefined;
    closeAllTabs();
});

describe(`a tab's key`, () => {
    it.each<[LiveTab, string]>([
        [{ kind: `web`, session: undefined }, ``],
        [{ kind: `web`, session: `browser-own` }, `browser-own`],
        [{ kind: `preview`, id: `app:shop/web` }, `preview:app:shop/web`],
        [{ kind: `desktop` }, `desktop`],
        [{ kind: `app`, id: `0x1a00003` }, `app:0x1a00003`],
    ])(`round-trips %o as %s`, (tab, key) => {
        expect(tabKey(tab)).toBe(key);
        expect(parseTabKey(key)).toEqual(tab);
    });

    it(`reads a kind with nothing after it as a web window's name, never as an empty pin`, () => {
        expect(parseTabKey(`preview:`)).toEqual({ kind: `web`, session: `preview:` });
        expect(parseTabKey(`app:`)).toEqual({ kind: `web`, session: `app:` });
    });
});

it(`goes on with an app to the window it put in the place of its last, where that stood and in front if it was`, async () => {
    const { browsersFront, browsersPinned, repinTab, showTab } = await load();
    const updater = { kind: `app`, id: `0x800002` } as const;
    const real = { kind: `app`, id: `0x80000a` } as const;
    const desktop = { kind: `desktop` } as const;
    showTab(updater);
    showTab(desktop);
    repinTab(updater, real);
    expect([browsersPinned.value, browsersFront.value]).toEqual([[real, desktop], desktop]);
    // One pinned already is the one that stays.
    showTab(updater);
    repinTab(updater, real);
    expect([browsersPinned.value, browsersFront.value]).toEqual([[real, desktop], real]);
});

describe(`the strip`, () => {
    it(`pins a tab once, however often it is shown, and puts it in front`, async () => {
        const { browsersFront, browsersPinned, showTab } = await load();
        showTab(landing);
        showTab({ kind: `desktop` });
        showTab(landing);

        expect(browsersPinned.value.map(tabKey)).toEqual([`preview:app:site/landing`, `desktop`]);
        expect(browsersFront.value).toEqual(landing);
    });

    it(`hands the front to the neighbour of a pin taken off, and to the web windows after the last`, async () => {
        const { browsersFront, browsersPinned, showTab, unpinTab } = await load();
        showTab(landing);
        showTab({ kind: `desktop` });
        showTab(landing);

        unpinTab(landing);
        expect(browsersFront.value).toEqual({ kind: `desktop` });
        unpinTab({ kind: `desktop` });
        expect(browsersFront.value).toEqual({ kind: `web`, session: undefined });
        expect(browsersPinned.value).toEqual([]);
    });

    it(`comes back after a reload, front and all`, async () => {
        const first = await load();
        first.showTab({ kind: `desktop` });
        first.showTab(landing);

        const second = await load();
        expect(second.browsersPinned.value.map(tabKey)).toEqual([`desktop`, `preview:app:site/landing`]);
        expect(second.browsersFront.value).toEqual(landing);
    });

    it(`starts on the app the old Preview view showed last, so the move loses nobody's app`, async () => {
        localStorage.setItem(`intentic-preview-target:${SANDBOX}`, `port:5173`);
        const { browsersFront, browsersPinned } = await load();

        expect(browsersPinned.value).toEqual([{ kind: `preview`, id: `port:5173` }]);
        expect(browsersFront.value).toEqual({ kind: `preview`, id: `port:5173` });
    });
});

// A server a turn left running, a localhost link: what it serves is shown beside the section the reader is in.
describe(`a running app someone points at, with the side panel in the window`, () => {
    const panel = useSidePanel();

    beforeEach(() => {
        sideDocked.value = true;
    });

    it(`opens beside the section on the app named, kept, and leaves the main area where it was`, async () => {
        const { openPreviewBeside, browsersOpened, browsersFront } = await load();
        openPreviewBeside(router, `port:5173`);

        expect(panel.tabs.value.map((tab) => tab.view)).toEqual([`browsers`]);
        expect(panel.active.value).toBe(sideTabId(`browsers`, { tab: `preview:port:5173` }));
        expect(panel.peek.value).toBeNull();
        expect(browsersOpened.value).toBe(true);
        expect(browsersFront.value).toEqual({ kind: `preview`, id: `port:5173` });
        expect(router.push).not.toHaveBeenCalled();
    });

    it(`goes to /browsers, as before, for a reader the view is closed to`, async () => {
        active.value = { tier: `guest` };
        const { openPreviewBeside } = await load();
        openPreviewBeside(router, `port:5173`);

        expect(router.push).toHaveBeenCalledWith(tabPath(`preview:port:5173`));
        expect(panel.tabs.value).toEqual([]);
    });
});
