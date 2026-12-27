// The strip on Intentic OS, where it is the bar of the whole screen, with This computer and the private tabs a press away.
import "@intentic/testing/dom";
import { unstubbed } from "@intentic/testing";
import { waitFor } from "@intentic/testing/bun";
import { installI18n } from "@intentic/ui/i18n";
import { IconStub } from "@intentic/ui/testing";
import PrimeVue from "primevue/config";
import { type App, createApp, defineComponent, h, nextTick, shallowRef } from "vue";
import type { LocalBrowserAct, LocalBrowserHost, LocalBrowserRoster, LocalBrowserState } from "../../app/environments/localHost";
import { NO_MARKS } from "../../features/browsers/bookmarks/bookmarkTree";
import BrowserStrip from "../../local/browser/strip/BrowserStrip.vue";
import { SYSTEM_END } from "../../local/browser/strip/systemEnd";
import OsBarEnd from "./OsBarEnd.vue";

const roster: LocalBrowserRoster = {
    signedIn: true,
    account: { email: `ada@example.com` },
    sandboxes: [{ id: `shop`, name: `Shop`, presence: `awake` }],
};
const news = { id: 3, url: `https://news.example/`, title: `News`, loading: false, back: false, forward: false };
const state: LocalBrowserState = { tabs: [news], active: 3, laid: [3], closed: [], screen: true };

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

// What the app hosts under a sign (browserHost.ts `systemPanel`), stood in for.
const systemPanel = defineComponent({
    props: [`panel`, `status`],
    emits: [`close`],
    setup:
        (props, { emit }) =>
        () =>
            h(`button`, { class: `held`, onClick: () => emit(`close`) }, props[`panel`] as string),
});

const mount = async (now: LocalBrowserState = state, whose = roster) => {
    const acts: LocalBrowserAct[] = [];
    const quiet = () => () => undefined;
    const host = unstubbed<LocalBrowserHost>(`host`, {
        state: async () => state,
        onState: quiet,
        roster: async () => roster,
        onRoster: quiet,
        act: async (asked) => void acts.push(asked),
        agents: async () => ({ paused: false, sites: {}, sandboxes: [], asks: [], scripts: [], activity: [] }),
        onAgents: quiet,
        onAgentsAsk: quiet,
        watchAgents: async () => undefined,
        systemPanel,
    });
    const place = document.createElement(`div`);
    document.body.append(place);
    const shown = shallowRef(now);
    const carrier = { over: quiet, back: quiet, drop: quiet };
    app = createApp({
        render: () => h(BrowserStrip, { host, roster: whose, sandboxes: [], carrier, thingCarrier: carrier, marks: NO_MARKS, state: shown.value }),
    });
    app.provide(SYSTEM_END, OsBarEnd);
    app.use(PrimeVue, { unstyled: true });
    app.component(`Icon`, IconStub);
    app.directive(`tooltip`, {});
    await installI18n(app);
    app.mount(place);
    await waitFor(() => expect(place.textContent).toContain(`News`));
    return { acts, place, shown, computer: () => place.querySelector<HTMLElement>(`[data-place="this-computer"]`) };
};

it(`is the bar of the screen over the browser, with This computer a press away`, async () => {
    const { computer } = await mount();
    expect(computer()).not.toBeNull();
    expect(computer()?.getAttribute(`aria-current`)).toBeNull();
});

it(`is a window's own strip in any other window of the browser's there`, async () => {
    const { computer } = await mount({ ...state, screen: false });
    expect(computer()).toBeNull();
});

it(`lights This computer while its tab is in front, and goes back from it to the one that was`, async () => {
    const { acts, shown, computer } = await mount({ ...state, tabs: [{ ...news, id: 2 }, news, { ...news, id: 5, title: `Docs` }] });
    const own = { ...news, id: 8, url: `intentic-window:7`, title: `This computer`, program: `computer` as const };
    shown.value = { ...shown.value, tabs: [...shown.value.tabs, own], active: 8 };
    await nextTick();
    expect(computer()?.getAttribute(`aria-current`)).toBe(`page`);
    computer()?.click();
    expect(acts).toEqual([{ do: `select`, id: 3 }]);
});

it(`has the private tabs a press away while there are any, and the way back in them`, async () => {
    const { acts, place, shown } = await mount();
    const sign = (): HTMLElement | null => place.querySelector<HTMLElement>(`[data-private]`);
    expect(sign()).toBeNull();
    shown.value = { ...state, privateTabs: 2 };
    await nextTick();
    expect([sign()?.textContent.trim(), sign()?.getAttribute(`aria-pressed`)]).toEqual([`2`, `false`]);
    sign()?.click();
    shown.value = { ...state, privateTabs: 2, private: true };
    await nextTick();
    expect(sign()?.getAttribute(`aria-pressed`)).toBe(`true`);
    // A private window anywhere else is a window of its own.
    shown.value = { ...state, private: true, screen: false };
    await nextTick();
    expect([sign(), acts]).toEqual([null, [{ do: `private` }]]);
});

describe(`the machine's end of the bar`, () => {
    const wifi = { connected: true, kind: `wifi`, name: `Harbor`, signal: 80 };
    const running = async () => {
        const { place } = await mount();
        const status = { network: wifi, sound: { volume: 40, muted: false, output: null }, power: null, updateStaged: false };
        window.dispatchEvent(new CustomEvent(`intentic-os-status`, { detail: status }));
        await nextTick();
        const sign = (id: string) => place.querySelector<HTMLElement>(`[data-os-sign="${id}"]`);
        // A panel closes on an anchor with no size, which is every element the test's page lays out.
        for (const mark of place.querySelectorAll<HTMLElement>(`[data-os-sign]`)) {
            mark.getBoundingClientRect = () => new DOMRect(600, 0, 28, 28);
        }
        return { place, sign, panel: () => document.querySelector<HTMLElement>(`[data-os-panel]`) };
    };

    it(`has This computer first of its signs, after every tab`, async () => {
        const { place } = await running();
        const marks = [...place.querySelectorAll<HTMLElement>(`[role="tab"], [data-place], [data-os-sign]`)];
        expect(marks.map((mark) => mark.dataset[`place`] ?? mark.dataset[`osSign`] ?? `tab`)).toEqual([`tab`, `this-computer`, `network`, `sound`]);
    });

    it(`opens a sign's panel over the page, one at a time, and puts it away at the same sign or its own word`, async () => {
        const { sign, panel } = await running();
        expect(panel()).toBeNull();
        sign(`sound`)?.click();
        await waitFor(() => expect(panel()?.querySelector(`.held`)?.textContent).toBe(`sound`));
        expect(sign(`sound`)?.getAttribute(`aria-expanded`)).toBe(`true`);
        sign(`network`)?.click();
        await waitFor(() => expect(panel()?.querySelector(`.held`)?.textContent).toBe(`network`));
        expect(document.querySelectorAll(`[data-os-panel]`)).toHaveLength(1);
        sign(`network`)?.click();
        await waitFor(() => expect(sign(`network`)?.getAttribute(`aria-expanded`)).toBe(`false`));
        sign(`sound`)?.click();
        await waitFor(() => expect(panel()?.querySelector(`.held`)?.textContent).toBe(`sound`));
        panel()?.querySelector<HTMLElement>(`.held`)?.click();
        await waitFor(() => expect(sign(`sound`)?.getAttribute(`aria-expanded`)).toBe(`false`));
    });

    it(`keeps the brightness's panel up as its slider reaches the end, and lets its sign go with the panel`, async () => {
        const { place, sign, panel } = await running();
        const say = async (brightness: number): Promise<void> => {
            window.dispatchEvent(
                new CustomEvent(`intentic-os-status`, { detail: { network: wifi, sound: null, power: null, updateStaged: false, brightness } }),
            );
            await nextTick();
        };
        await say(100);
        expect(sign(`brightness`)).toBeNull();
        await say(60);
        const mark = sign(`brightness`);
        if (mark === null) {
            throw new Error(`no brightness sign at 60%`);
        }
        mark.getBoundingClientRect = () => new DOMRect(600, 0, 28, 28);
        mark.click();
        await waitFor(() => expect(panel()?.querySelector(`.held`)?.textContent).toBe(`brightness`));
        await say(100);
        expect([place.contains(mark), panel()?.querySelector(`.held`)?.textContent]).toEqual([true, `brightness`]);
        panel()?.querySelector<HTMLElement>(`.held`)?.click();
        await waitFor(() => expect(sign(`brightness`)).toBeNull());
    });
});

describe(`the sandboxes`, () => {
    const box = (id: string, needsYou?: number) => ({ id, name: id, ...(needsYou === undefined ? {} : { needsYou }) });
    const many: LocalBrowserRoster = { ...roster, sandboxes: [box(`Shop`, 1), box(`Docs`, 2), box(`Lab`, 4), box(`Quiet`)] };
    const inTab = (id: number, sandbox: string) => ({
        ...news,
        id,
        url: `https://app.example/s/${sandbox}`,
        title: `Agents`,
        drawn: `editor` as const,
        sandbox,
    });
    const open: LocalBrowserState = { ...state, tabs: [news, inTab(4, `Shop`), inTab(5, `Docs`)], active: 4 };
    const strip = async (screen: boolean) => (await mount({ ...open, screen }, many)).place;
    const newTab = (place: HTMLElement): string | null | undefined =>
        place.querySelector(`button[aria-label^="New tab"]`)?.getAttribute(`aria-label`);

    it(`stand on the strip as the tabs they are open in, and only those`, async () => {
        const place = await strip(false);
        const labels = [...place.querySelectorAll(`[role="tab"] .truncate`)].map((label) => label.textContent);
        expect(labels).toEqual([`News`, `Shop`, `Docs`]);
        expect(place.textContent).not.toContain(`Lab`);
    });

    it(`say what waits in one on its tab, but for the one in front, and in the ones not open on the +`, async () => {
        const place = await strip(false);
        const waits = (id: number) => place.querySelector(`[data-tab-id="${id}"] .tab-waits`)?.getAttribute(`aria-label`);
        expect([waits(4), waits(5)]).toEqual([undefined, `2 need you`]);
        expect(newTab(place)).toBe(`New tab, 4 need you`);
    });

    it(`leave the + as it is where the clock of the screen's bar counts them all`, async () => {
        expect(newTab(await strip(true))).toBe(`New tab`);
    });
});
