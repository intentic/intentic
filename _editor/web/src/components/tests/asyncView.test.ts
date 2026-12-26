import "@intentic/testing/dom";
import { advanceTimersByTimeAsync } from "@intentic/testing/bun";
import { MINIMUM_HOLD_MS, setChunkReloadGuard } from "@intentic/ui";
import { type Component, defineComponent, h, nextTick } from "vue";
import { createMemoryHistory, createRouter, RouterView } from "vue-router";
import { startAppI18n } from "../../app/i18n";
import { platformHealth } from "../../lib/platform/platformHealth";
import { mounting } from "../../testing/mounting";
import { asyncView } from "../asyncView";

/* A route's view on its way: navigation completes while the chunk is in flight, the outline shows only past the reveal
   delay, and a chunk that is gone after a redeploy gets one reload onto the destination, then a notice with a retry. */

// window.location is unforgeable in the DOM shim; the reload is observed via a replaced global, per staleChunk.test.
const assign = jest.fn();
beforeAll(() => {
    Object.defineProperty(globalThis, `location`, {
        configurable: true,
        value: { assign, href: `http://localhost/`, origin: `http://localhost`, pathname: `/` },
    });
});

const mount = mounting();

beforeEach(() => {
    jest.useFakeTimers();
    sessionStorage.clear();
    assign.mockClear();
});

afterEach(() => {
    setChunkReloadGuard(undefined);
    platformHealth.noteStatus(200);
    jest.useRealTimers();
});

// Drains the loader's promise chain and Vue's render flush, which ride the same microtask queue, without
// touching fake timers.
const settle = async (): Promise<void> => {
    for (let beat = 0; beat < 8; beat += 1) {
        await nextTick();
    }
};

const VIEW = {
    default: defineComponent({ props: { id: { type: String, default: `` } }, setup: (props) => () => h(`div`, { "data-view": props.id }) }),
};
const GONE = new TypeError(`Failed to fetch dynamically imported module: http://x/assets/View-a1b2.js`);

// Real router, real route: the claim under test is navigation, not just rendering.
const mountAt = async (view: Component) => {
    const router = createRouter({
        history: createMemoryHistory(),
        routes: [
            { path: `/`, component: { render: () => h(`div`, `home`) } },
            { path: `/target/:id?`, props: true, component: view },
        ],
    });
    await router.push(`/`);
    const el = mount(RouterView, {}, { plugins: [(app) => app.use(router)] });
    return {
        router,
        el,
        go: async (path: string): Promise<void> => {
            await router.push(path);
            await settle();
        },
        shown: () => el.querySelector(`[data-view]`)?.getAttribute(`data-view`),
    };
};

it(`completes the navigation before the chunk arrives, reveals the outline only past the delay, and swaps on landing`, async () => {
    const chunk = Promise.withResolvers<typeof VIEW>();
    const page = await mountAt(asyncView(() => chunk.promise, defineComponent({ render: () => h(`div`, { "data-outline": `` }) })));
    const outlined = (): boolean => page.el.querySelector(`[data-outline]`) !== null;
    await page.router.push(`/target`);
    expect(page.router.currentRoute.value.path).toBe(`/target`);
    // A warm chunk must not flash grey.
    expect(outlined()).toBe(false);
    await advanceTimersByTimeAsync(250);
    expect(outlined()).toBe(true);
    chunk.resolve(VIEW);
    await settle();
    // An outline once shown stays long enough to register, the view mounted under it, then gives way.
    expect(outlined()).toBe(true);
    await advanceTimersByTimeAsync(MINIMUM_HOLD_MS);
    expect([page.shown(), outlined()]).toEqual([``, false]);
});

it(`fetches the chunk once, and tells the kept view each route's own props`, async () => {
    const load = jest.fn(async () => VIEW);
    const page = await mountAt(asyncView(load));
    await page.go(`/target/recreate:shop`);
    expect(page.shown()).toBe(`recreate:shop`);
    await page.go(`/target/sync:shop`);
    expect(page.shown()).toBe(`sync:shop`);
    await page.go(`/`);
    await page.router.push(`/target/sync:shop`);
    // One flush, no loader beat: the remount paints the kept component immediately.
    await nextTick();
    expect(page.shown()).toBe(`sync:shop`);
    expect(load).toHaveBeenCalledTimes(1);
});

it(`answers a dead chunk with one reload onto the destination, and a retry once that reload is spent`, async () => {
    const dead = () => mountAt(asyncView(() => Promise.reject(GONE)));
    const first = await dead();
    await first.go(`/target`);
    expect(assign.mock.calls).toEqual([[`/target`]]);
    // The page is being replaced; no failure surface flashes.
    expect(first.el.querySelector(`button`)).toBeNull();

    // Another view landing does not give the spent reload back: the same chunk still missing would reload for ever.
    await (await mountAt(asyncView(async () => VIEW))).go(`/target`);
    const second = await dead();
    await second.go(`/target`);
    expect(assign).toHaveBeenCalledTimes(1);
    expect(second.el.querySelector(`button`)).not.toBeNull();
});

it(`says a non-chunk failure instead of reloading, and the retry re-fetches`, async () => {
    const load = jest.fn(async () => VIEW).mockImplementationOnce(() => Promise.reject(new Error(`boom`)));
    const page = await mountAt(asyncView(load));
    await page.go(`/target`);
    expect(assign).not.toHaveBeenCalled();
    expect(page.el.textContent).toContain(`boom`);
    page.el.querySelector(`button`)?.click();
    await settle();
    expect(page.shown()).toBe(``);
});

it(`says the platform is away instead of reloading during an outage, and recovers by itself once it is back`, async () => {
    await startAppI18n();
    setChunkReloadGuard({ allowSync: () => false, check: async () => `skip` });
    platformHealth.noteStatus(530);
    const page = await mountAt(asyncView(jest.fn(async () => VIEW).mockImplementationOnce(() => Promise.reject(GONE))));
    await page.go(`/target`);
    expect(assign).not.toHaveBeenCalled();
    expect(page.el.textContent).toContain(`Intentic isn't answering`);
    platformHealth.noteStatus(200);
    await settle();
    expect(page.shown()).toBe(``);
});
