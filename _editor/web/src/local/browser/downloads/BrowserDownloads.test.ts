import "@intentic/testing/dom";
import { unstubbed } from "@intentic/testing";
import { waitFor } from "@intentic/testing/bun";
import PrimeVue from "primevue/config";
import type { LocalBrowserDownload, LocalBrowserHost, LocalBrowserListed, LocalBrowserSandbox } from "../../../app/environments/localHost";
import { mounting } from "../../../testing/mounting";
import BrowserDownloads from "./BrowserDownloads.vue";
import { lineOf, percentOf, type SendPlace, sendPlaces, sentLine } from "./localDownloads";

const MB = 1024 * 1024;
const PLAN: LocalBrowserDownload = {
    id: 5,
    name: `plan.pdf`,
    from: `docs.example`,
    at: 0,
    received: 2 * MB,
    total: 2 * MB,
    state: `done`,
    gone: false,
    installs: false,
    isNew: true,
};
const FILM: LocalBrowserDownload = { ...PLAN, id: 6, name: `film.mp4`, received: MB, total: 4 * MB, state: `going` };
const PLACES: readonly SendPlace[] = [{ at: `box_1`, name: `Bright Harbor` }];

const mount = mounting();
// Nothing has a box here, and a card whose anchor has none takes it for gone and closes.
beforeEach(() => jest.spyOn(HTMLElement.prototype, `getBoundingClientRect`).mockReturnValue(new DOMRect(0, 0, 24, 24)));
afterEach(() => jest.restoreAllMocks());

const placed = async (list: readonly LocalBrowserDownload[] | undefined, closed = false, places = PLACES, filing?: `on` | `offer`) => {
    const did: unknown[] = [];
    let hear = (_: readonly LocalBrowserDownload[]): void => {};
    const doing = async (...what: readonly unknown[]): Promise<void> => void did.push(what);
    const host = unstubbed<LocalBrowserHost>(`host`, {
        downloads: async () => list,
        onDownloads: (listener) => {
            hear = listener;
            return () => {};
        },
        actOnDownload: (id, does) => doing(does, id),
        sendDownload: (id, sandbox) => doing(`send`, id, sandbox),
        clearDownloads: () => doing(`clear`),
        connectSandbox: () => doing(`connect`),
        filing: async () => filing,
        openFiling: () => doing(`filing`),
        fileDownload: (id, folder) => doing(`file`, id, folder),
    });
    const place = mount(BrowserDownloads, { host, closed, places, menu: undefined }, { plugins: [(app) => app.use(PrimeVue, { unstyled: true })] });
    await new Promise((resolve) => setTimeout(resolve));
    return { did, place, hear: (now: readonly LocalBrowserDownload[]) => hear(now) };
};
const opened = async (list: readonly LocalBrowserDownload[], closed = false, places = PLACES, filing?: `on` | `offer`) => {
    const made = await placed(list, closed, places, filing);
    made.place.querySelector(`button`)?.click();
    await waitFor(() => expect(document.querySelector(`[data-download]`)).not.toBeNull());
    const press = (label: string): void => document.querySelector<HTMLElement>(`[aria-label^="${label}"]`)?.click();
    return { ...made, press, row: () => document.querySelector<HTMLElement>(`[data-download]`) };
};

it(`has its button from the first download on, and none for those of before`, async () => {
    const { place, hear } = await placed([{ ...PLAN, isNew: false }]);
    expect(place.querySelector(`button`)).toBeNull();
    hear([FILM, PLAN]);
    await waitFor(() => expect(place.querySelector(`button`)?.getAttribute(`aria-label`)).toBe(`1 downloading`));
});

it(`draws nothing where the engine has a list of its own`, async () => {
    const { place } = await placed(undefined);
    expect(place.querySelector(`button`)).toBeNull();
});

it(`opens a file by its name, and sends it to the sandbox picked`, async () => {
    const { did, press, row } = await opened([PLAN]);
    press(`Send to…`);
    await waitFor(() => expect(row()?.textContent).toContain(`Bright Harbor`));
    // With a sandbox to send it to, nothing asks for one to be connected.
    expect(row()?.querySelectorAll(`[role=group] button`)).toHaveLength(1);
    row()?.querySelector<HTMLElement>(`[role=group] button`)?.click();
    await waitFor(() => expect(did).toEqual([[`send`, 5, `box_1`]]));
    row()?.querySelector(`button`)?.click();
    await waitFor(() => expect(did.at(-1)).toEqual([`open`, 5]));
});

it(`has one connected where there is none to send to`, async () => {
    const { did, press, row } = await opened([PLAN], false, []);
    press(`Send to…`);
    await waitFor(() => expect(row()?.querySelector(`[role=group] button`)).not.toBeNull());
    row()?.querySelector<HTMLElement>(`[role=group] button`)?.click();
    await waitFor(() => expect(did).toEqual([[`connect`]]));
});

it(`goes to every sandbox of the reader's that is there, and to one that is only connected`, () => {
    const own: readonly LocalBrowserListed[] = [
        { id: `a`, name: `Bright Harbor`, image: `data:image/png;base64,AA==` },
        { id: `b`, name: `This PC`, making: {} },
    ];
    const connected = (name: string, change: Partial<LocalBrowserSandbox>): LocalBrowserSandbox => ({ url: `https://${name}.example`, name, host: `${name}.example`, state: `open`, ...change });
    const places = sendPlaces(own, [connected(`harbor`, { id: `a` }), connected(`friend`, { id: `c` }), connected(`pasted`, { name: `Bright Harbor` }), connected(`new`, { state: `joining` })]);
    expect(places.map(({ at, name }) => [at, name])).toEqual([
        [`a`, `Bright Harbor`],
        [`https://friend.example`, `friend`],
    ]);
    expect(places[0]?.image).toBe(own[0]?.image);
});

it(`only stops one on its way`, async () => {
    const { did, press, row } = await opened([FILM]);
    expect(row()?.querySelectorAll(`button`)).toHaveLength(2);
    expect(row()?.querySelector(`button`)?.disabled).toBe(true);
    press(`Stop`);
    await waitFor(() => expect(did).toEqual([[`stop`, 6]]));
});

it(`sends nothing to a sandbox from a private window`, async () => {
    const { row } = await opened([PLAN], true);
    expect(row()?.querySelector(`[aria-label^="Send to…"]`)).toBeNull();
    expect(row()?.querySelector(`[aria-label^="Open folder"]`)).not.toBeNull();
});

it(`opens one that was filed where it went, and puts it back`, async () => {
    const { did, press, row } = await opened([{ ...PLAN, filed: `money/invoices/2026-10-12-plan.pdf` }], false, PLACES, `on`);
    expect(row()?.querySelector(`button`)?.textContent?.trim()).toBe(`2026-10-12-plan.pdf`);
    expect(row()?.querySelector(`[data-folder]`)?.textContent).toBe(`money/invoices`);
    // Its file is not in this computer's folder, and the sandbox has it already.
    expect(row()?.querySelector(`[aria-label^="Open folder"], [aria-label^="Send to…"]`)).toBeNull();
    press(`Put back`);
    await waitFor(() => expect(did).toEqual([[`file`, 5, `downloads`]]));
    row()?.querySelector(`button`)?.click();
    await waitFor(() => expect(did.at(-1)).toEqual([`open`, 5]));
});

it(`installs an app from its installer, which a press on any other file only opens`, async () => {
    const { did, press } = await opened([{ ...PLAN, id: 8, name: `KilnSetup.exe`, installs: true }, PLAN]);
    expect(document.querySelectorAll(`[data-install-file]`)).toHaveLength(1);
    press(`Install: KilnSetup.exe`);
    await waitFor(() => expect(did).toEqual([[`open`, 8]]));
});

it(`moves one to the folder suggested for it, and leads to where filing is tried`, async () => {
    const { did, row } = await opened([{ ...PLAN, suggested: `health` }], false, PLACES, `offer`);
    row()?.querySelector<HTMLElement>(`[data-suggested]`)?.click();
    await waitFor(() => expect(did).toEqual([[`file`, 5, `health`]]));
    document.querySelector<HTMLElement>(`[data-filing-offer] button`)?.click();
    await waitFor(() => expect(did.at(-1)).toEqual([`filing`]));
});

it(`says how far one is, how it ended and where a copy went`, () => {
    expect(lineOf(FILM)).toBe(`1.0 MB of 4.0 MB · docs.example`);
    expect(percentOf(FILM)).toBe(25);
    const { total: _, ...unsized } = FILM;
    expect(lineOf(unsized)).toBe(`1.0 MB so far · docs.example`);
    expect(percentOf(unsized)).toBeUndefined();
    expect(lineOf({ ...PLAN, gone: true })).toBe(`Moved or deleted · docs.example`);
    expect(lineOf({ ...PLAN, state: `stopped` })).toBe(`Stopped · docs.example`);
    expect(sentLine(PLAN)).toBeUndefined();
    expect(sentLine({ ...PLAN, sent: { name: `Bright Harbor`, sent: MB, state: `going` } })).toBe(`Sending to Bright Harbor: 1.0 MB of 2.0 MB`);
    expect(sentLine({ ...PLAN, sent: { name: `Bright Harbor`, sent: 2 * MB, state: `done`, path: `downloads/plan.pdf` } })).toBe(`In Bright Harbor: downloads/plan.pdf`);
    expect(sentLine({ ...PLAN, sent: { name: `Bright Harbor`, sent: 0, state: `failed`, why: `No room.` } })).toBe(`No room.`);
});
