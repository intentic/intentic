// Pins which columns of a split are let go while they stand scrolled out of the row: one never worked in is drawn empty
// and comes back as it nears view, and one the reader worked in or is focused on stays drawn. jsdom lays nothing out, so
// where each column stands is said through the observer the composable creates; the row is drawn the way ChatPanel draws
// its columns (`data-pane-id` on each, an empty stand-in for a withheld one).
import "@intentic/testing/dom";
import { type App, createApp, defineComponent, h, nextTick, ref } from "vue";
import { useOffscreenPanes, withheldPanes } from "./offscreenPanes";

interface Observed {
    readonly root: Element | Document | null | undefined;
    readonly report: (entries: readonly { target: Element; isIntersecting: boolean }[]) => void;
    live: boolean;
}
const observers: Observed[] = [];
class RecordingObserver {
    private readonly entry: Observed;
    constructor(callback: (entries: unknown[], observer: unknown) => void, options?: IntersectionObserverInit) {
        this.entry = { root: options?.root, report: (entries) => callback([...entries], this), live: true };
        observers.push(this.entry);
    }
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {
        this.entry.live = false;
    }
    takeRecords(): unknown[] {
        return [];
    }
}
const nativeObserver = globalThis.IntersectionObserver;
beforeAll(() => {
    Object.defineProperty(globalThis, `IntersectionObserver`, { value: RecordingObserver, configurable: true, writable: true });
});
afterAll(() => {
    if (nativeObserver === undefined) {
        Reflect.deleteProperty(globalThis, `IntersectionObserver`);
    } else {
        Object.defineProperty(globalThis, `IntersectionObserver`, { value: nativeObserver, configurable: true, writable: true });
    }
});

const ids = ref<string[]>([]);
const focused = ref<string>();
let app: App | undefined;

const Row = defineComponent(() => {
    const row = ref<HTMLElement>();
    const withheld = useOffscreenPanes({ row, columns: () => ids.value, focused: () => focused.value, margin: () => 352 });
    return () =>
        h(
            `div`,
            { ref: row, class: `row` },
            ids.value.map((id) =>
                withheld.value.has(id)
                    ? h(`div`, { key: id, "data-pane-id": id })
                    : h(`div`, { key: id, "data-pane-id": id }, [h(`div`, { class: `scroller` }, `shows-${id}`)]),
            ),
        );
});

const settle = async (): Promise<void> => {
    for (let tick = 0; tick < 4; tick += 1) {
        await nextTick();
    }
};

const mount = async (columns: string[], focus: string): Promise<void> => {
    ids.value = columns;
    focused.value = focus;
    const el = document.createElement(`div`);
    document.body.appendChild(el);
    app = createApp(Row);
    app.mount(el);
    await settle();
};

const row = (): HTMLElement => {
    const found = document.querySelector<HTMLElement>(`.row`);
    if (found === null) {
        throw new Error(`no row`);
    }
    return found;
};
const column = (id: string): HTMLElement => {
    const found = row().querySelector<HTMLElement>(`:scope > [data-pane-id="${id}"]`);
    if (found === null) {
        throw new Error(`no column for ${id}`);
    }
    return found;
};
const columns = (): string[] =>
    [...row().querySelectorAll<HTMLElement>(`:scope > [data-pane-id]`)].map((pane) => (pane.childElementCount === 0 ? `<empty>` : (pane.textContent ?? ``)));
// The row's observer reporting where columns stand now.
const stands = async (where: Record<string, boolean>): Promise<void> => {
    const observer = observers.findLast((candidate) => candidate.live && candidate.root === row());
    if (observer === undefined) {
        throw new Error(`the row is not observed`);
    }
    observer.report(Object.entries(where).map(([id, inView]) => ({ target: column(id), isIntersecting: inView })));
    await settle();
};

beforeEach(() => {
    observers.length = 0;
});
afterEach(() => {
    app?.unmount();
    app = undefined;
    document.body.innerHTML = ``;
});

it(`lets go only of columns away from view that were never worked in and are not focused`, () => {
    expect([...withheldPanes([`a`, `b`, `c`, `d`], new Set([`a`, `b`, `d`]), new Set([`b`]), `d`)]).toEqual([`a`]);
    expect([...withheldPanes([`a`], new Set(), new Set(), undefined)]).toEqual([]);
});

it(`draws a column scrolled out of the row empty, and draws it again as it nears view`, async () => {
    await mount([`a`, `b`, `c`], `c`);
    expect(columns()).toEqual([`shows-a`, `shows-b`, `shows-c`]);

    await stands({ a: false });
    expect(columns()).toEqual([`<empty>`, `shows-b`, `shows-c`]);

    await stands({ a: true });
    expect(columns()).toEqual([`shows-a`, `shows-b`, `shows-c`]);
});

it(`keeps a column drawn once the reader worked in it`, async () => {
    await mount([`a`, `b`, `c`], `c`);

    column(`b`).querySelector(`.scroller`)?.dispatchEvent(new Event(`pointerdown`, { bubbles: true }));
    await settle();
    await stands({ a: false, b: false });

    expect(columns()).toEqual([`<empty>`, `shows-b`, `shows-c`]);
});

it(`keeps a column drawn once its transcript was scrolled up from the newest row`, async () => {
    await mount([`a`, `b`, `c`], `c`);
    const scroller = column(`b`).querySelector<HTMLElement>(`.scroller`);
    if (scroller === null) {
        throw new Error(`no scroller`);
    }
    Object.defineProperties(scroller, { scrollHeight: { value: 2000 }, clientHeight: { value: 500 }, scrollTop: { value: 600 } });

    scroller.dispatchEvent(new Event(`scroll`));
    await settle();
    await stands({ a: false, b: false });

    expect(columns()).toEqual([`<empty>`, `shows-b`, `shows-c`]);
});

it(`keeps the focused column drawn wherever it stands`, async () => {
    await mount([`a`, `b`, `c`], `c`);

    await stands({ c: false });

    expect(columns()).toEqual([`shows-a`, `shows-b`, `shows-c`]);
});

it(`forgets a column that leaves the split, so it comes back as a fresh one`, async () => {
    await mount([`a`, `b`, `c`], `c`);
    column(`a`).dispatchEvent(new Event(`pointerdown`, { bubbles: true }));
    ids.value = [`b`, `c`];
    await settle();
    ids.value = [`a`, `b`, `c`];
    await settle();

    await stands({ a: false });

    expect(columns()).toEqual([`<empty>`, `shows-b`, `shows-c`]);
});
