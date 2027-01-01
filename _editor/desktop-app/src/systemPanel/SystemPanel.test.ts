import "@intentic/testing/dom";
import { waitFor } from "@intentic/testing/bun";
import type { IntenticOsBarStatus, IntenticOsPanel } from "@intentic/sandbox-contract/schemas/intentic-os";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import type { App } from "vue";

// Vue's DOM renderer takes `document` as it is first loaded, so it, and all that loads it, comes after the page above.
const { createApp, h, nextTick, shallowRef } = await import(`vue`);
const { installI18n } = await import(`@intentic/ui/i18n`);
const { registerDesktopCatalog } = await import(`../i18n`);
const { IconStub } = await import(`@intentic/ui/testing`);
const { brightness } = await import(`../device/intenticOs/brightness`);
const { network, sound, soundOutputs, wifi } = await import(`../device/intenticOs/settings`);
const { default: SystemPanel } = await import(`./SystemPanel.vue`);

// The system's panel and the ones behind it, as the bar hosts them (the web's shell/os/OsSigns.vue): it says which to show.

const laptop: IntenticOsBarStatus = {
    network: { connected: true, kind: `wifi`, name: `Harbor`, signal: 80 },
    bluetooth: { enabled: true, connected: [{ name: `Buds`, kind: `headphones`, battery: 80 }] },
    sound: { volume: 40, muted: false, output: `Speakers` },
    brightness: 59,
    power: { battery: true, percent: 82, charging: false },
    updateStaged: false,
    recording: [],
};
const speakers = { id: 41, name: `Speakers`, default: true };
const headphones = { id: 52, name: `Buds`, default: false };

let outputs = [speakers, headphones];
beforeAll(registerDesktopCatalog);
beforeEach(() => {
    outputs = [speakers, headphones];
    mockIPC((command) => {
        switch (command) {
            case `os_network_status`:
                return laptop.network;
            case `os_sound_status`:
                return laptop.sound;
            case `os_sound_outputs`:
                return { outputs };
            case `os_brightness_status`:
                return { panel: `eDP-1`, percent: 59 };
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
    for (const held of [network, sound, soundOutputs, wifi, brightness]) {
        held.value = undefined;
    }
});

const mount = async (status: IntenticOsBarStatus = laptop) => {
    const place = document.createElement(`div`);
    document.body.append(place);
    const shown = shallowRef<IntenticOsPanel>(`system`);
    app = createApp({ render: () => h(SystemPanel, { panel: shown.value, status, onShow: (to: IntenticOsPanel) => (shown.value = to) }) });
    app.component(`Icon`, IconStub);
    app.directive(`tooltip`, {});
    installI18n(app);
    app.mount(place);
    await nextTick();
    const at = (selector: string): HTMLElement | null => place.querySelector<HTMLElement>(selector);
    /** What a line says, part by part. */
    const line = (goes: string): string[] =>
        [...place.querySelectorAll<HTMLElement>(`[data-goes="${goes}"] span`)].filter((part) => part.childElementCount === 0).map((part) => part.textContent?.trim() ?? ``).filter((part) => part !== ``);
    return { place, shown, at, line };
};

it(`says what this computer is connected to, and has the sound and the brightness to slide at once`, async () => {
    const { place, line } = await mount();
    expect([line(`network`), line(`bluetooth`)]).toEqual([[`Wi-Fi`, `Harbor`], [`Bluetooth`, `Buds`]]);
    await waitFor(() => expect([...place.querySelectorAll<HTMLInputElement>(`input[type="range"]`)].map(({ value }) => value)).toEqual([`40`, `59`]));
    // The arrows turn the sound as it opens.
    await waitFor(() => expect(document.activeElement?.getAttribute(`aria-label`)).toBe(`Volume`));
});

it(`goes to what a line is about and back, the keys on the line again`, async () => {
    const { shown, at } = await mount();
    await waitFor(() => expect(at(`[data-goes="sound"]`)).not.toBeNull());
    for (const goes of [`network`, `bluetooth`, `sound`] as const) {
        at(`[data-goes="${goes}"]`)?.click();
        await waitFor(() => expect([shown.value, at(`[data-goes]`)]).toEqual([goes, null]));
        at(`[data-panel-back]`)?.click();
        await waitFor(() => expect(document.activeElement?.getAttribute(`data-goes`)).toBe(goes));
        expect(shown.value).toBe(`system`);
    }
});

it(`leaves out what a PC has none of, and the way to where the sound plays where there is one place`, async () => {
    outputs = [speakers];
    const { place, at, line } = await mount({
        ...laptop,
        network: { connected: true, kind: `ethernet`, name: null, signal: null },
        bluetooth: null,
        brightness: null,
        power: null,
    });
    await waitFor(() => expect(soundOutputs.value?.outputs).toHaveLength(1));
    expect([line(`network`), at(`[data-goes="bluetooth"]`), at(`[data-goes="sound"]`), place.querySelectorAll(`input[type="range"]`).length]).toEqual([
        [`Network`, `Cable`],
        null,
        null,
        1,
    ]);
});

it(`warns on the line of what is wrong: offline, or a connected device nearly empty, with how much is left`, async () => {
    const { at, line } = await mount({
        ...laptop,
        network: { connected: false, kind: `none`, name: null, signal: null },
        bluetooth: { enabled: true, connected: [{ name: `Quay Mouse`, kind: `mouse`, battery: null }, { name: `Buds`, kind: `headphones`, battery: 9 }] },
    });
    expect([line(`network`), line(`bluetooth`)]).toEqual([[`Wi-Fi`, `Offline`], [`Bluetooth`, `Buds`, `9%`]]);
    expect([`network`, `bluetooth`].map((goes) => at(`[data-goes="${goes}"] .text-warning`) !== null)).toEqual([true, true]);
});
