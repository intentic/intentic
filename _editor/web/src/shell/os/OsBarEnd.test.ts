// The strip on Intentic OS, where it is the bar of the whole screen, with the private tabs a press away.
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
    emits: [`close`, `show`],
    setup:
        (props, { emit }) =>
        () => [
            h(`button`, { class: `held`, onClick: () => emit(`close`) }, props[`panel`] as string),
            h(`button`, { class: `to-sound`, onClick: () => emit(`show`, `sound`) }),
            h(`button`, { class: `to-system`, onClick: () => emit(`show`, `system`) }),
        ],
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
        playing: async () => [],
        onPlaying: quiet,
        systemPanel,
    });
    const place = document.createElement(`div`);
    document.body.append(place);
    const shown = shallowRef(now);
    const carrier = { over: quiet, back: quiet, drop: quiet };
    app = createApp({
        render: () =>
            h(BrowserStrip, {
                host,
                roster: whose,
                sandboxes: [],
                carrier,
                thingCarrier: carrier,
                folded: undefined,
                marks: NO_MARKS,
                commands: [],
                state: shown.value,
            }),
    });
    app.provide(SYSTEM_END, OsBarEnd);
    app.use(PrimeVue, { unstyled: true });
    app.component(`Icon`, IconStub);
    app.directive(`tooltip`, {});
    await installI18n(app);
    app.mount(place);
    await waitFor(() => expect(place.textContent).toContain(`News`));
    return { acts, place, shown };
};

it(`has the desktop first on the bar, lifted in place of a tab while it is in front`, async () => {
    const { acts, place, shown } = await mount();
    const desk = (): HTMLButtonElement | null => place.querySelector<HTMLButtonElement>(`[data-desktop]`);
    expect([desk()?.getAttribute(`aria-label`), desk()?.getAttribute(`aria-pressed`)]).toEqual([`Desktop`, `false`]);
    const tabs = () => [...place.querySelectorAll<HTMLElement>(`[role="tab"]`)].map((tab) => [tab.textContent?.trim(), tab.ariaSelected]);

    const empty = { ...news, id: 9, url: `` };
    shown.value = { ...state, tabs: [news, empty], active: 9 };
    await nextTick();
    expect([desk()?.getAttribute(`aria-pressed`), tabs()]).toEqual([`true`, [[`News`, `false`]]]);

    // Side by side with a page it is a tab, and the desktop is elsewhere.
    shown.value = {
        ...state,
        tabs: [
            { ...news, split: 1 },
            { ...empty, split: 1 },
        ],
        active: 9,
    };
    await nextTick();
    expect([desk()?.getAttribute(`aria-pressed`), tabs().map(([name]) => name)]).toEqual([`false`, [`News`, `New tab`]]);

    // The way out of the private tabs too. A window anywhere else has none.
    shown.value = { ...state, private: true };
    await nextTick();
    desk()?.click();
    shown.value = { ...state, screen: false };
    await nextTick();
    expect([desk(), acts]).toEqual([null, [{ do: `desktop` }]]);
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
    const bare = { network: wifi, bluetooth: null, sound: null, brightness: null, power: null, updateStaged: false, recording: [] };
    const running = async (more: object = {}) => {
        const { place } = await mount();
        const status = { ...bare, sound: { volume: 40, muted: false, output: null }, ...more };
        window.dispatchEvent(new CustomEvent(`intentic-os-status`, { detail: status }));
        await nextTick();
        const sign = (id: string) => place.querySelector<HTMLElement>(`[data-os-sign="${id}"]`);
        // A panel closes on an anchor with no size, which is every element the test's page lays out.
        for (const mark of place.querySelectorAll<HTMLElement>(`[data-os-sign]`)) {
            mark.getBoundingClientRect = () => new DOMRect(600, 0, 28, 28);
        }
        const panel = () => document.querySelector<HTMLElement>(`[data-os-panel]`);
        const holds = (id: string) => waitFor(() => expect(panel()?.querySelector(`.held`)?.textContent).toBe(id));
        return { place, sign, panel, holds };
    };

    it(`stands after every tab, and in no other window of the browser's there`, async () => {
        const { place } = await running();
        const marks = [...place.querySelectorAll<HTMLElement>(`[role="tab"], [data-os-sign]`)];
        expect(marks.map((mark) => mark.dataset[`osSign`] ?? `tab`)).toEqual([`tab`, `system`]);
        expect([...place.querySelectorAll<HTMLElement>(`[data-os-mark]`)].map((mark) => mark.dataset[`osMark`])).toEqual([`network`, `sound`]);
        app?.unmount();
        const other = await mount({ ...state, screen: false });
        window.dispatchEvent(new CustomEvent(`intentic-os-status`, { detail: bare }));
        await nextTick();
        expect(other.place.querySelector(`[data-os-sign]`)).toBeNull();
    });

    it(`names a sandbox that hears or sees for as long as it does, before the system's signs, and its press ends that`, async () => {
        const told: string[] = [];
        window.__INTENTIC_TELL__ = (link) => told.push(link) > 0;
        const { place, panel } = await running({
            recording: [
                { slug: `chat`, name: `Chat`, microphone: `open`, camera: `open` },
                { slug: `lab`, name: `Lab`, microphone: `asks`, camera: null },
            ],
        });
        const shown = () => [...place.querySelectorAll<HTMLElement>(`[data-os-recording]`)];
        expect(shown().map((one) => [one.textContent.trim(), one.getAttribute(`aria-label`)])).toEqual([
            [`Chat`, `Chat is using the microphone and camera. Press to stop it`],
        ]);
        expect(shown()[0]?.nextElementSibling).toBe(place.querySelector(`[data-os-sign]`));
        shown()[0]?.click();
        // Behind whatever link the page said just before it, where one still waits its turn (desktop.ts `openDesktopLink`).
        await waitFor(() => expect(told.at(-1)).toBe(`intentic://shell?stop=chat`));
        expect(panel()).toBeNull();
        delete window.__INTENTIC_TELL__;
        window.dispatchEvent(new CustomEvent(`intentic-os-status`, { detail: bare }));
        await nextTick();
        expect(shown()).toEqual([]);
    });

    it(`draws the battery as full as it is, with a bolt on the charger, and its number in words only`, async () => {
        const { sign } = await running();
        const drawn = async (percent: number, charging: boolean | null) => {
            window.dispatchEvent(new CustomEvent(`intentic-os-status`, { detail: { ...bare, power: { battery: true, percent, charging } } }));
            await nextTick();
            const mark = sign(`system`);
            return {
                fill: Number(mark?.querySelector(`[data-battery-fill]`)?.getAttribute(`width`)),
                bolt: mark?.querySelector(`[data-battery-bolt]`) !== null,
                said: [mark?.textContent.trim(), mark?.getAttribute(`aria-label`)],
            };
        };
        const full = await drawn(100, false);
        expect(full).toMatchObject({ bolt: false, said: [``, `Wi-Fi: Harbor, Battery 100%`] });
        expect((await drawn(50, false)).fill).toBe(full.fill / 2);
        // The charger changes nothing of how full it looks.
        expect(await drawn(50, true)).toEqual({ fill: full.fill / 2, bolt: true, said: [``, `Wi-Fi: Harbor, Charging, 50%`] });
        expect((await drawn(1, false)).fill).toBeGreaterThan(1);
        expect((await drawn(0, false)).fill).toBe(0);
        // One that does not say whether it charges.
        expect((await drawn(50, null)).bolt).toBe(false);
    });

    it(`opens a sign's panel over the page, one at a time, and puts it away at the same sign or its own word`, async () => {
        const { sign, panel, holds } = await running({ updateStaged: true });
        expect(panel()).toBeNull();
        sign(`system`)?.click();
        await holds(`system`);
        expect(sign(`system`)?.getAttribute(`aria-expanded`)).toBe(`true`);
        sign(`update`)?.click();
        await holds(`update`);
        expect([document.querySelectorAll(`[data-os-panel]`).length, sign(`system`)?.getAttribute(`aria-expanded`)]).toEqual([1, `false`]);
        sign(`update`)?.click();
        await waitFor(() => expect(sign(`update`)?.getAttribute(`aria-expanded`)).toBe(`false`));
        sign(`system`)?.click();
        await holds(`system`);
        panel()?.querySelector<HTMLElement>(`.held`)?.click();
        await waitFor(() => expect(panel()).toBeNull());
    });

    it(`goes from the system's panel to one behind it and back, under the one sign, which puts either away`, async () => {
        const { sign, panel, holds } = await running();
        sign(`system`)?.click();
        await holds(`system`);
        expect(panel()?.querySelector(`[data-os-power]`)).not.toBeNull();
        panel()?.querySelector<HTMLElement>(`.to-sound`)?.click();
        await holds(`sound`);
        expect(sign(`system`)?.getAttribute(`aria-expanded`)).toBe(`true`);
        // Its foot is the way to the same thing's settings.
        expect([panel()?.querySelector(`[data-os-power]`), panel()?.textContent?.includes(`System settings`)]).toEqual([null, true]);
        panel()?.querySelector<HTMLElement>(`.to-system`)?.click();
        await holds(`system`);
        panel()?.querySelector<HTMLElement>(`.to-sound`)?.click();
        await holds(`sound`);
        sign(`system`)?.click();
        await waitFor(() => expect(panel()).toBeNull());
    });

    it(`has the ways it stops two presses away on a machine with no battery, and gives the keys back to the word on the way back`, async () => {
        const { sign, panel, holds } = await running();
        sign(`system`)?.click();
        await holds(`system`);
        const power = (): HTMLElement | null | undefined => panel()?.querySelector<HTMLElement>(`[data-os-power]`);
        expect([power()?.textContent?.trim(), panel()?.querySelector(`[data-os-battery]`)]).toEqual([`Power`, null]);
        power()?.click();
        await holds(`power`);
        panel()?.querySelector<HTMLElement>(`.to-system`)?.click();
        await holds(`system`);
        await waitFor(() => expect(document.activeElement).toBe(power() ?? null));
    });

    it(`hands the keys back to the sign as its panel is put away, and goes with a sign that went`, async () => {
        const { sign, panel, holds } = await running({ updateStaged: true });
        sign(`system`)?.click();
        await holds(`system`);
        panel()?.querySelector<HTMLElement>(`.held`)?.focus();
        panel()?.querySelector<HTMLElement>(`.held`)?.click();
        await waitFor(() => expect(document.activeElement).toBe(sign(`system`)));
        sign(`update`)?.click();
        await holds(`update`);
        window.dispatchEvent(new CustomEvent(`intentic-os-status`, { detail: bare }));
        await waitFor(() => expect([panel(), sign(`update`)]).toEqual([null, null]));
    });

    it(`says how full the battery is in the system's panel, in words to who hears it`, async () => {
        const { sign, panel, holds } = await running({ power: { battery: true, percent: 82, charging: true } });
        sign(`system`)?.click();
        await holds(`system`);
        const said = panel()?.querySelector(`[data-os-battery]`);
        expect([said?.textContent?.trim(), said?.getAttribute(`aria-label`)]).toEqual([`82%`, `Charging, 82%`]);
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
