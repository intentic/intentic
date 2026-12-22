import { REST_ATTRIBUTE } from "@intentic/ui/motion";
import { createApp, defineComponent, h, nextTick, ref, withDirectives } from "vue";
import { vSelectionBlade } from "../selectionBlade";

// Pins the sweep where a browser cannot be asked (the test DOM animates nothing): that a selection starts one on the click
// without writing an image of its own, since Chromium keeps every image it has drawn, and that nothing is active between
// sweeps, since an animation holding one value still draws every frame.

interface Started {
    readonly frames: unknown;
    readonly timing: KeyframeAnimationOptions;
    readonly run: EventTarget & { cancel: ReturnType<typeof jest.fn> };
}

let started: Started[] = [];
const running = (): Started[] => started.filter(({ run }) => run.cancel.mock.calls.length === 0);

beforeEach(() => {
    started = [];
    Object.defineProperty(HTMLElement.prototype, `animate`, {
        configurable: true,
        value: (frames: unknown, timing: KeyframeAnimationOptions) => {
            const run = Object.assign(new EventTarget(), { cancel: jest.fn() });
            started.push({ frames, timing, run });
            return run;
        },
    });
});

afterEach(() => {
    Reflect.deleteProperty(HTMLElement.prototype, `animate`);
    document.documentElement.removeAttribute(REST_ATTRIBUTE);
});

const card = (selected = true) => {
    const on = ref(selected);
    const host = document.createElement(`div`);
    const app = createApp(defineComponent({ render: () => withDirectives(h(`div`, { class: on.value ? `session-card-on` : `` }), [[vSelectionBlade, on.value]]) }));
    app.mount(host);
    return { on, root: host.firstElementChild as HTMLElement, unmount: () => app.unmount() };
};

test(`each selection starts its own sweep on the click and writes no image for it`, async () => {
    const { on, root } = card(false);
    expect(started).toEqual([]);
    for (let click = 1; click <= 3; click += 1) {
        on.value = true;
        await nextTick();
        expect(running()).toHaveLength(1);
        expect(started).toHaveLength(click);
        expect(root.getAttribute(`style`)).toBeNull();
        on.value = false;
        await nextTick();
        expect(running()).toEqual([]);
    }
});

test(`a sweep crosses in 1.52s and ends, so nothing is active for the rest of its 8s`, () => {
    card();
    const [first] = started;
    expect(first?.timing).toMatchObject({ duration: 1_520, endDelay: 6_480, pseudoElement: `::before` });
    expect(first?.timing.iterations).toBeUndefined();
    expect(first?.timing.fill).toBeUndefined();

    first?.run.dispatchEvent(new Event(`finish`));
    expect(started.map(({ frames }) => frames)).toEqual([first?.frames, first?.frames]);
});

test(`a cycle in which no blade is drawn is a wait and nothing else, and the next one sweeps again`, () => {
    document.documentElement.setAttribute(REST_ATTRIBUTE, ``);
    card();
    expect(started.map(({ frames, timing }) => ({ frames, timing }))).toEqual([{ frames: null, timing: { delay: 8_000 } }]);

    document.documentElement.removeAttribute(REST_ATTRIBUTE);
    started[0]?.run.dispatchEvent(new Event(`finish`));
    expect(started[1]?.timing.duration).toBe(1_520);
});

test(`a card that goes takes its sweep with it`, () => {
    const { unmount } = card();
    unmount();
    expect(running()).toEqual([]);
});
