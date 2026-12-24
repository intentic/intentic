// Pins which columns of a split are let go while they stand scrolled out of the row: one never worked in is drawn empty
// and comes back as it nears view, and one the reader worked in or is focused on stays drawn. jsdom lays nothing out, so
// where each column stands is said through the observer the composable creates.
import "@intentic/testing/dom";
import { stubGlobal, unstubAllGlobals } from "@intentic/testing/bun";
import { defineComponent, h, nextTick, ref } from "vue";
import { mounting } from "../../../../testing/mounting";
import { useOffscreenPanes } from "./offscreenPanes";

let report: (entries: readonly { target: Element; isIntersecting: boolean }[]) => void;
class RecordingObserver {
    constructor(callback: (entries: unknown) => void) {
        report = callback;
    }
    observe(): void {}
    disconnect(): void {}
}
beforeEach(() => stubGlobal(`IntersectionObserver`, RecordingObserver));
afterEach(() => unstubAllGlobals());

const settle = async (): Promise<void> => {
    for (let tick = 0; tick < 4; tick += 1) {
        await nextTick();
    }
};
const mount = mounting();
/** A split of three columns drawn as ChatPanel draws its own, the last focused. */
const split = async () => {
    const ids = ref([`a`, `b`, `c`]);
    const Row = defineComponent(() => {
        const row = ref<HTMLElement>();
        const withheld = useOffscreenPanes({ row, columns: () => ids.value, focused: () => `c`, margin: () => 352 });
        return () => h(`div`, { ref: row }, ids.value.map((id) => h(`div`, { key: id, "data-pane-id": id }, withheld.value.has(id) ? [] : [h(`div`, id)])));
    });
    const element = mount(Row);
    await settle();
    const column = (id: string): HTMLElement => element.querySelector<HTMLElement>(`[data-pane-id="${id}"]`)!;
    return {
        ids,
        column,
        drawn: () => element.textContent,
        stands: async (inView: boolean, ...columns: string[]): Promise<void> => {
            report(columns.map((id) => ({ target: column(id), isIntersecting: inView })));
            await settle();
        },
    };
};

it(`draws a column scrolled out of the row empty until it nears view, never the focused one`, async () => {
    const { drawn, stands } = await split();
    expect(drawn()).toBe(`abc`);
    await stands(false, `a`, `c`);
    expect(drawn()).toBe(`bc`);
    await stands(true, `a`);
    expect(drawn()).toBe(`abc`);
});

it.each<[string, (column: HTMLElement) => void]>([
    [`worked in it`, (column) => void column.firstElementChild!.dispatchEvent(new Event(`pointerdown`, { bubbles: true }))],
    [
        `scrolled its transcript up from the newest row`,
        ({ firstElementChild: scroller }) => {
            Object.defineProperties(scroller, { scrollHeight: { value: 2000 }, clientHeight: { value: 500 }, scrollTop: { value: 600 } });
            scroller!.dispatchEvent(new Event(`scroll`));
        },
    ],
])(`keeps a column drawn once the reader %s, until it leaves the split`, async (_name, work) => {
    const { ids, column, drawn, stands } = await split();
    work(column(`b`));
    await settle();
    await stands(false, `a`, `b`);
    expect(drawn()).toBe(`bc`);

    ids.value = [`a`, `c`];
    await settle();
    ids.value = [`a`, `b`, `c`];
    await settle();
    await stands(false, `b`);
    expect(drawn()).toBe(`c`);
});
