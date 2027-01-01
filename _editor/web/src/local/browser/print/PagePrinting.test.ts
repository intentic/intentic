// The sheet a page is printed from, as the person answers it: what the printer is told, and what is said after. Its pages
// stand in as how many there are.
import "@intentic/testing/dom";
import { unstubbed } from "@intentic/testing";
import { waitFor } from "@intentic/testing/bun";
import type { IntenticOsPrinter } from "@intentic/sandbox-contract/schemas/intentic-os-printers";
import PrimeVue from "primevue/config";
import { defineComponent, h, shallowRef, watch } from "vue";
import type { LocalBrowserHost, LocalPrinting, LocalPrints } from "../../../app/environments/localHost";
import { mounting } from "../../../testing/mounting";

/** The turn at which the pages stand in as a PDF that asks for a password. */
const LOCKED = 99;
jest.doMock("./PrintPreview.vue", () => ({
    default: defineComponent({
        props: { turn: { type: Number, required: true } },
        emits: [`read`, `locked`],
        setup: (props, { emit }) => {
            watch(
                () => props.turn,
                (turn) => turn > 0 && (turn === LOCKED ? emit(`locked`) : emit(`read`, { count: 6, isWide: false })),
                { immediate: true },
            );
            return () => h(`div`);
        },
    }),
}));
const { default: PagePrinting } = await import("./PagePrinting.vue");

const A4 = { id: `a4`, name: `A4`, width: 210, height: 297 };
const A5 = { id: `a5`, name: `A5`, width: 148, height: 210 };
const PRINTER: IntenticOsPrinter = {
    id: `epson`,
    name: `Epson ET-2850`,
    connection: `network`,
    state: `ready`,
    problems: [],
    preferred: true,
    color: true,
    twoSided: true,
    signIn: null,
    papers: [A4, A5],
    supplies: [],
    jobs: [],
};
const PRINTING: LocalPrinting = {
    id: 7,
    title: `Opening hours`,
    turn: 1,
    sheet: { width: 210, height: 297, across: false, ground: false },
    laying: false,
    failed: false,
};

const mount = mounting();
beforeEach(() => localStorage.clear());

const asked = (printers: readonly IntenticOsPrinter[] = [PRINTER], more: Partial<LocalPrinting> = {}, does: Partial<LocalPrints> = {}) => {
    const printing = shallowRef<LocalPrinting | undefined>({ ...PRINTING, ...more });
    const over = async (): Promise<void> => void (printing.value = undefined);
    const prints = {
        printers: jest.fn(async () => ({ printers: [...printers] })),
        settings: jest.fn(async () => {}),
        lay: jest.fn<LocalPrints[`lay`]>(async (_id, sheet) => void (printing.value = { ...PRINTING, sheet, turn: 2 })),
        print: jest.fn<LocalPrints[`print`]>(async () => {
            await over();
            return { job: 41, printer: `epson` };
        }),
        save: jest.fn(over),
        end: jest.fn(over),
        cancel: jest.fn(async () => {}),
        ...does,
    };
    const focusPage = jest.fn(async () => {});
    const host = unstubbed<LocalBrowserHost>(`host`, { prints: unstubbed<LocalPrints>(`prints`, prints), focusPage });
    const place = mount(
        defineComponent({ setup: () => () => h(PagePrinting, { host, printing: printing.value }) }),
        {},
        { plugins: [(app) => app.use(PrimeVue, { unstyled: true })] },
    );
    const button = (label: string): HTMLButtonElement | undefined =>
        [...place.querySelectorAll(`button`)].find((one) => one.textContent?.trim() === label || one.getAttribute(`aria-label`) === label);
    const sheet = (): HTMLElement | null => place.querySelector(`[role="dialog"]`);
    const key = (name: string): boolean | undefined =>
        sheet()?.dispatchEvent(new KeyboardEvent(`keydown`, { key: name, bubbles: true, cancelable: true }));
    return {
        prints,
        focusPage,
        place,
        sheet,
        key,
        printing,
        press: (label: string) => button(label)?.click(),
        button,
        up: () => waitFor(() => expect(sheet()).not.toBeNull()),
    };
};

it(`prints on the preferred printer as it is, says so, and takes it back`, async () => {
    const one = asked();
    await one.up();
    await waitFor(() => expect(document.activeElement?.textContent?.trim()).toBe(`Print`));
    one.press(`Print`);
    await waitFor(() => expect(one.place.textContent).toContain(`Sent to Epson ET-2850`));
    expect(one.prints.print).toHaveBeenCalledWith(7, { printer: `epson`, copies: 1, color: true, sides: `one`, paper: `a4` });
    expect(one.sheet()).toBeNull();
    expect(one.focusPage).toHaveBeenCalledTimes(1);
    one.press(`Cancel`);
    await waitFor(() => expect(one.place.textContent).toContain(`Printing canceled`));
    expect(one.prints.cancel).toHaveBeenCalledWith(41);
});

it(`prints the pages, copies and color said`, async () => {
    const one = asked();
    await one.up();
    one.press(`One copy more`);
    one.press(`Black and white`);
    one.press(`Some`);
    await waitFor(() => expect(document.activeElement?.getAttribute(`aria-label`)).toBe(`Which pages`));
    const field = document.activeElement as HTMLInputElement;
    // Nothing is printed until some are named.
    one.press(`Print`);
    field.value = `2-9, 1x`;
    field.dispatchEvent(new Event(`input`));
    await waitFor(() => expect(one.place.querySelector(`[role="alert"]`)?.textContent).toContain(`There are 6 pages.`));
    field.dispatchEvent(new KeyboardEvent(`keydown`, { key: `Enter`, bubbles: true, cancelable: true }));
    expect(one.prints.print).not.toHaveBeenCalled();
    field.value = `2-3, 5`;
    field.dispatchEvent(new Event(`input`));
    await waitFor(() => expect(one.place.textContent).toContain(`6 sheets of paper`));
    field.dispatchEvent(new KeyboardEvent(`keydown`, { key: `Enter`, bubbles: true, cancelable: true }));
    await waitFor(() =>
        expect(one.prints.print).toHaveBeenCalledWith(7, { printer: `epson`, copies: 2, pages: `2-3,5`, color: false, sides: `one`, paper: `a4` }),
    );
});

it(`prints as it did last on that printer`, async () => {
    const other = { ...PRINTER, id: `hp`, name: `HP LaserJet`, papers: [A5] };
    const first = asked([PRINTER, other]);
    await first.up();
    first.press(`Black and white`);
    first.place.querySelector<HTMLElement>(`[role="switch"]`)?.click();
    first.press(`Print`);
    await waitFor(() => expect(first.prints.print).toHaveBeenCalledTimes(1));
    mount.unmount();
    const again = asked([PRINTER, other]);
    await again.up();
    again.press(`Print`);
    await waitFor(() => expect(again.prints.print).toHaveBeenCalledWith(7, expect.objectContaining({ color: false, sides: `long` })));
    mount.unmount();
    // The other never printed, and does as it does.
    const there = asked([other]);
    await there.up();
    there.press(`Print`);
    await waitFor(() => expect(there.prints.print).toHaveBeenCalledWith(7, expect.objectContaining({ printer: `hp`, color: true, sides: `one` })));
});

it(`has the page laid out anew on its side, and prints that`, async () => {
    const one = asked();
    await one.up();
    one.press(`Landscape`);
    await waitFor(() => expect(one.prints.lay).toHaveBeenCalledWith(7, { width: 210, height: 297, across: true, ground: false }));
    expect(one.prints.lay).toHaveBeenCalledTimes(1);
});

it(`has it laid out on the paper the printer has, where that is another than the page came on`, async () => {
    const one = asked([{ ...PRINTER, papers: [A5] }]);
    await waitFor(() => expect(one.prints.lay).toHaveBeenCalledWith(7, { width: 148, height: 210, across: false, ground: false }));
});

it(`does not ask how a file lies that is printed as it is`, async () => {
    const one = asked([PRINTER], { sheet: undefined });
    await one.up();
    expect([one.button(`Landscape`), one.button(`Print`)?.disabled]).toEqual([undefined, false]);
    expect(one.prints.lay).not.toHaveBeenCalled();
});

it(`stays, and says why, where the printer does not take it`, async () => {
    const one = asked([PRINTER], {}, { print: () => Promise.reject(new Error(`Epson ET-2850 does not take A4.`)) });
    await one.up();
    one.press(`Print`);
    await waitFor(() => expect(one.place.querySelector(`[role="alert"]`)?.textContent).toContain(`Epson ET-2850 does not take A4.`));
    // The keyboard is the sheet's still, whose button was held for the while.
    await waitFor(() => expect(one.sheet()?.contains(document.activeElement)).toBe(true));
    document.activeElement?.dispatchEvent(new KeyboardEvent(`keydown`, { key: `Escape`, bubbles: true, cancelable: true }));
    await waitFor(() => expect(one.sheet()).toBeNull());
});

it(`prints once, however often it is pressed`, async () => {
    let done = (): void => {};
    const print = jest.fn(() => new Promise<{ job: number; printer: string }>((resolve) => (done = () => resolve({ job: 41, printer: `epson` }))));
    const one = asked([PRINTER], {}, { print });
    await one.up();
    one.press(`Print`);
    await waitFor(() => expect(one.button(`Print`)?.disabled).toBe(true));
    one.key(`Enter`);
    done();
    await waitFor(() => expect(one.focusPage).toHaveBeenCalledTimes(1));
    expect(print).toHaveBeenCalledTimes(1);
});

it(`is left with Escape, and nothing is printed`, async () => {
    const one = asked();
    await one.up();
    one.key(`Escape`);
    await waitFor(() => expect(one.sheet()).toBeNull());
    expect(one.prints.end).toHaveBeenCalledWith(7);
    expect(one.prints.print).not.toHaveBeenCalled();
    expect(one.place.textContent).toBe(``);
});

it(`offers the PDF and the way to a printer where there is none`, async () => {
    const one = asked([]);
    await one.up();
    expect(one.place.textContent).toContain(`This computer has no printer yet.`);
    one.press(`Add a printer`);
    expect(one.prints.settings).toHaveBeenCalledTimes(1);
    one.press(`Save`);
    await waitFor(() => expect(one.prints.save).toHaveBeenCalledWith(7));
});

it(`says what a printer waits for, and takes it all the same`, async () => {
    const one = asked([{ ...PRINTER, state: `stopped`, problems: [`no-paper`] }]);
    await one.up();
    expect(one.place.querySelector(`[role="status"]`)?.textContent).toContain(`Out of paper.`);
    expect(one.button(`Print`)?.disabled).toBe(false);
});

it(`prints nothing of a page that could not be laid out`, async () => {
    const one = asked([PRINTER], { failed: true, turn: 0 });
    await one.up();
    expect(one.button(`Print`)?.disabled).toBe(true);
    expect(one.place.querySelector(`[role="alert"]`)?.textContent).toContain(`This couldn't be prepared for printing.`);
});

it(`says that a file which asks for a password cannot be printed`, async () => {
    const one = asked([PRINTER], { sheet: undefined, turn: LOCKED });
    await one.up();
    await waitFor(() => expect(one.place.querySelector(`[role="alert"]`)?.textContent).toContain(`This file needs a password`));
    expect(one.button(`Print`)?.disabled).toBe(true);
});

it(`says that what was sent is not printed after all, once the printer finds that out`, async () => {
    const jobs: IntenticOsPrinter[`jobs`] = [];
    const one = asked([{ ...PRINTER, jobs }]);
    await one.up();
    jobs.push({ id: 41, name: `Lease.pdf`, printing: false, failed: `other`, at: 0 });
    one.press(`Print`);
    await waitFor(() => expect(one.place.textContent).toContain(`the file is damaged`));
});
