import "@intentic/testing/dom";
import { type App, createApp, defineComponent, h, nextTick, ref } from "vue";
import { useCapacityFold } from "./capacityFold";

// Pins how Usage left grows by the row of the chat beside it: from its foot, by its height, saying where it will stop so
// the cards above can make room in the same move; the rows that stay slide from where they stood and one that leaves
// fades there. In the chat's own rail, which hangs from its top edge, it moves nothing.

const ROW = 40;

interface Played {
    readonly el: string | null;
    readonly keyframes: Keyframe[];
    readonly finish: () => void;
}

describe(`Usage left by its rows`, () => {
    const played: Played[] = [];
    let app: App | undefined;
    // Which edge of the panel stands still, `EDGE` down the window.
    const EDGE = 1_000;
    let footStands = true;

    beforeEach(() => {
        played.length = 0;
        footStands = true;
        Object.defineProperty(Element.prototype, `animate`, {
            configurable: true,
            value(this: Element, keyframes: Keyframe[]): Animation {
                let finish = (): void => {};
                const finished = new Promise<void>((resolve) => {
                    finish = resolve;
                });
                played.push({ el: this.getAttribute(`aria-label`), keyframes, finish: () => finish() });
                return { finished, cancel: () => {} } as unknown as Animation;
            },
        });
        const rowsIn = (el: Element): Element[] => [...el.querySelectorAll(`[data-column] > [data-reveal]`)];
        const heightOf = (el: Element): number => (el.matches(`[data-reveal]`) ? ROW : rowsIn(el.closest(`section`)!).length * ROW);
        jest.spyOn(HTMLElement.prototype, `offsetHeight`, `get`).mockImplementation(function (this: HTMLElement) {
            return heightOf(this);
        });
        jest.spyOn(Element.prototype, `getBoundingClientRect`).mockImplementation(function (this: Element) {
            const panel = this.closest(`section`)!;
            const top = (footStands ? EDGE - heightOf(panel) : EDGE) + (this.matches(`[data-reveal]`) ? rowsIn(panel).indexOf(this) * ROW : 0);
            const height = heightOf(this);
            return { left: 10, top, right: 110, bottom: top + height, width: 100, height, x: 10, y: top, toJSON: () => ({}) };
        });
    });
    afterEach(() => {
        app?.unmount();
        app = undefined;
        Reflect.deleteProperty(Element.prototype, `animate`);
        jest.restoreAllMocks();
        document.body.innerHTML = ``;
    });

    const mount = (first: string[]) => {
        const rows = ref(first);
        const whole = ref(true);
        const Panel = defineComponent({
            setup() {
                const panel = ref<HTMLElement>();
                const column = ref<HTMLElement>();
                useCapacityFold({ panel, column, rows: () => rows.value.join(`,`) });
                return () =>
                    h(`section`, { ref: panel, "aria-label": `panel` }, [
                        whole.value
                            ? h(`div`, { key: `whole` }, [
                                  h(
                                      `div`,
                                      { ref: column, "data-column": `` },
                                      rows.value.map((row) => h(`div`, { key: row, "data-reveal": ``, "aria-label": row })),
                                  ),
                              ])
                            : h(`div`, { key: `folded` }),
                    ]);
            },
        });
        const host = document.createElement(`div`);
        document.body.append(host);
        app = createApp(Panel);
        app.mount(host);
        return { rows, whole, panel: host.querySelector<HTMLElement>(`section`)! };
    };
    const moves = () => played.map(({ el, keyframes }) => ({ el, from: keyframes[0] }));
    const flush = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

    it(`grows from its foot for a row that arrives, the rows above it sliding up with its edge`, async () => {
        const { rows, panel } = mount([`max`, `cursor`]);
        rows.value = [`max`, `pro`, `cursor`];
        await nextTick();

        expect(moves()).toEqual([
            { el: `max`, from: { translate: `0 ${ROW}px` } },
            { el: `panel`, from: { height: `${2 * ROW}px` } },
        ]);
        expect(panel.getAttribute(`data-folds-to`)).toBe(`${3 * ROW}`);
        const view = panel.firstElementChild as HTMLElement;
        expect([panel.style.overflow, view.style.position]).toEqual([`clip`, `absolute`]);

        played.at(-1)!.finish();
        await flush();
        expect([panel.hasAttribute(`data-folds-to`), panel.style.overflow, view.style.position]).toEqual([false, ``, ``]);
    });

    it(`shrinks for a row that leaves, which fades where it stood and is gone with the move`, async () => {
        const { rows, panel } = mount([`max`, `pro`]);
        rows.value = [`max`];
        await nextTick();

        expect(moves()).toEqual([
            { el: `max`, from: { translate: `0 -${ROW}px` } },
            { el: `pro`, from: { opacity: 0 } },
            { el: `panel`, from: { height: `${2 * ROW}px` } },
        ]);
        const gone = panel.querySelector<HTMLElement>(`[aria-label="pro"]`)!;
        expect([gone.getAttribute(`aria-hidden`), gone.inert, gone.style.position, gone.style.bottom]).toEqual([`true`, true, `absolute`, `0px`]);

        played.at(-1)!.finish();
        await flush();
        expect(panel.querySelector(`[aria-label="pro"]`)).toBeNull();
    });

    it(`moves nothing where it hangs from its top edge`, async () => {
        footStands = false;
        const { rows, panel } = mount([`max`]);
        rows.value = [`max`, `pro`];
        await nextTick();
        expect([played, panel.hasAttribute(`data-folds-to`)]).toEqual([[], false]);
    });

    it(`takes another chat's rows while it is folded away`, async () => {
        const { rows, whole } = mount([`max`]);
        whole.value = false;
        await nextTick();
        rows.value = [`max`, `pro`];
        await nextTick();
        expect(played).toEqual([]);
    });
});
