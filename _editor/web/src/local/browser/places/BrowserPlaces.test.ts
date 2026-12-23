// The person's sandboxes at the left of the strip: a press shows one, a press on the one in front its settings, and
// Alt+1–9 count them in the order they are listed.
import "@intentic/testing/dom";
import { unstubbed } from "@intentic/testing";
import { waitFor } from "@intentic/testing/bun";
import { installI18n } from "@intentic/ui/i18n";
import { IconStub } from "@intentic/ui/testing";
import PrimeVue from "primevue/config";
import { type App, createApp, h, nextTick, reactive } from "vue";
import type { LocalBrowserHost, LocalBrowserRoster } from "../../../app/environments/localHost";
import BrowserPlaces from "./BrowserPlaces.vue";

let app: App | undefined;
afterEach(() => {
    app?.unmount();
    document.body.replaceChildren();
    jest.restoreAllMocks();
});

const THREE: LocalBrowserRoster = {
    signedIn: true,
    sandboxes: [
        { id: `shop`, name: `Shop`, presence: `awake` },
        { id: `research`, name: `Research`, presence: `asleep` },
        { id: `kasia`, name: `Kasia`, presence: `awake`, needsYou: 2 },
    ],
};

const mount = async (roster: LocalBrowserRoster | undefined, current?: string) => {
    const went: string[] = [];
    let tell = (_now: LocalBrowserRoster): void => undefined;
    const stop = jest.fn();
    const props = reactive({
        host: unstubbed<LocalBrowserHost>(`host`, {
            roster: async () => roster,
            onRoster: (listener) => {
                tell = listener;
                return stop;
            },
        }),
        current: current as string | undefined,
        onGo: (path: string) => void went.push(path),
    });
    const place = document.createElement(`div`);
    document.body.append(place);
    app = createApp({ render: () => h(BrowserPlaces, props) });
    app.use(PrimeVue, { unstyled: true });
    app.component(`Icon`, IconStub);
    app.directive(`tooltip`, {});
    await installI18n(app);
    app.mount(place);
    await nextTick();
    const named = (label: string): HTMLElement | undefined =>
        [...place.querySelectorAll<HTMLElement>(`button`)].find((one) => one.getAttribute(`aria-label`)?.includes(label) === true);
    return { went, props, place, named, stop, tell: (now: LocalBrowserRoster) => tell(now) };
};

const alt = (digit: number, more: KeyboardEventInit = {}): KeyboardEvent => {
    const event = new KeyboardEvent(`keydown`, { key: String(digit), code: `Digit${digit}`, altKey: true, bubbles: true, cancelable: true, ...more });
    window.dispatchEvent(event);
    return event;
};

it(`shows the sandbox pressed, and the settings of the one in front`, async () => {
    const strip = await mount(THREE, `shop`);
    await waitFor(() => expect(strip.named(`Research`)).toBeDefined());
    strip.named(`Research`)?.click();
    strip.named(`Shop`)?.click();
    expect(strip.went).toEqual([`/?sandbox=research`, `/s/shop/settings`]);
    // The settings are of the one in front, whichever that has become.
    strip.props.current = `research`;
    await nextTick();
    strip.named(`Research`)?.click();
    expect(strip.went.at(-1)).toBe(`/s/research/settings`);
});

it(`counts them with Alt+1–9, and leaves a number past the last one, and other chords, alone`, async () => {
    const strip = await mount(THREE, `shop`);
    await waitFor(() => expect(strip.named(`Kasia`)).toBeDefined());
    expect(alt(3).defaultPrevented).toBe(true);
    // The one in front is asked for again, not for its settings: the key only ever goes to a sandbox.
    expect(alt(1).defaultPrevented).toBe(true);
    expect(alt(4).defaultPrevented).toBe(false);
    expect(alt(2, { ctrlKey: true }).defaultPrevented).toBe(false);
    expect(strip.went).toEqual([`/?sandbox=kasia`, `/?sandbox=shop`]);
});

it(`draws what the app says next, and says how many cards wait there`, async () => {
    const strip = await mount(THREE);
    await waitFor(() => expect(strip.named(`Kasia`)?.textContent).toContain(`2`));
    strip.tell({ signedIn: true, sandboxes: [{ id: `new`, name: `Fresh` }] });
    await nextTick();
    expect(strip.named(`Fresh`)).toBeDefined();
    expect(strip.named(`Shop`)).toBeUndefined();
});

it(`offers to add one, and nothing else, to a person not signed in`, async () => {
    const strip = await mount({ signedIn: false, sandboxes: [] });
    await waitFor(() => expect(strip.place.querySelectorAll(`button`)).toHaveLength(1));
    strip.place.querySelector(`button`)?.click();
    expect(strip.went).toHaveLength(1);
    expect(strip.went[0]).toContain(`add`);
});

it(`draws nothing in a window that has none, and lets go of the keys and the app when it closes`, async () => {
    const strip = await mount(undefined);
    expect(strip.place.querySelectorAll(`button`)).toHaveLength(0);
    app?.unmount();
    app = undefined;
    expect(strip.stop).toHaveBeenCalledTimes(1);
    expect(alt(1).defaultPrevented).toBe(false);
});
