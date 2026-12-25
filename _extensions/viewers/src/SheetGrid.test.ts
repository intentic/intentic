import { type App, createApp, defineComponent, h, nextTick, ref } from "vue";
import type { SheetRows } from "./sheetProtocol";

jest.doMock("@intentic/extension-ui", () => ({ Icon: defineComponent({ setup: () => () => null }), useDevice: () => ({ coarse: ref(true) }) }));
const { default: SheetGrid } = await import("./SheetGrid.vue");

let app: App | undefined;
let root: HTMLElement;
const draw = (rows: SheetRows, textual = false): void => {
    root = document.createElement(`div`);
    document.body.append(root);
    app = createApp({ render: () => h(SheetGrid, { rows, textual }, { empty: () => `nothing here` }) });
    app.mount(root);
};
afterEach(() => {
    app?.unmount();
    root.remove();
});

const right = (): string[] => [...root.querySelectorAll(`.numeric`)].map((cell) => cell.textContent.trim());

it(`draws a ragged sheet as wide as its widest row, its numbers on the right and their header with them`, () => {
    draw([
        [`Item`, `Price`],
        [`Jug`, 12.5],
        [`Bowl`, 9, `sold out`],
    ]);
    expect([...root.querySelectorAll(`tr`)].map((row) => row.cells.length)).toEqual([3, 3, 3]);
    expect(right()).toEqual([`Price`, `12.5`, `9`]);
});

it(`tells a number in a csv by its look`, () => {
    draw(
        [
            [`Order`, `Share`, `When`],
            [`A-1`, `12,5%`, `20:42`],
        ],
        true,
    );
    expect(right()).toEqual([`Share`, `12,5%`]);
});

it(`draws a long sheet as the reader gets to it`, async () => {
    draw([[`Row`], ...Array.from({ length: 1000 }, (_, index) => [index])]);
    expect(root.querySelectorAll(`tbody tr`)).toHaveLength(200);
    const pane = root.querySelector(`.sheet`)!;
    const scrolledTo = async (top: number): Promise<void> => {
        for (const [measure, value] of Object.entries({ scrollHeight: 8000, clientHeight: 700, scrollTop: top })) {
            Object.defineProperty(pane, measure, { configurable: true, value });
        }
        pane.dispatchEvent(new Event(`scroll`));
        await nextTick();
    };
    await scrolledTo(1000);
    expect(root.querySelectorAll(`tbody tr`)).toHaveLength(200);
    await scrolledTo(6500);
    expect(root.querySelectorAll(`tbody tr`)).toHaveLength(400);
});

it(`says so when there is nothing in it`, () => {
    draw([]);
    expect([root.querySelector(`table`), root.textContent]).toEqual([null, `nothing here`]);
});
