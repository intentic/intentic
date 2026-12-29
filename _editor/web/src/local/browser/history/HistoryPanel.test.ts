import "@intentic/testing/dom";
import type { BrowsingForgetInput } from "@intentic/sandbox-contract/schemas/browsing";
import { unstubbed } from "@intentic/testing";
import { waitFor } from "@intentic/testing/bun";
import { resetSandboxScope } from "@intentic/extension-api";
import PrimeVue from "primevue/config";
import { nextTick, ref } from "vue";
import type { LocalBrowserBeside, LocalBrowserHost, LocalBrowserState, LocalBrowserTab } from "../../../app/environments/localHost";
import { BROWSING_SOURCE } from "../../../features/browsers/omnibox/browsingSource";
import { provided } from "../../../testing/inSetup";
import { mounting } from "../../../testing/mounting";
import type { OpenThing } from "../opener/openThings";
import HistoryPanel from "./HistoryPanel.vue";
import type { TimedEntry } from "./historyRows";

// The history over the page: a page is found and gone to by the keyboard alone, and forgotten where it is listed.

const mount = mounting();
// Tall enough for all of it: nothing has a size here.
beforeEach(() => {
    resetSandboxScope();
    jest.spyOn(HTMLElement.prototype, `clientHeight`, `get`).mockReturnValue(600);
});
afterEach(() => jest.restoreAllMocks());

const HOUR = 3_600_000;
const page = (url: string, title: string, ago: number): TimedEntry => ({
    url,
    title,
    visits: 1,
    typed: 0,
    last: Date.now() - ago * HOUR,
    frecency: 1,
});
const NEWS: LocalBrowserTab = { id: 3, url: `https://news.test/`, title: `News`, loading: false, back: false, forward: false };
const DOCS: LocalBrowserTab = { ...NEWS, id: 4, url: `https://docs.test/guide`, title: `Guide` };
const BESIDE: LocalBrowserBeside = { by: 3, side: `right` };

const opened = async (tabs: readonly LocalBrowserTab[] = [NEWS]) => {
    let pages = [page(`https://docs.test/guide`, `Guide`, 0), page(`https://shop.test/a`, `Lamps`, 200), page(`https://shop.test/b`, `Chairs`, 100)];
    const forgotten: BrowsingForgetInput[`forget`][] = [];
    const source = provided(BROWSING_SOURCE, {
        history: async () => ({ profile: `_own`, cursor: `1`, full: true, entries: pages, removed: [], terms: [], profiles: [`_own`] }),
        forget: async ({ forget }) => {
            forgotten.push(forget);
            pages = forget.kind === `urls` ? pages.filter(({ url }) => !forget.urls.includes(url)) : [];
            return 1;
        },
        suggest: async (q: string) => ({ q, suggestions: [] }),
    });
    const [opens, focused]: [[string, OpenThing[`opens`], LocalBrowserBeside | undefined][], number[]] = [[], []];
    const bar = document.createElement(`div`);
    jest.spyOn(bar, `clientWidth`, `get`).mockReturnValue(1200);
    const anchor = document.createElement(`button`);
    anchor.getBoundingClientRect = () => new DOMRect(900, 0, 32, 32);
    bar.append(anchor);
    document.body.append(bar);
    const state: LocalBrowserState = { tabs: [...tabs], active: 3, laid: [], closed: [] };
    const panel = ref<{ toggle: () => void }>();
    mount(
        HistoryPanel,
        {
            ref: panel,
            host: unstubbed<LocalBrowserHost>(`host`, { elsewhere: async () => [], focusPage: async () => void focused.push(1) }),
            state,
            anchor,
            bar,
            carrier: { over: () => undefined, back: () => undefined, drop: () => undefined },
            onOpen: (thing: OpenThing, beside: LocalBrowserBeside | undefined) => void opens.push([thing.face.label, thing.opens, beside]),
        },
        { plugins: [(app) => app.use(PrimeVue, { unstyled: true })], provides: [source] },
    );
    panel.value?.toggle();
    const names = (): (string | undefined)[] => [...document.querySelectorAll(`[data-history-name]`)].map((one) => one.textContent?.trim());
    await waitFor(() => expect(names()).toEqual([`Guide`, `Chairs`, `Lamps`]));
    const field = document.querySelector<HTMLInputElement>(`[data-opener] input`);
    expect(document.activeElement === field).toBe(true);
    const key = async (named: string, shift = false): Promise<void> => {
        document.activeElement?.dispatchEvent(new KeyboardEvent(`keydown`, { key: named, shiftKey: shift, bubbles: true, cancelable: true }));
        await nextTick();
    };
    const type = async (text: string): Promise<void> => {
        if (field !== null) {
            field.value = text;
            field.dispatchEvent(new InputEvent(`input`, { bubbles: true }));
        }
        await nextTick();
    };
    const press = async (label: string): Promise<void> => {
        [...document.querySelectorAll<HTMLButtonElement>(`[data-opener] footer button`)].find((one) => one.textContent?.trim() === label)?.click();
        await nextTick();
    };
    return { opens, forgotten, focused, names, key, type, press };
};

it(`opens the page that is found with Enter, and beside what is in front with Shift`, async () => {
    for (const [shift, beside] of [
        [false, undefined],
        [true, BESIDE],
    ] as const) {
        const { opens, names, key, type } = await opened();
        await type(`shop lam`);
        expect(names()).toEqual([`Lamps`]);
        await key(`Enter`, shift);
        expect(opens).toEqual([[`Lamps`, { kind: `site`, url: `https://shop.test/a` }, beside]]);
        mount.unmount();
        resetSandboxScope();
    }
});

it(`goes down the days with the arrows, and to the tab a page is in already`, async () => {
    const { opens, key } = await opened([NEWS, DOCS]);
    await key(`Enter`);
    expect(opens, `nothing is picked yet`).toEqual([]);
    await key(`ArrowDown`);
    await key(`Enter`);
    expect(opens).toEqual([[`Guide`, { kind: `tab`, id: 4 }, undefined]]);
});

it(`forgets the page it is on with Shift and Delete, and is on the next one then`, async () => {
    const { opens, forgotten, names, key } = await opened();
    await key(`ArrowDown`);
    await key(`Delete`, true);
    expect(names()).toEqual([`Chairs`, `Lamps`]);
    expect(forgotten).toEqual([{ kind: `urls`, urls: [`https://docs.test/guide`] }]);
    await key(`Enter`);
    expect(opens.map(([name]) => name)).toEqual([`Chairs`]);
});

it(`asks once more before all of it goes, and not at Escape`, async () => {
    const { forgotten, names, key, press } = await opened();
    await press(`Clear history`);
    await press(`All time`);
    expect(forgotten).toEqual([]);
    await key(`Escape`);
    expect(names()).toHaveLength(3);
    await press(`Clear history`);
    await press(`All time`);
    await press(`Clear history`);
    expect(forgotten).toEqual([{ kind: `all` }]);
    await waitFor(() => expect(names()).toEqual([]));
});

it(`goes at Escape, and the page has the keyboard back`, async () => {
    const { key, focused } = await opened();
    await key(`Escape`);
    await waitFor(() => expect(document.querySelector(`[data-opener]`)).toBeNull());
    expect(focused).toEqual([1]);
});
