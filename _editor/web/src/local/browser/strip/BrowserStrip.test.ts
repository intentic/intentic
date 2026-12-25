// The strip on Intentic OS, where it is the bar of the whole screen: over the browser's own page and over This computer
// alike, and a window of its own beside them has one that is not.
import "@intentic/testing/dom";
import { unstubbed } from "@intentic/testing";
import { waitFor } from "@intentic/testing/bun";
import { installI18n } from "@intentic/ui/i18n";
import { IconStub } from "@intentic/ui/testing";
import PrimeVue from "primevue/config";
import { type App, type Component, createApp, h, nextTick } from "vue";
import type { LocalBrowserAct, LocalBrowserHost, LocalBrowserRoster, LocalBrowserState } from "../../../app/environments/localHost";
import BrowserStrip from "./BrowserStrip.vue";
import ComputerStrip from "./ComputerStrip.vue";

const roster: LocalBrowserRoster = { signedIn: true, account: { email: `ada@example.com` }, sandboxes: [{ id: `shop`, name: `Shop`, presence: `awake` }] };
const news = { id: 3, url: `https://news.example/`, title: `News`, loading: false, back: false, forward: false };
const state: LocalBrowserState = { tabs: [news], active: 3, closed: [], screen: true };

let app: App | undefined;
beforeEach(() => {
    window.__INTENTIC_DESKTOP__ = { version: `1.0.0`, installId: `id`, update: null, osScreen: true, osShell: true };
});
afterEach(() => {
    app?.unmount();
    app = undefined;
    document.body.replaceChildren();
    delete window.__INTENTIC_DESKTOP__;
});

const mount = async (strip: Component, props: Record<string, unknown> = {}) => {
    const acts: LocalBrowserAct[] = [];
    const quiet = () => () => undefined;
    const host = unstubbed<LocalBrowserHost>(`host`, {
        state: async () => state,
        onState: quiet,
        roster: async () => roster,
        onRoster: quiet,
        onDocking: quiet,
        act: async (asked) => void acts.push(asked),
        agents: async () => ({ paused: false, sites: {}, sandboxes: [], asks: [], scripts: [], activity: [] }),
        onAgents: quiet,
        onAgentsAsk: quiet,
        watchAgents: async () => undefined,
    });
    const place = document.createElement(`div`);
    document.body.append(place);
    app = createApp({ render: () => h(strip, { host, ...props }) });
    app.use(PrimeVue, { unstyled: true });
    app.component(`Icon`, IconStub);
    app.directive(`tooltip`, {});
    await installI18n(app);
    app.mount(place);
    await waitFor(() => expect(place.textContent).toContain(`News`));
    return { acts, place, computer: () => place.querySelector<HTMLElement>(`[data-place="this-computer"]`) };
};
const isBar = (): boolean => document.documentElement.hasAttribute(`data-os-bar`);
const own = { roster, sandboxes: [] };

it(`is the bar of the screen over the browser, with This computer a press away`, async () => {
    const { computer } = await mount(BrowserStrip, { ...own, state });
    expect(computer()?.getAttribute(`aria-current`)).toBeNull();
    expect(isBar()).toBe(true);
    app?.unmount();
    app = undefined;
    expect(isBar()).toBe(false);
});

it(`is a window's own strip in any other window of the browser's there`, async () => {
    const { computer } = await mount(BrowserStrip, { ...own, state: { ...state, screen: false } });
    expect([computer(), isBar()]).toEqual([null, false]);
});

it(`is the same over This computer, which is what is in front there and no tab is`, async () => {
    const { acts, place, computer } = await mount(ComputerStrip);
    expect(computer()?.getAttribute(`aria-current`)).toBe(`page`);
    expect(isBar()).toBe(true);
    expect(place.querySelector(`[role="tab"][aria-selected="true"]`)).toBeNull();
    // What is pressed on it is done in the browser's window.
    place.querySelector<HTMLElement>(`[role="tab"]`)?.click();
    place.querySelector<HTMLElement>(`[data-place="shop"]`)?.click();
    await nextTick();
    expect(acts).toEqual([
        { do: `select`, id: 3 },
        { do: `sandbox`, path: `/?sandbox=shop` },
    ]);
});
