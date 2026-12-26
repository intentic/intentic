import "@intentic/testing/dom";
import { useUniformRows } from "@intentic/ui";
import { waitFor } from "@intentic/testing/bun";
import { type App, createApp, defineComponent, h, nextTick, ref } from "vue";

// A dense list of thousands draws the rows in sight and no more, in a list that may only appear once its rows are read.

const ROW = 20;
const VIEW = 100;

let app: App | undefined;
afterEach(() => {
    app?.unmount();
    app = undefined;
    document.body.innerHTML = ``;
    jest.restoreAllMocks();
});

const mount = () => {
    // This DOM lays nothing out: a scroller is VIEW tall, a row ROW, and everything else has no height.
    jest.spyOn(HTMLElement.prototype, `clientHeight`, `get`).mockImplementation(() => VIEW);
    jest.spyOn(HTMLElement.prototype, `getBoundingClientRect`).mockImplementation(function (this: HTMLElement) {
        return new DOMRect(0, 0, 0, this.tagName === `LI` ? ROW : 0);
    });
    const count = ref(0);
    let list!: ReturnType<typeof useUniformRows>;
    const Host = defineComponent(() => {
        const scroller = ref<HTMLElement>();
        const rows = ref<HTMLElement>();
        list = useUniformRows(scroller, rows, () => count.value, 50);
        return () =>
            count.value === 0
                ? h(`p`, `reading`)
                : h(`div`, { ref: scroller, class: `scroller`, onScroll: list.onScroll }, [
                      h(
                          `ul`,
                          { ref: rows, style: list.holder.value },
                          Array.from({ length: list.last.value - list.first.value }, (_, at) =>
                              h(`li`, { key: list.first.value + at }, `${list.first.value + at}`),
                          ),
                      ),
                  ]);
    });
    app = createApp(Host);
    app.mount(document.body.appendChild(document.createElement(`div`)));
    return { count, list: () => list };
};

const drawn = (): number[] => [...document.querySelectorAll(`li`)].map((row) => Number(row.textContent));
const holder = (): HTMLElement => document.querySelector(`ul`)!;

it(`draws the rows in sight of a list that appeared after its host, at the height the first one has`, async () => {
    const { count } = mount();
    count.value = 5000;
    await waitFor(() => holder().style.height === `${5000 * ROW}px`);
    await nextTick();
    expect(drawn()[0]).toBe(0);
    expect(drawn().length).toBeGreaterThanOrEqual(VIEW / ROW);
    expect(drawn().length).toBeLessThan(30);
});

it(`brings a row far down into the DOM, held where it stands in the whole list`, async () => {
    const { count, list } = mount();
    count.value = 5000;
    await waitFor(() => holder().style.height === `${5000 * ROW}px`);
    await list().show(3000);
    expect(drawn()).toContain(3000);
    expect(holder().style.paddingTop).toBe(`${drawn()[0]! * ROW}px`);
    list().toTop();
    await nextTick();
    expect(drawn()[0]).toBe(0);
    expect(document.querySelector(`.scroller`)!.scrollTop).toBe(0);
});

// A file opened over a phone's folder takes the list off the page, and Vue leaves null in its refs: watched as an element,
// that ended the whole page.
it(`lets a list leave the page and draws it again when it is back`, async () => {
    const watched: unknown[] = [];
    const before = globalThis.ResizeObserver;
    globalThis.ResizeObserver = class {
        observe = (target: unknown): void => void watched.push(target);
        unobserve = (): void => undefined;
        disconnect = (): void => undefined;
    };
    try {
        const { count } = mount();
        count.value = 5000;
        await waitFor(() => holder().style.height === `${5000 * ROW}px`);
        count.value = 0;
        await nextTick();
        expect(document.querySelector(`ul`)).toBeNull();
        count.value = 5000;
        await waitFor(() => drawn().length >= VIEW / ROW);
        expect(watched.filter((target) => !(target instanceof Element))).toEqual([]);
    } finally {
        globalThis.ResizeObserver = before;
    }
});
