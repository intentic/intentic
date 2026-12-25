import "@intentic/testing/dom";
import { computed, createApp, shallowRef } from "vue";
import type { LocalBrowserCut, LocalBrowserPlace } from "../../app/environments/localHost";
import { keptCuts, usePageStage } from "./usePageStage";

const cut = (x: number, y: number, width: number, height: number): LocalBrowserCut => ({ x, y, width, height, round: 8 });

it(`says at once only the parts that were cut out before and still are`, () => {
    // One that came is not drawn yet; one that went is given back.
    expect(keptCuts([], [cut(0, 0, 10, 10)])).toEqual([]);
    expect(keptCuts([cut(0, 0, 10, 10)], [])).toEqual([]);
    expect(keptCuts([cut(0, 0, 10, 10)], [cut(0, 0, 10, 10)])).toEqual([cut(0, 0, 10, 10)]);
});

it(`gives back what a surface left as it moved, and waits with what it moved onto`, () => {
    expect(keptCuts([cut(0, 0, 100, 40)], [cut(0, 0, 100, 90)])).toEqual([cut(0, 0, 100, 40)]);
    expect(keptCuts([cut(0, 0, 100, 90)], [cut(20, 0, 100, 40)])).toEqual([cut(20, 0, 80, 40)]);
});

/** A page of the browser's with a web page laid over it, and what the app was told: where that is, or that it is away. */
const laidOver = (seesThrough = false) => {
    const box = (element: HTMLElement): HTMLElement => {
        element.getBoundingClientRect = () => new DOMRect(0, 0, 1000, 600);
        return element;
    };
    const still = document.createElement(`canvas`);
    still.hidden = true;
    const told: { readonly isLaid: boolean; readonly isStill: boolean }[] = [];
    let heard = (): void => {};
    const place = async (at: LocalBrowserPlace | undefined): Promise<void> => {
        told.push({ isLaid: at !== undefined, isStill: !still.hidden });
        heard();
    };
    const root = document.createElement(`div`);
    root.id = `app`;
    document.body.append(root);
    const app = createApp({
        setup: () => {
            const host = { place, picture: async () => new Blob([`page`]), seesThrough };
            usePageStage(
                host,
                shallowRef(box(document.createElement(`main`))),
                shallowRef(still),
                computed(() => true),
                computed(() => 1),
                () => {},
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
    return { app, told, next, dialog, mount: () => void app.mount(root) };
};

describe(`a dialog that takes the window`, () => {
    const drawing = globalThis.createImageBitmap;
    afterEach(() => {
        globalThis.createImageBitmap = drawing;
        document.body.replaceChildren();
        jest.restoreAllMocks();
    });

    it(`has the page's picture behind it before the page goes, and until it is back`, async () => {
        globalThis.createImageBitmap = async () => ({ width: 1000, height: 600, close: () => {} });
        const { app, told, next, dialog, mount } = laidOver();
        await next(mount);
        await next(() => document.body.append(dialog));
        await next(() => dialog.remove());
        expect(told).toEqual([
            { isLaid: true, isStill: false },
            { isLaid: false, isStill: true },
            { isLaid: true, isStill: true },
        ]);
        app.unmount();
    });

    it(`has the page itself behind it where this page is seen through`, async () => {
        const { app, told, next, dialog, mount } = laidOver(true);
        await next(mount);
        await next(() => document.body.append(dialog));
        await next(() => dialog.remove());
        expect(told).toEqual(Array.from({ length: 3 }, () => ({ isLaid: true, isStill: false })));
        app.unmount();
    });

    it(`is seen all the same where the picture will not be drawn, and that is said`, async () => {
        const warned = jest.spyOn(console, `warn`).mockImplementation(() => {});
        globalThis.createImageBitmap = async () => {
            throw new Error(`not a picture`);
        };
        const { app, told, next, dialog, mount } = laidOver();
        await next(mount);
        await next(() => document.body.append(dialog));
        expect(told.at(-1)).toEqual({ isLaid: false, isStill: false });
        expect(warned).toHaveBeenCalledTimes(1);
        app.unmount();
    });
});
