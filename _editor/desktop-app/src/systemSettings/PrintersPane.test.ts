import "@intentic/testing/dom";
import { advanceTimersByTimeAsync, waitFor } from "@intentic/testing/bun";
import type { IntenticOsPrinters } from "@intentic/sandbox-contract/schemas/intentic-os-printers";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import type { App } from "vue";
import { example, GOLDEN } from "../device/intenticOs/golden.testing";
import { stubMediaQueries } from "../mediaQueries.testing";

// The section as it is drawn, against Tauri's own IPC mock: what is added, what is near, and an address typed.

stubMediaQueries();
const { createApp, h } = await import(`vue`);
const { installI18n } = await import(`@intentic/ui/i18n`);
const { registerDesktopCatalog } = await import(`../i18n`);
const { IconStub } = await import(`@intentic/ui/testing`);
const { loadPrinters } = await import(`../device/intenticOs/printers/printers`);
const { default: PrintersPane } = await import(`./PrintersPane.vue`);

let calls: [string, unknown][] = [];
let status: IntenticOsPrinters = example(GOLDEN.printers);
let refuse: string | undefined;
beforeAll(registerDesktopCatalog);
beforeEach(() => {
    calls = [];
    status = example(GOLDEN.printers);
    refuse = undefined;
    let looks = 0;
    mockIPC((command, args) => {
        calls.push([command, args]);
        if (command === `os_printers_status`) {
            return status;
        }
        if (command === `os_printers_look`) {
            looks += 1;
            return looks === 1 ? example(GOLDEN.nearbyPrinters) : new Promise(() => undefined);
        }
        return refuse === undefined ? null : Promise.reject(refuse);
    });
});

let app: App | undefined;
afterEach(() => {
    app?.unmount();
    app = undefined;
    document.body.replaceChildren();
    clearMocks();
    jest.useRealTimers();
});

const mount = async (): Promise<HTMLElement> => {
    await loadPrinters();
    const place = document.createElement(`div`);
    document.body.append(place);
    app = createApp({ render: () => h(PrintersPane) });
    app.component(`Icon`, IconStub);
    app.directive(`tooltip`, {});
    installI18n(app);
    app.mount(place);
    return place;
};
const asked = (command: string): unknown[] => calls.filter(([each]) => each === command).map(([, args]) => args);

it(`lists what is added with its ink and what waits on it, each with its Cancel, and what is near under them`, async () => {
    const place = await mount();
    const office = place.querySelector(`[data-printer="hp-officejet-pro-9010"]`);
    expect(office?.textContent).toContain(`Default`);
    expect(office?.textContent).toContain(`Printing · Ink or toner is low`);
    expect(office?.textContent).toContain(`70%`);
    expect(place.querySelector(`[data-printer="brother-hl-2030"]`)?.textContent).toContain(`Some left`);
    office?.querySelector<HTMLElement>(`[data-job="13"] button`)?.click();
    await waitFor(() => expect(asked(`os_printers_cancel`)).toEqual([{ job: 13 }]));

    const find = `[data-find="socket://192.168.1.41:9100"]`;
    await waitFor(() => expect(place.querySelector(find)?.textContent).toContain(`Can't be used here`));
    expect(place.querySelector(`${find} button`)).toBeNull();
    expect(place.querySelector(`[role="status"]`)?.textContent).toContain(`Looking…`);
});

it(`says why a file could not be printed, with a Remove for it, and reads no more once nothing else is left`, async () => {
    const [office] = example(GOLDEN.printers).printers;
    if (office === undefined) {
        throw new Error(`the golden has a printer`);
    }
    const [invoice, , lease] = office.jobs;
    if (invoice === undefined || lease === undefined) {
        throw new Error(`the golden has a page being printed and one that failed`);
    }
    jest.useFakeTimers();
    status = { printers: [{ ...office, state: `ready`, jobs: [{ ...invoice, printing: false }, lease, { ...lease, id: 15, failed: `other` }] }] };
    const place = await mount();
    expect(place.querySelector(`[data-job="14"]`)?.textContent).toContain(`Couldn't be printed: the file needs a password.`);
    expect(place.querySelector(`[data-job="15"]`)?.textContent).toContain(`Couldn't be printed: the file is damaged`);
    const button = place.querySelector<HTMLElement>(`[data-job="14"] button`);
    expect(button?.textContent).toContain(`Remove`);
    button?.click();
    await advanceTimersByTimeAsync(0);
    expect(asked(`os_printers_cancel`)).toEqual([{ job: 14 }]);

    const readsIn = async (ms: number): Promise<number> => {
        const before = asked(`os_printers_status`).length;
        await advanceTimersByTimeAsync(ms);
        return asked(`os_printers_status`).length - before;
    };
    expect(await readsIn(9_500)).toBeGreaterThanOrEqual(3);
    status = { printers: [{ ...office, state: `ready`, jobs: [lease] }] };
    await readsIn(3_500);
    expect(place.querySelectorAll(`[data-job]`)).toHaveLength(1);
    expect(await readsIn(60_000)).toBe(0);
});

it(`tells what to do where nothing is added or found, and says why a typed address was not added`, async () => {
    status = example(GOLDEN.printers, 1);
    const place = await mount();
    expect(place.querySelector(`[data-printer]`)).toBeNull();
    expect(place.textContent).toContain(`Switch the printer on and connect it to this network, or plug it in.`);

    refuse = `No printer answers at 192.168.1.9.`;
    const field = place.querySelector<HTMLInputElement>(`#printer-address`);
    if (field === null) {
        throw new Error(`there is a field for an address`);
    }
    field.value = ` 192.168.1.9 `;
    field.dispatchEvent(new Event(`input`, { bubbles: true }));
    place.querySelector(`form`)?.dispatchEvent(new Event(`submit`, { bubbles: true, cancelable: true }));
    await waitFor(() => expect(place.textContent).toContain(`Couldn't add 192.168.1.9`));
    expect(place.textContent).toContain(refuse);
    expect(asked(`os_printers_add`)).toEqual([{ address: `192.168.1.9` }]);
    // Still there, to be put right.
    expect(field.value).toContain(`192.168.1.9`);
});
