// The person's sandboxes at the left of the strip: a press shows one, a press on the one in front its settings, Alt+1–9
// count them in the order they are listed, and one is dragged off into a window of its own.
import "@intentic/testing/dom";
import { installI18n } from "@intentic/ui/i18n";
import { IconStub } from "@intentic/ui/testing";
import PrimeVue from "primevue/config";
import { type App, createApp, h, nextTick, reactive } from "vue";
import type { LocalBrowserRoster } from "../../../app/environments/localHost";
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

const mount = async (roster: LocalBrowserRoster, current?: string) => {
    const went: string[] = [];
    const carried: string[] = [];
    const props = reactive({
        roster,
        current: current as string | undefined,
        away: [] as { sandbox: string; front: boolean }[],
        docking: undefined as string | undefined,
        computer: undefined as `front` | `listed` | undefined,
        carrier: {
            lift: (id: string) => void carried.push(`lift ${id}`),
            move: (_at: unknown, over: boolean) => void carried.push(over ? `over` : `off`),
            drop: () => void carried.push(`drop`),
            cancel: () => void carried.push(`cancel`),
        },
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
    return { went, carried, props, place, named };
};

const alt = (digit: number, more: KeyboardEventInit = {}): KeyboardEvent => {
    const event = new KeyboardEvent(`keydown`, { key: String(digit), code: `Digit${digit}`, altKey: true, bubbles: true, cancelable: true, ...more });
    window.dispatchEvent(event);
    return event;
};

it(`shows the sandbox pressed, and the settings of the one in front`, async () => {
    const strip = await mount(THREE, `shop`);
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
    expect(alt(3).defaultPrevented).toBe(true);
    // The one in front is asked for again, not for its settings: the key only ever goes to a sandbox.
    expect(alt(1).defaultPrevented).toBe(true);
    expect(alt(4).defaultPrevented).toBe(false);
    expect(alt(2, { ctrlKey: true }).defaultPrevented).toBe(false);
    expect(strip.went).toEqual([`/?sandbox=kasia`, `/?sandbox=shop`]);
});

it(`draws what the app says next, and says how many cards wait there`, async () => {
    const strip = await mount(THREE);
    expect(strip.named(`Kasia`)?.textContent).toContain(`2`);
    strip.props.roster = { signedIn: true, sandboxes: [{ id: `new`, name: `Fresh` }] };
    await nextTick();
    expect(strip.named(`Fresh`)?.ariaLabel).toContain(`Fresh`);
    expect(strip.named(`Shop`)).toBeUndefined();
});

it(`offers to add one, and nothing else, to a person not signed in`, async () => {
    const strip = await mount({ signedIn: false, sandboxes: [] });
    expect(strip.place.querySelectorAll(`button`)).toHaveLength(1);
    strip.place.querySelector(`button`)?.click();
    expect(strip.went).toHaveLength(1);
    expect(strip.went[0]).toContain(`add`);
});

it(`rings one in a window of its own, lit while that has the keyboard, and shows it as here while it is held over the strip`, async () => {
    const strip = await mount(THREE, `shop`);
    expect(strip.named(`Kasia`)?.dataset[`out`]).toBeUndefined();
    strip.props.away = [{ sandbox: `kasia`, front: false }];
    await nextTick();
    expect(strip.named(`Kasia`)?.dataset[`out`]).toBe(`apart`);
    strip.props.away = [{ sandbox: `kasia`, front: true }];
    await nextTick();
    expect(strip.named(`Kasia`)?.dataset[`out`]).toBe(`front`);
    strip.props.docking = `kasia`;
    await nextTick();
    expect(strip.named(`Kasia`)?.dataset[`out`]).toBeUndefined();
});

it(`gives one dragged off the strip to its carrier, which is no press on it`, async () => {
    const strip = await mount(THREE, `shop`);
    const pointer = (type: string, clientX: number, clientY: number): Event =>
        Object.assign(new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, clientX, clientY }), { pointerType: `mouse`, pointerId: 1 });
    const kasia = strip.named(`Kasia`);
    kasia?.dispatchEvent(pointer(`pointerdown`, 10, 10));
    window.dispatchEvent(pointer(`pointermove`, 12, 60));
    window.dispatchEvent(pointer(`pointermove`, 40, 200));
    await nextTick();
    expect(kasia?.dataset[`out`]).toBe(`apart`);
    window.dispatchEvent(pointer(`pointerup`, 40, 200));
    kasia?.click();
    expect(strip.carried).toEqual([`lift kasia`, `off`, `drop`]);
    expect(strip.went).toEqual([]);
});

it(`lets go of the keys when it closes`, async () => {
    await mount(THREE);
    app?.unmount();
    app = undefined;
    expect(alt(1).defaultPrevented).toBe(false);
});

it(`stands This computer before them where it is a place of the screen's, here or a press away`, async () => {
    const strip = await mount(THREE, `shop`);
    const first = (): HTMLElement | null => strip.place.querySelector<HTMLElement>(`[data-place]`);
    expect(first()?.dataset[`place`]).toBe(`shop`);
    strip.props.computer = `listed`;
    await nextTick();
    expect(first()?.dataset[`place`]).toBe(`this-computer`);
    expect(first()?.getAttribute(`aria-current`)).toBeNull();
    strip.props.computer = `front`;
    strip.props.current = undefined;
    await nextTick();
    expect(first()?.getAttribute(`aria-current`)).toBe(`page`);
    // It is no sandbox of the reader's: Alt+1 is still the first of those.
    alt(1);
    expect(strip.went).toEqual([`/?sandbox=shop`]);
});
