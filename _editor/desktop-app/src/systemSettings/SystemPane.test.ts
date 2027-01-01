import "@intentic/testing/dom";
import { waitFor } from "@intentic/testing/bun";
import type { IntenticOsStatus } from "@intentic/sandbox-contract/schemas/intentic-os";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import type { App } from "vue";
import { BOOTED } from "../device/intenticOs/golden.testing";
import { stubMediaQueries } from "../mediaQueries.testing";

// An older NVIDIA card's row as it is drawn, against Tauri's own IPC mock: what it says of the card, and its one press.

stubMediaQueries();
const { createApp } = await import(`vue`);
const { installI18n } = await import(`@intentic/ui/i18n`);
const { registerDesktopCatalog } = await import(`../i18n`);
const { IconStub } = await import(`@intentic/ui/testing`);
const { loadOs, osQuestion } = await import(`../device/intenticOs/system`);
const { default: SystemPane } = await import(`./SystemPane.vue`);

const CARD = { card: `NVIDIA GeForce GTX 1060 6GB`, id: `10de:1c03`, driver: `nouveau`, next: `failed`, version: `580.196.11`, bytes: 397_402_112 };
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
