import { REST_ATTRIBUTE } from "@intentic/ui/motion";
import { createApp, h, nextTick, ref, withDirectives } from "vue";
import { vSelectionBlade } from "../selectionBlade";

// The test DOM animates nothing, so the animations asked for are recorded: one a selection, and none left active between
// sweeps or on a card that is gone, since an animation holding one value still draws every frame.
interface Started {
    readonly frames: unknown;
    readonly options: KeyframeAnimationOptions | undefined;
    readonly run: EventTarget & { cancel: () => void };
}
let started: Started[] = [];
let cancelled = 0;
const finish = (): boolean | undefined => started.at(-1)?.run.dispatchEvent(new Event(`finish`));

beforeEach(() => {
    [started, cancelled] = [[], 0];
    Object.defineProperty(HTMLElement.prototype, `animate`, {
        configurable: true,
        value: (frames: unknown, options?: KeyframeAnimationOptions) => {
            const run = Object.assign(new EventTarget(), { cancel: () => (cancelled += 1) });
            started.push({ frames, options, run });
            return run;
        },
    });
});
afterEach(() => {
    Reflect.deleteProperty(HTMLElement.prototype, `animate`);
    document.documentElement.removeAttribute(REST_ATTRIBUTE);
});

test(`sweeps once a selection, again when one ends, and stops with the selection or the card`, async () => {
    const on = ref(false);
    const app = createApp({ render: () => withDirectives(h(`div`), [[vSelectionBlade, on.value]]) });
    app.mount(document.createElement(`div`));
    expect(started).toHaveLength(0);
    on.value = true;
    await nextTick();
    expect([started.length, cancelled]).toEqual([1, 0]);
    // Nobody watching the window: the next cycle draws nothing, and the one after sweeps again.
    document.documentElement.setAttribute(REST_ATTRIBUTE, ``);
    finish();
    document.documentElement.removeAttribute(REST_ATTRIBUTE);
    finish();
    expect(started.map(({ frames }) => frames !== null)).toEqual([true, false, true]);
    on.value = false;
    await nextTick();
    expect(cancelled).toBe(1);
    on.value = true;
    await nextTick();
    app.unmount();
    expect([started.length, cancelled]).toEqual([4, 2]);
});

test(`starts a card mounted selected with the frame that shows it, and not at all once it is gone`, async () => {
    const frame = (): Promise<unknown> => new Promise((resolve) => requestAnimationFrame(resolve));
    const mount = () => {
        const app = createApp({ render: () => withDirectives(h(`div`), [[vSelectionBlade, true]]) });
        app.mount(document.createElement(`div`));
        return app;
    };
    const app = mount();
    expect(started).toHaveLength(0);
    await frame();
    expect(started).toHaveLength(1);
    app.unmount();
    mount().unmount();
    await frame();
    expect(started).toHaveLength(1);
});

test(`starts an opening sweep immediately and tightens a running selection cycle`, async () => {
    const mode = ref<boolean | `opening`>(`opening`);
    const app = createApp({ render: () => withDirectives(h(`div`), [[vSelectionBlade, mode.value]]) });
    app.mount(document.createElement(`div`));
    expect([started.length, started[0]?.options?.duration, started[0]?.options?.endDelay]).toEqual([1, 500, 120]);
    mode.value = true;
    await nextTick();
    expect([started.length, cancelled, started[1]?.options?.duration, started[1]?.options?.endDelay]).toEqual([2, 1, 1_520, 6_480]);
    mode.value = `opening`;
    await nextTick();
    expect([started.length, cancelled, started[2]?.options?.duration, started[2]?.options?.endDelay]).toEqual([3, 2, 500, 120]);
    app.unmount();
    expect(cancelled).toBe(3);
});

test(`keeps an opening sweep alive while a stage holds the leaving board, then stops once disconnected`, async () => {
    const stage = document.createElement(`div`);
    stage.setAttribute(`data-stage-leaves`, ``);
    const host = document.createElement(`div`);
    stage.append(host);
    document.body.append(stage);

    const mode = ref<boolean | `opening`>(`opening`);
    const app = createApp({ render: () => withDirectives(h(`div`), [[vSelectionBlade, mode.value]]) });
    app.mount(host);
    expect([started.length, cancelled]).toEqual([1, 0]);
    app.unmount();
    // Still inside the leaving stage: must not cancel the sweep mid-hold.
    expect(cancelled).toBe(0);

    // Stage finishes fading and disconnects the board: next cycle completion drops it.
    stage.remove();
    finish();
    expect([started.length, cancelled]).toEqual([1, 1]);

    // A plain selected card still cancels on unmount even inside a leaving stage.
    const plainStage = document.createElement(`div`);
    plainStage.setAttribute(`data-stage-leaves`, ``);
    const plainHost = document.createElement(`div`);
    plainStage.append(plainHost);
    document.body.append(plainStage);
    const plainApp = createApp({ render: () => withDirectives(h(`div`), [[vSelectionBlade, true]]) });
    plainApp.mount(plainHost);
    await new Promise((resolve) => requestAnimationFrame(resolve));
    expect(started.length).toBe(2);
    plainApp.unmount();
    expect(cancelled).toBe(2);
    plainStage.remove();
});
