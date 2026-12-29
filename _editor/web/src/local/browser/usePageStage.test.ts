import "@intentic/testing/dom";
import { computed, createApp, shallowRef } from "vue";
import type { LocalBrowserCut, LocalBrowserHost } from "../../app/environments/localHost";
import { keptCuts, type StagePane, usePageStage } from "./usePageStage";

const cut = (x: number, y: number, width: number, height: number): LocalBrowserCut => ({ x, y, width, height, round: 8 });

const [LOW, TALL] = [cut(0, 0, 100, 40), cut(0, 0, 100, 90)];

// What a surface left is given back at once; what it moved onto waits until it is drawn.
it.each<[string, LocalBrowserCut[], LocalBrowserCut[], LocalBrowserCut[]]>([
    [`one that came`, [], [LOW], []],
    [`one that went`, [LOW], [], []],
    [`one that stayed`, [LOW], [LOW], [LOW]],
    [`one that grew`, [LOW], [TALL], [LOW]],
    [`one that moved and shrank`, [TALL], [cut(20, 0, 100, 40)], [cut(20, 0, 80, 40)]],
])(`says at once only what was cut out before and still is, of %s`, (_which, before, now, kept) => {
    expect(keptCuts(before, now)).toEqual(kept);
});

/** A page of the browser's with tabs laid over it, and what the app was told: which are, and which this page has instead; and
 *  which it has drawn a picture of by then. */
const laidOver = (first: readonly StagePane[], { seesThrough = false } = {}) => {
    const box = (element: HTMLElement): HTMLElement => {
        element.getBoundingClientRect = () => new DOMRect(0, 0, 1000, 600);
        return element;
    };
    const panes = shallowRef(first);
    const bar = shallowRef({ bar: 40, folded: false });
    const stills = new Map([1, 2].map((id) => [id, Object.assign(document.createElement(`canvas`), { hidden: true })]));
    const stillUp = (): readonly number[] => [...stills].flatMap(([id, canvas]) => (canvas.hidden ? [] : [id]));
    const told: string[] = [];
    const bars: unknown[] = [];
    let heard = (): void => {};
    let answers: Promise<void> | undefined;
    const place: LocalBrowserHost[`place`] = async (at, cuts, tabs, own, rows) => {
        const laid = at === undefined ? [] : tabs.filter((id) => !own.includes(id));
        bars.push([at?.bar, at?.folded]);
        told.push(
            `laid ${laid.join(`,`)} own ${own.join(`,`)} still ${stillUp().join(`,`)} cuts ${cuts.length}${rows.map(([id, high]) => ` row ${id}:${high}`).join(``)}`,
        );
        heard();
        await answers;
    };
    // The app answers nothing it is told from here on, until what this gives is called.
    const holdUp = (): (() => void) => {
        const { promise, resolve } = Promise.withResolvers<void>();
        answers = promise;
        return () => {
            answers = undefined;
            resolve();
        };
    };
    const root = document.createElement(`div`);
    root.id = `app`;
    document.body.append(root);
    const app = createApp({
        setup: () => {
            const host = { place, picture: async (id: number) => new Blob([`page ${id}`]), seesThrough };
            usePageStage(
                host,
                shallowRef(box(document.createElement(`main`))),
                computed(() => panes.value),
                (id) => stills.get(id),
                () => 36,
                () => {},
                () => bar.value,
            );
            return () => null;
        },
    });
    const next = (act: () => void): Promise<void> =>
        new Promise((resolve) => {
            heard = resolve;
            act();
        });
    const dialog = box(document.createElement(`div`));
    const menu = document.createElement(`div`);
    menu.getBoundingClientRect = () => new DOMRect(700, 0, 200, 300);
    return { app, told, bars, next, dialog, menu, panes, bar, holdUp, stills, stillUp, mount: () => void app.mount(root) };
};
const page = (id: number): StagePane => ({ id, drawn: false, program: false, row: false });
const drawing = globalThis.createImageBitmap;
beforeEach(() => {
    globalThis.createImageBitmap = async () => ({ width: 1000, height: 600, close: () => {} });
});
afterEach(() => {
    globalThis.createImageBitmap = drawing;
    document.body.replaceChildren();
    jest.useRealTimers();
    jest.restoreAllMocks();
});

describe(`a dialog that takes the window`, () => {
    it(`has the pages' pictures behind it before they go, and until they are back`, async () => {
        const { app, told, next, dialog, mount } = laidOver([page(1), page(2)]);
        await next(mount);
        await next(() => document.body.append(dialog));
        await next(() => dialog.remove());
        expect(told).toEqual([`laid 1,2 own  still  cuts 0`, `laid  own 1,2 still 1,2 cuts 0`, `laid 1,2 own  still 1,2 cuts 0`]);
        app.unmount();
    });

    it(`is seen all the same where the picture will not be drawn, and that is said`, async () => {
        const warned = jest.spyOn(console, `warn`).mockImplementation(() => {});
        globalThis.createImageBitmap = async () => {
            throw new Error(`not a picture`);
        };
        const { app, told, next, dialog, mount } = laidOver([page(1)]);
        await next(mount);
        await next(() => document.body.append(dialog));
        expect(told.at(-1)).toBe(`laid  own 1 still  cuts 0`);
        expect(warned).toHaveBeenCalledTimes(1);
        app.unmount();
    });
});

it(`has a picture of a program's window under whatever hangs over it, and the page beside it laid all the while`, async () => {
    const { app, told, next, menu, mount } = laidOver([page(1), { id: 2, drawn: false, program: true, row: false }], { seesThrough: true });
    await next(mount);
    await next(() => document.body.append(menu));
    // The page has the menu over it at once; the window goes once its picture is there.
    await next(() => {});
    await next(() => menu.remove());
    expect(told).toEqual([
        `laid 1,2 own  still  cuts 0`,
        `laid 1,2 own  still  cuts 1`,
        `laid 1 own 2 still 2 cuts 1`,
        `laid 1,2 own  still 2 cuts 0`,
    ]);
    app.unmount();
});

it(`puts that picture away where this page draws something there, or another tab is, and has one again when asked`, async () => {
    const program: StagePane = { id: 2, drawn: false, program: true, row: false };
    const { app, next, menu, panes, mount, stillUp } = laidOver([program], { seesThrough: true });
    await next(mount);
    jest.useFakeTimers();
    const settled = async (act: () => void): Promise<readonly number[]> => {
        act();
        await jest.advanceTimersByTimeAsync(400);
        return stillUp();
    };
    expect(await settled(() => document.body.append(menu))).toEqual([2]);
    // Its window closed, and what says so is drawn there.
    expect(await settled(() => (panes.value = [{ ...program, drawn: true }]))).toEqual([]);
    expect(await settled(() => (panes.value = [program]))).toEqual([2]);
    expect(await settled(() => (panes.value = [page(1)]))).toEqual([]);
    app.unmount();
});

it(`has a window's picture as large as the window and where that is, and a page's over all its place`, async () => {
    globalThis.createImageBitmap = async () => ({ width: 401, height: 230, close: () => {} });
    const { app, next, dialog, mount, stills } = laidOver([page(1), { id: 2, drawn: false, program: true, row: false }]);
    await next(mount);
    await next(() => document.body.append(dialog));
    const at = (id: number): readonly unknown[] => {
        const { width, height, style } = stills.get(id) ?? document.createElement(`canvas`);
        return [width, height, style.left, style.top];
    };
    expect(at(1)).toEqual([401, 230, ``, ``]);
    expect(at(2)).toEqual([401, 230, `max(0px, round(down, 50% - 200.5px, 1px))`, `max(0px, round(down, 50% - 115px, 1px))`]);
    app.unmount();
});

it(`draws a new tab there before the page that was goes`, async () => {
    const { app, told, next, panes, mount } = laidOver([page(1)]);
    await next(mount);
    await next(() => (panes.value = [page(1), { id: 2, drawn: true, program: false, row: false }]));
    await next(() => {});
    expect(told).toEqual([`laid 1 own  still  cuts 0`, `laid 1,2 own  still  cuts 0`, `laid 1 own 2 still  cuts 0`]);
    app.unmount();
});

it(`keeps a row over one page and makes room for it once it is drawn, and none where it draws the page itself`, async () => {
    const { app, told, next, panes, mount } = laidOver([page(1), page(2)]);
    await next(mount);
    await next(() => (panes.value = [page(1), { ...page(2), row: true }]));
    await next(() => (panes.value = [{ ...page(1), drawn: true, row: true }, page(2)]));
    await next(() => {});
    expect(told).toEqual([
        `laid 1,2 own  still  cuts 0`,
        `laid 1,2 own  still  cuts 0 row 2:36`,
        `laid 1,2 own  still  cuts 0`,
        `laid 2 own 1 still  cuts 0`,
    ]);
    app.unmount();
});

// Out in a row over an app and then kept there, it leaves the page where that was.
it(`says that the bar is another, though what it leaves is as large`, async () => {
    const { app, bars, next, bar, mount } = laidOver([page(1)]);
    bar.value = { bar: 0, folded: true };
    await next(mount);
    await next(() => (bar.value = { bar: 40, folded: false }));
    app.unmount();
    expect(bars.slice(0, 2)).toEqual([
        [0, true],
        [40, false],
    ]);
});

// A tooltip gone with the press that ended it: said while the app was still at the hole for it, the page's return was heard
// first, and the hole stayed over whatever the press had opened (2026-12-28).
it(`tells the app of a place only once it is done with the one before`, async () => {
    const { app, told, next, menu, mount, holdUp } = laidOver([page(1)], { seesThrough: true });
    await next(mount);
    const release = holdUp();
    await next(() => document.body.append(menu));
    menu.remove();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(told).toEqual([`laid 1 own  still  cuts 0`, `laid 1 own  still  cuts 1`]);
    await next(release);
    expect(told.at(-1)).toBe(`laid 1 own  still  cuts 0`);
    app.unmount();
});
