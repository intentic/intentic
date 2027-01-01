import "@intentic/testing/dom";
import { advanceTimersByTimeAsync, waitFor } from "@intentic/testing/bun";
import type { OsLogin, OsScanTable } from "../osSettings";
import type { IntenticOsPrinters } from "@intentic/sandbox-contract/schemas/intentic-os-printers";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import type { App } from "vue";
import { example, GOLDEN } from "../device/intenticOs/golden.testing";
import { stubMediaQueries } from "../mediaQueries.testing";

// The section as it is drawn, against Tauri's own IPC mock: what is added, what is near, an address typed, a name and a
// password asked for, and a page scanned and saved.

stubMediaQueries();
const { createApp, h } = await import(`vue`);
const { installI18n } = await import(`@intentic/ui/i18n`);
const { registerDesktopCatalog } = await import(`../i18n`);
const { IconStub } = await import(`@intentic/ui/testing`);
const { emit } = await import(`@tauri-apps/api/event`);
const { LOAD } = await import(`./systemSettings`);
const { default: PrintersPane } = await import(`./PrintersPane.vue`);

let calls: [string, unknown][] = [];
let status: IntenticOsPrinters = example(GOLDEN.printers);
let refuse: string | undefined;
/** The password that every printer and scanner here asks for. */
let wants: string | undefined;
const NO_PAGES: OsScanTable = { pages: [], scanning: false, saved: [] };
let lying = NO_PAGES;
let looks = 0;
let scannerLooks = 0;
beforeAll(registerDesktopCatalog);
beforeEach(() => {
    calls = [];
    status = example(GOLDEN.printers);
    refuse = undefined;
    wants = undefined;
    lying = NO_PAGES;
    looks = 0;
    scannerLooks = 0;
});
// Once: what the window hears is asked for when it is first read, and for good.
beforeAll(() => {
    const lies = async (now: OsScanTable): Promise<null> => {
        lying = now;
        await emit(`desktop://os-scanned`, now);
        return null;
    };
    const answer = (command: string, args: unknown): unknown => {
        calls.push([command, args]);
        if (command === `os_printers_status`) {
            return status;
        }
        if (command === `os_printers_look`) {
            looks += 1;
            return looks === 1 ? example(GOLDEN.nearbyPrinters) : new Promise(() => undefined);
        }
        if (command === `os_scanners_look`) {
            scannerLooks += 1;
            return scannerLooks === 1 ? { turn: 1, scanners: example(GOLDEN.nearbyScanners).scanners, looking: true } : new Promise(() => undefined);
        }
        if (command === `os_scanners_table`) {
            return lying;
        }
        if (command === `os_scanners_look_end`) {
            return null;
        }
        if (refuse !== undefined) {
            return Promise.reject(refuse);
        }
        // SAFETY: what osSettings.ts sends with the commands that have a login; the others have none.
        const isLetIn = wants === undefined || (args as { login?: OsLogin | null }).login?.password === wants;
        switch (command) {
            case `os_printers_add`:
            case `os_printers_sign_in`:
                return isLetIn;
            case `os_scanners_show`:
                return isLetIn ? example(GOLDEN.scanner) : null;
            case `os_scanners_scan`:
                return lies({ ...NO_PAGES, pages: [...lying.pages, { id: 7, width: 2480, height: 3508, dpi: 300 }] }).then(() => ({ problem: null, reason: null }));
            case `os_scanners_throw`:
                return lies(NO_PAGES);
            case `os_scanners_save`:
                return lies({ ...lying, saved: [`Scan.pdf`] });
            case `os_scanners_page`:
                // No window here draws a picture.
                return new Promise(() => undefined);
            default:
                return null;
        }
    };
    mockIPC(answer, { shouldMockEvents: true });
});

let app: App | undefined;
afterEach(() => {
    app?.unmount();
    app = undefined;
    document.body.replaceChildren();
    jest.useRealTimers();
});
afterAll(clearMocks);

const mount = async (): Promise<HTMLElement> => {
    await LOAD.printers();
    const place = document.createElement(`div`);
    document.body.append(place);
    app = createApp({ render: () => h(PrintersPane) });
    app.component(`Icon`, IconStub);
    app.directive(`tooltip`, {});
    installI18n(app);
    app.mount(place);
    return place;
};
/** The button that says `label`, inside `place`. */
const button = (place: ParentNode | null | undefined, label: string): HTMLElement => {
    const found = [...(place?.querySelectorAll<HTMLElement>(`button`) ?? [])].find((each) => each.textContent?.trim() === label);
    if (found === undefined) {
        throw new Error(`there is no button ${label}`);
    }
    return found;
};
const signIn = (place: ParentNode, user: string, password: string): void => {
    const form = place.querySelector(`[data-sign-in]`);
    for (const [at, text] of [user, password].entries()) {
        const field = form?.querySelectorAll(`input`)[at];
        if (field === undefined) {
            throw new Error(`there is a field for a name and one for a password`);
        }
        field.value = text;
        field.dispatchEvent(new Event(`input`, { bubbles: true }));
    }
    form?.dispatchEvent(new Event(`submit`, { bubbles: true, cancelable: true }));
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
    button(place.querySelector(`[data-job="14"]`), `Remove`).click();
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
    expect(asked(`os_printers_add`)).toEqual([{ address: `192.168.1.9`, login: null }]);
    // Still there, to be put right.
    expect(field.value).toContain(`192.168.1.9`);
});

it(`asks for a name and a password under a printer that wants them, and keeps the password nowhere on the page`, async () => {
    const [office] = example(GOLDEN.printers).printers;
    if (office === undefined) {
        throw new Error(`the golden has a printer`);
    }
    status = { printers: [{ ...office, state: `stopped`, problems: [`sign-in`] }] };
    wants = `harbor`;
    const place = await mount();
    const row = place.querySelector(`[data-printer="${office.id}"]`);
    expect(row?.textContent).toContain(`Needs your name and password`);
    button(row, `Sign in`).click();
    await waitFor(() => expect(row?.querySelector(`[data-sign-in]`)).not.toBeNull());
    signIn(place, `marta`, `pier`);
    await waitFor(() => expect(row?.textContent).toContain(`didn't accept that name and password`));
    const [user, password] = row?.querySelectorAll(`input`) ?? [];
    expect([user?.value, password?.value]).toEqual([`marta`, ``]);
    signIn(place, `marta`, `harbor`);
    await waitFor(() => expect(place.querySelector(`[data-sign-in]`)).toBeNull());
    expect(asked(`os_printers_sign_in`)).toHaveLength(2);

    // One that is near and has never been used.
    const find = `[data-find="ipps://192.168.1.42:443/printers/office"]`;
    await waitFor(() => expect(place.querySelector(find)).not.toBeNull());
    button(place.querySelector(find), `Add`).click();
    await waitFor(() => expect(place.querySelector(`${find} [data-sign-in]`)).not.toBeNull());
    signIn(place, `marta`, `harbor`);
    await waitFor(() => expect(place.querySelector(find)).toBeNull());
});

it(`scans from the form under a scanner, shows the page, and saves it as a PDF`, async () => {
    status = example(GOLDEN.printers, 1);
    const place = await mount();
    const row = `[data-scanner="http://192.168.1.40:80/eSCL"]`;
    await waitFor(() => expect(place.querySelector(row)?.textContent).toContain(`Network · 192.168.1.40`));
    expect(place.textContent).not.toContain(`Scanned pages`);
    button(place.querySelector(row), `Scan…`).click();
    await waitFor(() => expect(place.querySelector(`${row} [data-scan-form]`)).not.toBeNull());
    button(place.querySelector(row), `Glass`).click();
    button(place.querySelector(row), `Greyscale`).click();
    await waitFor(() => button(place.querySelector(row), `Scan`).click());
    await waitFor(() => expect(place.querySelector(`[data-page="7"]`)).not.toBeNull());
    expect(asked(`os_scanners_scan`)).toEqual([
        { address: `http://192.168.1.40:80/eSCL`, options: { source: `glass`, color: false, dpi: 300, paper: `iso_a4_210x297mm` }, login: null },
    ]);
    expect(place.textContent).toContain(`1 page, not saved yet`);
    // The next one goes to the same document.
    button(place.querySelector(row), `Scan more`);
    button(place, `Save as PDF`).click();
    await waitFor(() => expect(place.textContent).toContain(`Saved to Downloads: Scan.pdf`));
    button(place, `Open`).click();
    await waitFor(() => expect(asked(`os_scanners_open`)).toHaveLength(1));
    button(place.querySelector(row), `Scan`);
    button(place, `Clear`).click();
    await waitFor(() => expect(place.textContent).not.toContain(`Scanned pages`));
});
