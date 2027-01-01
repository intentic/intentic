import "@intentic/testing/dom";
import { computed, createApp, shallowRef } from "vue";
import type { LocalBrowserCut, LocalBrowserHost, LocalBrowserRoomPlace } from "../../app/environments/localHost";
import type { RoomFrame } from "./desk/roomFrame";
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
    const room = shallowRef<RoomFrame>();
    const rooms: (LocalBrowserRoomPlace | undefined)[] = [];
    const canvasOf = (): HTMLCanvasElement => Object.assign(document.createElement(`canvas`), { hidden: true });
    const stills = new Map([1, 2].map((id) => [id, canvasOf()]));
    const stillUp = (): readonly number[] => [...stills].flatMap(([id, canvas]) => (canvas.hidden ? [] : [id]));
    const told: string[] = [];
    const bars: unknown[] = [];
    let heard = (): void => {};
    let answers: Promise<void> | undefined;
    // What it was last said to be under, and what the dialogs were last asked for under.
    const under: { place?: unknown; dialogs?: unknown } = {};
    const place: LocalBrowserHost[`place`] = async (at, cuts, tabs, own, rows, hanging, roomAt) => {
        const laid = at === undefined ? [] : tabs.filter((id) => !own.includes(id));
        bars.push([at?.bar, at?.folded]);
        rooms.push(roomAt);
        under.place = hanging;
        told.push(
            `laid ${laid.join(`,`)} own ${own.join(`,`)} still ${stillUp().join(`,`)} cuts ${cuts.length}${rows.map(([id, high]) => ` row ${id}:${high}`).join(``)}`,
        );
        heard();
        await answers;
    };
    // The dialogs there are, as the app has them in one picture: none, until one is put here.
    const [dialogs, over] = [canvasOf(), [] as (Blob | undefined)[]];
    let asks = (): void => {};
    const pictures = { ready: Promise.resolve() };
    // The app answers nothing it is told from here on, until what this gives is called.
    const holdUp = (): (() => void) => {
        const { promise, resolve } = Promise.withResolvers<void>();
        answers = promise;
        return () => {
            answers = undefined;
            resolve();
        };
    };
    const main = box(document.createElement(`main`));
    const wider = (): void => {
        main.getBoundingClientRect = () => new DOMRect(0, 0, 1040, 600);
        window.dispatchEvent(new Event(`resize`));
    };
    const root = document.createElement(`div`);
    root.id = `app`;
    document.body.append(root);
    const app = createApp({
        setup: () => {
            const host = {
                place,
                picture: async (id: number) => {
                    await pictures.ready;
                    return new Blob([`page ${id}`]);
                },
                dialogs: async (own: readonly number[], hanging: readonly LocalBrowserCut[]) => {
                    under.dialogs = [own, hanging];
                    return over.at(-1);
                },
                onDialogs: (listener: () => void) => {
                    asks = listener;
                    return () => {};
                },
                seesThrough,
            };
            usePageStage(
                host,
                shallowRef(main),
                computed(() => panes.value),
                (id) => stills.get(id),
                shallowRef(dialogs),
                () => 36,
                () => {},
                () => bar.value,
                () => room.value,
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
    const dialogIs = (one: Blob | undefined): void => void over.push(one);
    /** The same, and the app says so: it is another than this page has a picture of. */
    const dialogOver = (one: Blob | undefined): void => {
        dialogIs(one);
        asks();
    };
    return { app, told, bars, room, rooms, box, next, dialog, menu, panes, bar, holdUp, stills, stillUp, dialogs, dialogIs, dialogOver, under, wider, pictures, mount: () => void app.mount(root) };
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

// It is where it was under what hangs, and is seen round that: a divider dragged by its keys moves it as ever.
it(`says where a program's window is now though something hangs over it, and waits with a page's picture`, async () => {
    const program: StagePane = { id: 2, drawn: false, program: true, row: false };
    const moved = async (pane: StagePane, seesThrough: boolean, hanging: (stage: ReturnType<typeof laidOver>) => HTMLElement): Promise<number> => {
        const stage = laidOver([pane], { seesThrough });
        await stage.next(stage.mount);
        document.body.append(hanging(stage));
        await new Promise((resolve) => setTimeout(resolve, 150));
        const before = stage.told.length;
        stage.wider();
        await new Promise((resolve) => setTimeout(resolve, 150));
        const said = stage.told.length - before;
        stage.app.unmount();
        document.body.replaceChildren();
        return said;
    };
    expect(await moved(program, true, ({ menu }) => menu)).toBe(1);
    expect(await moved(page(1), false, ({ dialog }) => dialog)).toBe(0);
});

it(`has a picture of a program's window under whatever hangs over it, and the page beside it laid all the while`, async () => {
    const { app, told, next, menu, mount } = laidOver([page(1), { id: 2, drawn: false, program: true, row: false }], { seesThrough: true });
    await next(mount);
    await next(() => document.body.append(menu));
    // The page has the menu over it at once; the window has its hole once its picture is there.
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

it(`draws a picture that came too late for what hangs there to wait for, and not where nothing hangs by then`, async () => {
    const { app, next, told, menu, mount, stillUp, pictures } = laidOver([{ id: 2, drawn: false, program: true, row: false }], {
        seesThrough: true,
    });
    await next(mount);
    jest.useFakeTimers();
    const late = async (meanwhile: () => void): Promise<readonly number[]> => {
        const { promise, resolve } = Promise.withResolvers<void>();
        pictures.ready = promise;
        document.body.append(menu);
        await jest.advanceTimersByTimeAsync(400);
        expect(told.at(-1)).toBe(`laid  own 2 still  cuts 0`);
        meanwhile();
        await jest.advanceTimersByTimeAsync(400);
        resolve();
        await jest.advanceTimersByTimeAsync(400);
        return stillUp();
    };
    expect(await late(() => menu.remove())).toEqual([]);
    expect(await late(() => {})).toEqual([2]);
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

describe(`the assistant's page`, () => {
    const newTab: StagePane = { id: 1, drawn: true, program: false, row: false };
    const WHOLE = { x: 0, y: 0, width: 1000, height: 600 };

    it(`has its place said with the desktop's, and is gone with it`, async () => {
        const { app, told, next, room, rooms, box, panes, mount } = laidOver([page(2)], { seesThrough: true });
        await next(mount);
        await next(() => {
            room.value = { element: box(document.createElement(`div`)), over: false };
            panes.value = [newTab];
        });
        expect([told.at(-1), rooms.at(-1)]).toEqual([`laid  own 1 still  cuts 0`, { ...WHOLE, over: false }]);
        await next(() => {
            room.value = undefined;
            panes.value = [page(2)];
        });
        expect([told.at(-1), rooms.at(-1)]).toEqual([`laid 2 own  still  cuts 0`, undefined]);
        app.unmount();
    });

    it(`has what hangs over the desktop cut out for it, where this page draws all else`, async () => {
        const { app, told, next, room, box, menu, mount } = laidOver([newTab], { seesThrough: true });
        room.value = { element: box(document.createElement(`div`)), over: false };
        await next(mount);
        await next(() => document.body.append(menu));
        expect(told.at(-1)).toBe(`laid  own 1 still  cuts 1`);
        app.unmount();
    });

    it(`comes over a page once what it stands on is drawn, and goes at once`, async () => {
        const { app, next, room, rooms, box, dialog, mount } = laidOver([page(2)], { seesThrough: true });
        await next(mount);
        const over = { element: box(document.createElement(`div`)), over: true };
        await next(() => {
            document.body.append(dialog);
            room.value = over;
        });
        expect(rooms.at(-1), `its plate is not on screen yet`).toBeUndefined();
        await next(() => {});
        expect(rooms.at(-1)).toEqual({ ...WHOLE, over: true });
        const before = rooms.length;
        await next(() => {
            dialog.remove();
            room.value = undefined;
        });
        expect(rooms.slice(before)).toEqual([undefined]);
        app.unmount();
    });
});

describe(`the dialogs over a program's window`, () => {
    const program = (id: number): StagePane => ({ id, drawn: false, program: true, row: false });
    const [one, two] = [new Blob([`a dialog`]), new Blob([`and another`])];
    const over = async (first: readonly StagePane[]) => {
        const stage = laidOver(first, { seesThrough: true });
        const read: Blob[] = [];
        globalThis.createImageBitmap = async (blob: ImageBitmapSource) => {
            read.push(blob as Blob);
            return { width: 1000, height: 600, close: () => {} };
        };
        await stage.next(stage.mount);
        jest.useFakeTimers();
        const settled = async (act: () => void): Promise<boolean> => {
            act();
            await jest.advanceTimersByTimeAsync(1000);
            return !stage.dialogs.hidden;
        };
        /** How often either was drawn. */
        const drawn = (): readonly number[] => [one, two].map((blob) => read.filter((it) => it === blob).length);
        return { ...stage, settled, drawn };
    };

    it(`are seen while something hangs there, one that comes up meanwhile too, and none once it is gone`, async () => {
        const { app, menu, settled, drawn, dialogOver } = await over([page(1), program(2)]);
        expect(await settled(() => document.body.append(menu))).toBe(false);
        // It may have drawn nothing yet as it came up, and is looked at once more.
        expect(await settled(() => dialogOver(one))).toBe(true);
        expect(drawn()).toEqual([2, 0]);
        expect(await settled(() => dialogOver(undefined))).toBe(false);
        expect(await settled(() => dialogOver(two))).toBe(true);
        expect(await settled(() => menu.remove())).toBe(false);
        app.unmount();
    });

    // One lies across two monitors, and its window's page is the other's.
    it(`are seen where nothing hangs too while the app has any for this page`, async () => {
        const { app, dialogs, settled, dialogOver } = await over([page(1)]);
        expect(await settled(() => dialogOver(one))).toBe(true);
        dialogOver(undefined);
        await jest.advanceTimersByTimeAsync(100);
        expect(dialogs.hidden, `it has a moment to be back itself`).toBe(false);
        await jest.advanceTimersByTimeAsync(300);
        expect(dialogs.hidden).toBe(true);
        app.unmount();
    });

    it(`are the app's to choose by what hangs over their windows, a tooltip aside`, async () => {
        const { app, menu, settled, under } = await over([program(2)]);
        const tip = document.createElement(`div`);
        tip.role = `tooltip`;
        tip.getBoundingClientRect = () => new DOMRect(10, 0, 90, 20);
        await settled(() => document.body.append(tip));
        expect(under).toEqual({ place: [] });
        await settled(() => document.body.append(menu));
        const hanging = [{ x: 700, y: 0, width: 200, height: 300, round: 0 }];
        expect(under).toEqual({ place: hanging, dialogs: [[2], hanging] });
        await settled(() => menu.remove());
        expect(under.place).toEqual([]);
        app.unmount();
    });

    it(`are there before the windows go and until they are back, and are drawn anew each time`, async () => {
        const { app, told, next, menu, dialogs, drawn, dialogIs } = await over([program(2)]);
        dialogIs(one);
        jest.useRealTimers();
        const seen: boolean[] = [];
        const heard = async (act: () => void): Promise<void> => {
            await next(act);
            seen.push(!dialogs.hidden);
        };
        await heard(() => document.body.append(menu));
        await heard(() => menu.remove());
        // Under another menu before the last picture is gone.
        await heard(() => document.body.append(menu));
        expect(told.slice(1)).toEqual([`laid  own 2 still 2 cuts 0`, `laid 2 own  still 2 cuts 0`, `laid  own 2 still 2 cuts 0`]);
        expect(seen).toEqual([true, true, true]);
        expect(drawn()).toEqual([2, 0]);
        await new Promise((resolve) => setTimeout(resolve, 300));
        expect(dialogs.hidden).toBe(false);
        app.unmount();
    });

    it(`go at once with the tab they are of`, async () => {
        const { app, menu, panes, dialogs, settled, dialogIs } = await over([program(2)]);
        dialogIs(one);
        expect(await settled(() => document.body.append(menu))).toBe(true);
        panes.value = [page(1)];
        await jest.advanceTimersByTimeAsync(150);
        expect(dialogs.hidden).toBe(true);
        expect(await settled(() => (panes.value = [program(2)]))).toBe(true);
        expect(await settled(() => (panes.value = []))).toBe(false);
        app.unmount();
    });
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
