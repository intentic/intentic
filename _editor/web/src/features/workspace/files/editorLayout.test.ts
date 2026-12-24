import "@intentic/testing/dom";
import { followHostSize, roomFor } from "./editorLayout";

// jsdom lays nothing out: the sizes a browser would answer are written on the elements.
const boxed = (parent: Element, width: number, height: number): HTMLElement => {
    const element = document.createElement(`div`);
    Object.defineProperty(element, `clientWidth`, { configurable: true, get: () => width });
    Object.defineProperty(element, `clientHeight`, { configurable: true, get: () => height });
    parent.append(element);
    return element;
};

let report: ((width: number, height: number) => void) | undefined;
const native = globalThis.ResizeObserver;
beforeEach(() => {
    globalThis.ResizeObserver = class {
        constructor(changed: ResizeObserverCallback) {
            // SAFETY: the code under test reads only an entry's content box.
            report = (width, height) => changed([{ contentRect: { width, height } } as ResizeObserverEntry], this);
        }
        observe(): void {}
        unobserve(): void {}
        disconnect(): void {}
    };
});
afterEach(() => {
    globalThis.ResizeObserver = native;
});

// A file whose read outlasted a glance is mounted under its placeholder, in a box with no size. The editor wrapped every
// line at a character there, so a search hit landed at the pane's edge or off it once the real width came.
it(`gives an editor made out of sight the pane it will fill, and never the nothing it is hidden in`, () => {
    const pane = boxed(document.body, 588, 860);
    const host = boxed(boxed(pane, 0, 0), 0, 0);
    expect(roomFor(host)).toEqual({ width: 588, height: 860 });

    const layout = jest.fn();
    followHostSize(host, { layout });
    report?.(0, 0);
    expect(layout.mock.calls).toEqual([[{ width: 588, height: 860 }]]);
    report?.(588, 826);
    expect(layout).toHaveBeenLastCalledWith({ width: 588, height: 826 });
});
