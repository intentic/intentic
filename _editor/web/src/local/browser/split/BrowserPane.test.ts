import "@intentic/testing/dom";
import PrimeVue from "primevue/config";
import { nextTick } from "vue";
import type { LocalBrowserHost, LocalBrowserTab } from "../../../app/environments/localHost";
import type { HistoryOverlay } from "../../../features/browsers/history/historyOverlay";
import { mounting } from "../../../testing/mounting";
import BrowserPane from "./BrowserPane.vue";

// What is seen of a tab's place where nothing of the page's own is drawn: what comes under its page, or round its window.

const mount = mounting();

const placeOf = (tab: Partial<LocalBrowserTab>, laid = true): HTMLElement => {
    const drawn = mount(
        BrowserPane,
        {
            // SAFETY: a page or a window laid over the place asks nothing of the app, and no library is open over it.
            host: {} as LocalBrowserHost,
            library: {} as HistoryOverlay,
            tab: { id: 1, url: `https://a.example/`, title: `A`, loading: false, back: false, forward: false, ...tab },
            active: true,
            laid,
            seen: false,
            ground: `rgb(1, 2, 3)`,
            hasLibrary: false,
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
    [`a window of the app's own, which fills it`, { url: `intentic-window:7`, program: `computer` }],
])(`has the ground of what comes on it under %s`, (_what, tab) => {
    const place = placeOf(tab);
    expect([place.classList.contains(`os-desktop`), place.style.background]).toEqual([false, `rgb(1, 2, 3)`]);
});

it(`waits on the wallpaper between a program's updater and its own window`, async () => {
    jest.useFakeTimers();
    try {
        const place = placeOf({ url: `intentic-window:41`, title: `Discord Updater`, program: `app`, awaits: true }, false);
        // All that is drawn there of its own, which the still picture of a page is not.
        const own = () => [...place.children].filter((child) => child.tagName !== `CANVAS`).map((child) => child.classList.contains(`os-desktop`));
        expect([place.classList.contains(`os-desktop`), own()]).toEqual([true, []]);
        jest.advanceTimersByTime(300);
        await nextTick();
        expect(own()).toEqual([true]);
    } finally {
        jest.useRealTimers();
    }
});
