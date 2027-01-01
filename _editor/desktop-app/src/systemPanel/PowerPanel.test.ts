import "@intentic/testing/dom";
import { waitFor } from "@intentic/testing/bun";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import type { App } from "vue";
import { example, GOLDEN } from "../device/intenticOs/golden.testing";

// Vue's DOM renderer takes `document` as it is first loaded, so it, and all that loads it, comes after the page above.
const { createApp, h } = await import(`vue`);
const { installI18n } = await import(`@intentic/ui/i18n`);
const { registerDesktopCatalog } = await import(`../i18n`);
const { IconStub } = await import(`@intentic/ui/testing`);
const { dismissOsRun } = await import(`../device/intenticOs/system`);
const { restarting } = await import(`./restart`);
const { default: PowerPanel } = await import(`./PowerPanel.vue`);

// The power's panel under its sign, against Tauri's own IPC mock: what it offers, the question each stop asks in its place,
// and this computer on its way down. A restart that is said no to is never asked of the app.

let calls: string[] = [];
let state = example(GOLDEN.powerState, 0);
beforeAll(registerDesktopCatalog);
beforeEach(() => {
    calls = [];
    mockIPC((command) => {
        calls.push(command);
        switch (command) {
            case `os_power_state`:
                return state;
            case `os_status`:
                return null;
            // A restart that has begun answers once this computer is on its way down.
            case `os_reboot`:
                return { verb: `reboot`, apply: true, outcome: `done`, code: 0, timedOut: false, reason: null, log: null, ran: true };
            default:
                return null;
        }
    });
});

let app: App | undefined;
afterEach(() => {
    app?.unmount();
    app = undefined;
    document.body.replaceChildren();
    clearMocks();
    dismissOsRun();
    restarting.value = false;
    state = example(GOLDEN.powerState, 0);
});

const mount = async (updateStaged = false): Promise<{ place: HTMLElement; closed: () => number }> => {
    let closes = 0;
    const place = document.createElement(`div`);
    document.body.append(place);
    const status = { network: null, bluetooth: null, sound: null, brightness: null, power: null, updateStaged, recording: [] };
    app = createApp({ render: () => h(PowerPanel, { status, onClose: () => (closes += 1) }) });
    app.component(`Icon`, IconStub);
    app.directive(`tooltip`, {});
    installI18n(app);
    app.mount(place);
    await waitFor(() => expect(place.querySelector(`[data-way="restart"]`)).not.toBeNull());
    return { place, closed: () => closes };
};
const ways = (place: HTMLElement): string[] => [...place.querySelectorAll<HTMLElement>(`[data-way]`)].map((row) => row.dataset[`way`] ?? ``);
const press = (place: HTMLElement, selector: string): void => place.querySelector<HTMLElement>(selector)?.click();

it(`offers the screen off, sleep, restart and shut down, lightest first, the first with the keys`, async () => {
    const { place } = await mount();
    await waitFor(() => expect(ways(place)).toEqual([`rest`, `sleep`, `restart`, `shutdown`]));
    expect(place.textContent).toContain(`Shut down`);
    expect(place.querySelector(`[data-panel-focus]`)?.getAttribute(`data-way`)).toBe(`rest`);
});

it(`has no sleep on a computer that cannot, and says a restart installs the update that waits`, async () => {
    state = example(GOLDEN.powerState, 2);
    const { place } = await mount(true);
    await waitFor(() => expect(ways(place)).toEqual([`rest`, `restart`, `shutdown`]));
    expect(place.querySelector(`[data-way="restart"]`)?.textContent).toContain(`Restart to update`);
});

it(`asks before a restart in its own place, does nothing on a no, and says it goes down on a yes`, async () => {
    const { place } = await mount();
    press(place, `[data-way="restart"]`);
    await waitFor(() => expect(place.textContent).toContain(`Restart this computer?`));
    expect(document.activeElement?.hasAttribute(`data-yes`)).toBe(true);
    press(place, `button:not([data-yes])`);
    await waitFor(() => expect(ways(place)).toContain(`restart`));
    expect(calls).not.toContain(`os_reboot`);

    press(place, `[data-way="restart"]`);
    await waitFor(() => expect(place.querySelector(`[data-yes]`)).not.toBeNull());
    press(place, `[data-yes]`);
    await waitFor(() => expect(place.textContent).toContain(`This computer is restarting`));
    expect([calls.filter((command) => command === `os_reboot`).length, ways(place)]).toEqual([1, []]);
});

it(`turns the screen off at once and puts itself away`, async () => {
    const { place, closed } = await mount();
    press(place, `[data-way="rest"]`);
    await waitFor(() => expect(closed()).toBe(1));
    expect(calls).toContain(`os_power_rest`);
});

it(`says this computer goes down when the update's panel began its restart`, async () => {
    const { place } = await mount(true);
    restarting.value = true;
    await waitFor(() => expect(place.textContent).toContain(`This computer is restarting`));
    expect(ways(place)).toEqual([]);
});
