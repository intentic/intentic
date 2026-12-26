import "@intentic/testing/dom";
import { computed, createApp, shallowRef } from "vue";
import type { LocalBrowserCut, LocalBrowserPlace } from "../../app/environments/localHost";
import { keptCuts, usePageStage } from "./usePageStage";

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

/** A page of the browser's with a web page laid over it, and what the app was told: where that is, or that it is away. */
const laidOver = () => {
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
            const host = { place, picture: async () => new Blob([`page`]) };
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
