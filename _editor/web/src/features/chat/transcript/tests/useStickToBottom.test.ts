import "@intentic/testing/dom";
import { stubGlobal, unstubAllGlobals } from "@intentic/testing/bun";
import { createApp, h, nextTick, ref } from "vue";
import { useStickToBottom } from "../useStickToBottom";

// The follow rule: at the newest content unless the reader left it. Layout and ResizeObserver are stood in.

let unmount = (): void => {};
afterEach(() => {
    unmount();
    unstubAllGlobals();
    document.body.replaceChildren();
});

// A pane 400px tall over `height` px of content, following from its newest line.
const pane = async (height = 1000) => {
    let onResize = (): void => {};
    const disconnect = jest.fn();
    stubGlobal(
        `ResizeObserver`,
        class {
            constructor(callback: () => void) {
                onResize = callback;
            }
            observe(): void {}
            unobserve(): void {}
            disconnect = disconnect;
        },
    );
    const refs = { scroller: ref<HTMLElement | null>(null), content: ref<HTMLElement | null>(null) };
    let stick!: ReturnType<typeof useStickToBottom>;
    const app = createApp({
        setup() {
            stick = useStickToBottom(refs.scroller, refs.content);
            return () => h(`div`, { ref: refs.scroller }, [h(`div`, { ref: refs.content })]);
        },
    });
    const host = document.createElement(`div`);
    document.body.append(host);
    app.mount(host);
    unmount = () => app.unmount();
    const element = refs.scroller.value!;
    let top = 0;
    const clamp = (value: number): number => Math.max(0, Math.min(value, height - 400));
    Object.defineProperties(element, {
        scrollHeight: { get: () => height },
        clientHeight: { get: () => 400 },
        scrollTop: {
            get: () => top,
            set: (value: number) => {
                top = clamp(value);
            },
        },
    });
    await nextTick();
    stick.pin();
    const scrollTo = (to: number): void => {
        element.scrollTop = to;
        element.dispatchEvent(new Event(`scroll`));
    };
    return {
        ...stick,
        element,
        disconnect,
        scrollTo,
        at: () => [element.scrollTop, stick.parked.value],
        // The content takes another height under the reader; `reported`, the observer says so.
        resize: (to: number, reported = true): void => {
            height = to;
            top = clamp(top);
            if (reported) {
                onResize();
            }
        },
        touch: (type: string, ...ys: number[]): void => {
            const event = new Event(type);
            Object.defineProperty(event, `touches`, { value: ys.map((clientY) => ({ clientY })) });
            element.dispatchEvent(event);
        },
        // A row drawn `offset` from the content's top.
        row: (offset: number): HTMLElement => {
            const row = document.createElement(`button`);
            element.append(row);
            row.getBoundingClientRect = () => new DOMRect(0, offset - top, 0, 0);
            return row;
        },
    };
};

it(`follows growth at the bottom, leaves a reader who scrolled up alone, and follows again once they return`, async () => {
    const { at, resize, scrollTo, pin, follow } = await pane();
    resize(1400);
    expect(at()).toEqual([1000, true]);
    scrollTo(300);
    resize(1800);
    expect(at()).toEqual([300, false]);
    scrollTo(1400);
    resize(2200);
    expect(at()).toEqual([1800, true]);

    // Growth the observer coalesced past, told by the panel instead.
    resize(2300, false);
    follow();
    expect(at()).toEqual([1900, true]);
    scrollTo(0);
    pin();
    expect(at()).toEqual([1900, true]);
});

// A soft wheel notch lands within the distance that counts as parked: the next token must not drag the reader back.
it(`leaves a reader who scrolled up only a little alone`, async () => {
    const { at, resize, scrollTo } = await pane();
    scrollTo(560);
    resize(1010);
    expect(at()).toEqual([560, false]);
});

it(`stays parked when the content shrinks under it, which the browser reports as a scroll up`, async () => {
    const { at, resize, scrollTo, element } = await pane();
    resize(800, false);
    scrollTo(element.scrollTop);
    resize(1200);
    expect(at()).toEqual([800, true]);
});

it(`leaves a reader who wheeled or dragged up while the content was reshaped`, async () => {
    const wheeled = await pane();
    wheeled.element.dispatchEvent(new WheelEvent(`wheel`, { deltaY: -30 }));
    wheeled.resize(1020, false);
    wheeled.scrollTo(570);
    wheeled.resize(1020);
    expect(wheeled.at()).toEqual([570, false]);
    unmount();

    const dragged = await pane();
    dragged.touch(`touchstart`, 300);
    for (let step = 1; step <= 5; step += 1) {
        dragged.resize(1000 + step * 50, false);
        dragged.touch(`touchmove`, 300 + step * 20);
        dragged.scrollTo(600 - step * 20);
        dragged.resize(1000 + step * 50);
    }
    dragged.touch(`touchend`);
    expect(dragged.at()).toEqual([500, false]);
});

it(`pins nothing under a finger, and catches up once it lifts`, async () => {
    const { at, resize, touch } = await pane();
    touch(`touchstart`, 300);
    resize(1200);
    expect(at()).toEqual([600, true]);
    touch(`touchend`);
    expect(at()).toEqual([800, true]);
});

// A fold opening grows the content exactly as a streamed message does; only the press can say which it was.
it(`keeps a fold the reader opened where it stood, and follows on after one they shut at the bottom`, async () => {
    const { at, resize, hold, row } = await pane();
    const header = row(900);
    hold(header, () => resize(1600, false));
    await nextTick();
    resize(1700);
    expect(header.getBoundingClientRect().top).toBe(300);
    expect(at()).toEqual([600, false]);

    const shut = await pane(1400);
    shut.hold(shut.row(1100), () => shut.resize(1000, false));
    await nextTick();
    shut.resize(1100);
    expect(shut.at()).toEqual([700, true]);
});

it(`lets go of the scroller when the panel unmounts`, async () => {
    const add = jest.spyOn(HTMLElement.prototype, `addEventListener`);
    const { disconnect } = await pane();
    const signals = add.mock.calls.map(([, , options]) => (options instanceof Object ? options.signal : undefined));
    add.mockRestore();
    unmount();
    expect(disconnect).toHaveBeenCalledTimes(1);
    expect(signals.length).toBeGreaterThan(0);
    expect(signals.every((signal) => signal?.aborted === true)).toBe(true);
});
