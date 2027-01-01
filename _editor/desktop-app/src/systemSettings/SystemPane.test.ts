import "@intentic/testing/dom";
import { waitFor } from "@intentic/testing/bun";
import type { IntenticOsStatus } from "@intentic/sandbox-contract/schemas/intentic-os";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import type { App } from "vue";
import { BOOTED } from "../device/intenticOs/golden.testing";
import { stubMediaQueries } from "../mediaQueries.testing";

// An older NVIDIA card's row and a DisplayLink dock's as they are drawn, against Tauri's own IPC mock: what each says, and its
// one press.

stubMediaQueries();
const { createApp } = await import(`vue`);
const { installI18n } = await import(`@intentic/ui/i18n`);
const { registerDesktopCatalog } = await import(`../i18n`);
const { IconStub } = await import(`@intentic/ui/testing`);
const { loadOs, osQuestion } = await import(`../device/intenticOs/system`);
const { default: SystemPane } = await import(`./SystemPane.vue`);

const CARD = { card: `NVIDIA GeForce GTX 1060 6GB`, id: `10de:1c03`, driver: `nouveau`, next: `failed`, version: `580.196.11`, bytes: 397_402_112 };
const DOCK = {
    dock: `Universal Dock`,
    plugged: true,
    state: `asks`,
    version: `6.4.0`,
    bytes: 6_760_036,
    licence: `2026`,
    terms: `https://synaptics.test/agreement`,
};
let status: IntenticOsStatus = BOOTED;
let calls: [string, unknown][] = [];
let app: App | undefined;
beforeAll(async () => {
    await registerDesktopCatalog();
    mockIPC(
        (command, args) => {
            calls.push([command, args]);
            if (command === `os_graphics`) {
                status = { ...BOOTED, graphics: { ...CARD, next: `nvidia` } };
                return { verb: `graphics`, apply: false, outcome: `done`, code: 0, timedOut: false, reason: null, log: null, ran: true };
            }
            if (command === `os_displaylink`) {
                status = { ...BOOTED, displaylink: { ...DOCK, state: `missing` } };
                return { verb: `displaylink`, apply: false, outcome: `done`, code: 0, timedOut: false, reason: null, log: null, ran: true };
            }
            return command === `os_status` ? status : null;
        },
        { shouldMockEvents: true },
    );
});
afterEach(() => {
    app?.unmount();
    document.body.innerHTML = ``;
});
afterAll(clearMocks);

const drawn = async (now: IntenticOsStatus): Promise<HTMLElement> => {
    status = now;
    calls = [];
    await loadOs();
    const at = document.body.appendChild(document.createElement(`div`));
    app = createApp(SystemPane);
    installI18n(app);
    app.component(`Icon`, IconStub);
    app.directive(`tooltip`, {});
    app.mount(at);
    return at;
};
const press = (at: HTMLElement, label: string): void => {
    const buttons = [...at.querySelectorAll(`button`)];
    expect(buttons.map((one) => one.textContent?.trim())).toContain(label);
    buttons.find((one) => one.textContent?.trim() === label)?.click();
};

it(`says why an older NVIDIA card is slow, has its driver tried again at one press, and then leads to the restart`, async () => {
    const at = await drawn({ ...BOOTED, graphics: CARD });
    expect(at.textContent).toContain(`NVIDIA GeForce GTX 1060 6GB`);
    expect(at.textContent).toContain(`NVIDIA's showed no picture on this computer.`);
    press(at, `Use NVIDIA's driver`);
    await waitFor(() => expect(at.textContent).toContain(`Slow until the next restart`));
    expect(calls).toContainEqual([`os_graphics`, { driver: `nvidia` }]);
    // Nothing was asked, and nothing restarts before its own press.
    expect(osQuestion.value).toBeUndefined();
    press(at, `Restart now`);
    await waitFor(() => expect(osQuestion.value?.ok).toBe(`Restart now`));
    osQuestion.value?.answer(false);
});

it(`says how much is still to come, and leaves the row out where the system brings the driver`, async () => {
    const at = await drawn({ ...BOOTED, graphics: { ...CARD, next: `missing` } });
    expect(at.textContent).toContain(`NVIDIA's (397 MB) downloads by itself`);
    app?.unmount();
    expect((await drawn(BOOTED)).textContent).not.toContain(`free driver`);
});

it(`has a dock's screens wait for the press that accepts Synaptics' agreement, with the agreement beside it, and then says what it does`, async () => {
    const at = await drawn({ ...BOOTED, displaylink: DOCK });
    expect(at.textContent).toContain(`Universal Dock`);
    expect(at.textContent).toContain(`Screens need software from Synaptics`);
    press(at, `Read the agreement`);
    await waitFor(() => expect(calls).toContainEqual([`open_url`, { url: `https://synaptics.test/agreement` }]));
    // Reading it accepts nothing.
    expect(calls.some(([command]) => command === `os_displaylink`)).toBe(false);
    press(at, `Accept and download`);
    await waitFor(() => expect(at.textContent).toContain(`Synaptics' software (7 MB) is downloading.`));
    expect(calls).toContainEqual([`os_displaylink`, { accept: true }]);
    // The next answer comes without a press.
    status = { ...BOOTED, displaylink: { ...DOCK, state: `runs` } };
    await waitFor(() => expect(at.textContent).toContain(`Screens on it work, with software from Synaptics.`), { timeout: 4000 });
    expect(at.textContent).not.toContain(`Read the agreement`);
});
