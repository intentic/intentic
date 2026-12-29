// Background half of 'navigation never waits': pulls the code of what is one click away via the same loader the click
// uses, once per window no matter how often the shell remounts. A failing chunk does not stop the rest.
import "@intentic/testing/dom";
import { advanceTimersByTimeAsync } from "@intentic/testing/bun";
import { h } from "vue";

// The device is read as the kit loads, and followed from there.
const real = window.matchMedia.bind(window);
const phone = Object.assign(new EventTarget(), { matches: false });
Object.defineProperty(globalThis, `matchMedia`, { configurable: true, value: (query: string) => (query.includes(`767.98px`) ? phone : real(query)) });
const turnPhone = (matches: boolean): void => void phone.dispatchEvent(Object.assign(new Event(`change`), { matches }));
const { asyncView } = await import("../../components/asyncView");
const { prefetchViewsAtIdle } = await import("./prefetch");

const drawing = () => jest.fn(() => Promise.resolve({ default: { render: () => h(`div`) } }));
const loading = () => jest.fn(() => Promise.resolve());

beforeEach(() => jest.useFakeTimers());
afterEach(() => {
    turnPhone(false);
    jest.useRealTimers();
});

// What a desktop's walk leaves alone is asked for by the pointer resting on its door, and its file is the service worker's
// to keep: run here, it is code held in every window and walked through by V8 each time DevTools attaches.
it(`runs only what is one click away on a desktop, once, at idle, and survives a loader that fails`, async () => {
    const elsewhere = drawing();
    asyncView(elsewhere);
    const extra = loading();
    const first = loading();
    const failing = jest.fn(() => Promise.reject(new Error(`offline`)));
    const last = loading();
    const near = [{ load: first }, { load: failing }, { load: last }];
    prefetchViewsAtIdle({ near: () => near, extra: [{ load: extra }] });
    // Nothing before idle: the walk must not compete with whatever the mounting view is fetching.
    expect(first).not.toHaveBeenCalled();

    // jsdom has no requestIdleCallback, so the setTimeout fallback is the scheduled path. One view per idle moment: the
    // first idle moment pulls the first view only, and the rest follow one yield apart.
    await advanceTimersByTimeAsync(1_500);
    expect(first).toHaveBeenCalledTimes(1);
    expect(failing).not.toHaveBeenCalled();
    await advanceTimersByTimeAsync(1_000);
    expect(failing).toHaveBeenCalledTimes(1);
    expect(last).toHaveBeenCalledTimes(1);

    // A shell remount calls again; the walk is once per window and the loaders stay fetched-once, while an extension's
    // view that registered since is taken up.
    const late = loading();
    near.push({ load: late });
    prefetchViewsAtIdle({ near: () => near, extra: [{ load: extra }] });
    await advanceTimersByTimeAsync(2_000);
    expect([first, failing, last, late].map((load) => load.mock.calls.length)).toEqual([1, 1, 1, 1]);
    expect(elsewhere).not.toHaveBeenCalled();
    expect(extra).not.toHaveBeenCalled();
});

it(`stops where it is while the window is out of sight, and goes on once it is shown`, async () => {
    const see = (state: DocumentVisibilityState): void => {
        Object.defineProperty(document, `visibilityState`, { configurable: true, value: state });
        document.dispatchEvent(new Event(`visibilitychange`));
    };
    const loads = [loading(), loading()];
    const called = () => loads.map((load) => load.mock.calls.length);
    prefetchViewsAtIdle({ near: () => loads.map((load) => ({ load })) });
    await advanceTimersByTimeAsync(1_500);
    expect(called()).toEqual([1, 0]);
    see(`hidden`);
    await advanceTimersByTimeAsync(60_000);
    expect(called()).toEqual([1, 0]);
    see(`visible`);
    await advanceTimersByTimeAsync(1_000);
    expect(called()).toEqual([1, 1]);
});

it(`runs every view a phone can draw, its next tap's first, then what is one click away and the rest`, async () => {
    turnPhone(true);
    const order: string[] = [];
    const noting = (name: string, then?: () => void) => () => {
        order.push(name);
        then?.();
        return Promise.resolve({ default: { render: () => h(`div`) } });
    };
    // A view registering another as it evaluates (WorkspaceMobile inside Workspace) is picked up too.
    asyncView(noting(`outer`, () => void asyncView(noting(`inner`))));
    asyncView(noting(`never`), undefined, { mobile: `skip` });
    asyncView(noting(`next tap`), undefined, { mobile: `first` });
    const near = [{ load: noting(`rail`) }];
    prefetchViewsAtIdle({ near: () => near, extra: [{ load: noting(`dialog`) }] });
    await advanceTimersByTimeAsync(4_000);
    expect(order).toEqual([`next tap`, `outer`, `inner`, `rail`, `dialog`]);
});
