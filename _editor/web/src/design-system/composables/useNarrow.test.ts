// A pane's width, measured the moment its element arrives: the observer's first answer can land a frame after the first
// paint, and a phone drew that frame in the wide layout and then folded it, shifting everything under it.
import "@intentic/testing/dom";
import { useNarrow } from "@intentic/ui";
import { createApp, defineComponent, h, nextTick, ref } from "vue";

const mountAt = async (width: number) => {
    let narrow!: ReturnType<typeof useNarrow>;
    const drawn: boolean[] = [];
    let measures = 0;
    const app = createApp(
        defineComponent({
            setup() {
                const element = ref<HTMLElement | undefined>(undefined);
                narrow = useNarrow(element, 48);
                return () => {
                    drawn.push(narrow.value);
                    return h(`div`, {
                        ref: (el: unknown) => {
                            const box = el instanceof HTMLElement ? el : undefined;
                            if (box !== undefined) {
                                // SAFETY: useNarrow reads only `width` off the box it measures.
                                box.getBoundingClientRect = () => {
                                    measures += 1;
                                    return { width } as DOMRect;
                                };
                            }
                            element.value = box;
                        },
                    });
                };
            },
        }),
    );
    const host = document.createElement(`div`);
    document.body.append(host);
    app.mount(host);
    await nextTick();
    return { narrow, drawn, measures: () => measures, done: () => app.unmount() };
};

const inWindow = async (width: number, run: () => Promise<void>): Promise<void> => {
    const before = globalThis.innerWidth;
    Object.defineProperty(globalThis, `innerWidth`, { value: width, configurable: true, writable: true });
    try {
        await run();
    } finally {
        Object.defineProperty(globalThis, `innerWidth`, { value: before, configurable: true, writable: true });
    }
};

it(`draws narrow from the first render in a window under the line, without having the page laid out to learn it`, () =>
    inWindow(412, async () => {
        const pane = await mountAt(412);
        expect(pane.drawn).toEqual([true]);
        expect(pane.measures()).toBe(0);
        pane.done();
    }));

it(`measures the pane where the window has room for it`, () =>
    inWindow(1_400, async () => {
        const beside = await mountAt(500);
        expect(beside.narrow.value).toBe(true);
        beside.done();
        const whole = await mountAt(1_300);
        expect(whole.drawn).toEqual([false]);
        whole.done();
    }));

it(`folds on the next frame when the observer says the pane crossed the line, never inside the observer's callback`, async () => {
    // Folding inside the callback resized what was observed in the same frame, and the browser gave up on the rest of
    // the frame's notifications. The observer and the frame clock are the test's own, fired by hand.
    const observed: ResizeObserverCallback[] = [];
    const frames: FrameRequestCallback[] = [];
    const { ResizeObserver: realObserver, requestAnimationFrame: realFrame } = globalThis;
    globalThis.ResizeObserver = class {
        constructor(callback: ResizeObserverCallback) {
            observed.push(callback);
        }
        observe(): void {}
        unobserve(): void {}
        disconnect(): void {}
    };
    globalThis.requestAnimationFrame = (callback) => frames.push(callback);
    try {
        const pane = await mountAt(1_400);
        const [report] = observed;
        // SAFETY: useNarrow reads only `contentRect.width` off an entry, and nothing off the observer it is handed.
        const resize = (width: number): void => report?.([{ contentRect: { width } } as ResizeObserverEntry], {} as ResizeObserver);

        resize(412);
        expect(pane.narrow.value).toBe(false);
        expect(frames).toHaveLength(1);
        frames[0]?.(0);
        expect(pane.narrow.value).toBe(true);

        // A size that leaves the answer as it was asks for no frame at all.
        resize(500);
        expect(frames).toHaveLength(1);
        pane.done();
    } finally {
        globalThis.ResizeObserver = realObserver;
        globalThis.requestAnimationFrame = realFrame;
    }
});
