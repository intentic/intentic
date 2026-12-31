import "@intentic/testing/dom";
import PrimeVue from "primevue/config";
import { defineComponent, h, nextTick } from "vue";
import type { LocalBrowserHost, LocalBrowserState, LocalBrowserTab } from "../../../app/environments/localHost";
import { BROWSING_SOURCE } from "../../../features/browsers/omnibox/browsingSource";
import { provided } from "../../../testing/inSetup";
import { mounting } from "../../../testing/mounting";
import { provideDesk } from "../desk/useDesk";
import BrowserPane from "./BrowserPane.vue";

// What is seen of a tab's place where nothing of the page's own is drawn: what comes under its page, or round its window.

const mount = mounting();
// SAFETY: what is drawn in a tab's place asks nothing of the app until it is pressed.
const ASKED_NOTHING = {} as LocalBrowserHost;

const placeOf = (tab: Partial<LocalBrowserTab>, laid = true): HTMLElement => {
    const drawn = mount(
        BrowserPane,
        {
            host: ASKED_NOTHING,
            tab: { id: 1, url: `https://a.example/`, title: `A`, loading: false, back: false, forward: false, ...tab },
            active: true,
            laid,
            seen: false,
            ground: `rgb(1, 2, 3)`,
            isPrivate: false,
            roster: undefined,
        },
        { plugins: [(app) => app.use(PrimeVue, { unstyled: true })] },
    );
    return drawn.querySelector<HTMLElement>(`[data-pane]`) ?? drawn;
};

it(`leaves the wallpaper to see round a program's window, which may be smaller than its place`, () => {
    const place = placeOf({ url: `intentic-window:41`, title: `Discord`, program: `app` });
    expect([place.classList.contains(`os-desktop`), place.style.background]).toEqual([true, ``]);
});

it.each<[string, Partial<LocalBrowserTab>]>([
    [`a page`, {}],
    [`a window of the app's own, which fills it`, { url: `intentic-window:7`, program: `own` }],
])(`has the ground of what comes on it under %s`, (_what, tab) => {
    const place = placeOf(tab);
    expect([place.classList.contains(`os-desktop`), place.style.background]).toEqual([false, `rgb(1, 2, 3)`]);
});

it(`waits on the wallpaper between a program's updater and its own window`, async () => {
    jest.useFakeTimers();
    try {
        const place = placeOf({ url: `intentic-window:41`, title: `Discord Updater`, program: `app`, awaits: true }, false);
        // All that is drawn there of its own, which the still picture of a page is not.
        const own = () => [...place.querySelectorAll(`.inset-0:not(canvas)`)].map((drawn) => drawn.classList.contains(`os-desktop`));
        expect([place.classList.contains(`os-desktop`), own()]).toEqual([true, []]);
        jest.advanceTimersByTime(300);
        await nextTick();
        expect(own()).toEqual([true]);
    } finally {
        jest.useRealTimers();
    }
});

it(`has Intentic OS's desktop for a new tab by itself, seen through to the assistant's page, and a new tab beside another`, () => {
    window.__INTENTIC_DESKTOP__ = { version: `1.0.0`, installId: `i-1`, update: null, osScreen: true };
    const drawnFor = (split: number | undefined, laid = true): HTMLElement => {
        const tab: LocalBrowserTab = { id: 1, url: ``, loading: false, back: false, forward: false, ...(split === undefined ? {} : { split }) };
        const state: LocalBrowserState = { tabs: [tab], active: 1, laid: [], closed: [], screen: true, room: { is: `there`, laid } };
        const Browser = defineComponent(() => {
            provideDesk({ focusPage: async () => {}, openPasswords: async () => {} }, () => state, { act: () => {}, go: () => {}, more: () => {}, bar: () => null });
            const props = { host: ASKED_NOTHING, tab, active: true, laid: false, seen: false, ground: undefined, isPrivate: false, roster: undefined };
            return () => h(BrowserPane, props);
        });
        const visited = provided(BROWSING_SOURCE, {
            history: async () => ({ profile: `_own`, cursor: `1`, full: true, entries: [], removed: [], terms: [], profiles: [`_own`] }),
            forget: async () => 0,
            suggest: async (q: string) => ({ q, suggestions: [] }),
        });
        return mount(Browser, {}, { plugins: [(app) => app.use(PrimeVue, { unstyled: true })], provides: [visited] });
    };
    try {
        // The ground of a pane is its class's until something else is said of it.
        const hasGround = (place: HTMLElement): boolean => place.querySelector<HTMLElement>(`[data-pane]`)?.style.background === ``;
        const [alone, waiting] = [drawnFor(undefined), drawnFor(undefined, false)];
        expect([alone.querySelector(`[data-desk]`) !== null, hasGround(alone), hasGround(waiting)]).toEqual([true, false, true]);
        const beside = drawnFor(4);
        expect([beside.querySelector(`[data-desk]`), beside.querySelector(`[data-this-pc]`) !== null]).toEqual([null, true]);
    } finally {
        delete window.__INTENTIC_DESKTOP__;
    }
});
