// A REGION'S WAIT, PINNED WHERE IT IS DECIDED. Every view draws "not here yet" through <Await> over a read's `Loaded`,
// so the bugs that came back view after view are pinned once, here:
// - a read held while the sandbox wakes is a wait, never an empty answer (the desktop's 30 s "request failed" page);
//   one the view has not asked for is never a wait (skeletons for ever);
// - nothing is drawn for a fast answer; past the delay, the remembered look, or the fallback before it was seen;
// - the look is taken only from the answer on screen, never from the placeholder or a region still hidden, and a region
//   that turned out empty is remembered as nothing (a section's header flashing in and out on /sandbox/public);
// - reads made inside the region as it first draws hold its remembered look until they answer, a region inside another
//   holds the outer one too, and no read holds it past the budget;
// - a page somebody just opened shows its placeholder almost at once and lets go of it the moment the answer is here;
// - a long wait says how long it has run and offers to ask again; a failure says so, with a retry.
import "@intentic/testing/dom";
import { type Loaded, loadedFrom, type ReadFacts, useLoaded } from "@intentic/extension-api";
import { Await, MINIMUM_HOLD_MS, Notice, PAGE_REVEAL_DELAY_MS, REVEAL_DELAY_MS } from "@intentic/ui";
import { IMPRINT_VERSION, type SkeletonImprint } from "@intentic/ui/skeleton-imprint";
import { clearImprints, configureSkeletonSnapshots, imprintOf, rememberImprint } from "@intentic/ui/skeleton-store";
import { IconStub } from "@intentic/ui/testing";
import { globSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { type App, type Component, createApp, defineComponent, h, nextTick, ref, type Ref, shallowRef } from "vue";

const NAME = `test.region`;

const facts = (patch: Partial<ReadFacts<string>> = {}): ReadFacts<string> => ({
    data: undefined,
    error: undefined,
    fetching: false,
    wanted: true,
    ...patch,
});

describe(`loadedFrom`, () => {
    it(`says a read held while the sandbox does not answer is a wait, not an empty answer`, () => {
        expect(loadedFrom(facts({ fetching: false, wanted: true }), 7)).toEqual({ state: `waiting`, since: 7, retry: undefined });
    });

    it(`says a read the view has not asked for is idle, so nothing waits on it for ever`, () => {
        expect(loadedFrom(facts({ wanted: false }), 0)).toEqual({ state: `idle` });
    });

    it(`keeps the last answer through a refresh and its failure, and calls a retry after a failure a wait again`, () => {
        expect(loadedFrom(facts({ data: `rows`, fetching: true, error: `down` }), 0)).toEqual({
            state: `ready`,
            data: `rows`,
            refreshing: true,
            refreshError: `down`,
        });
        expect(loadedFrom(facts({ error: `down` }), 0)).toMatchObject({ state: `failed`, error: `down` });
        expect(loadedFrom(facts({ error: `down`, fetching: true }), 0)).toMatchObject({ state: `waiting` });
    });
});

describe(`useLoaded`, () => {
    // Under a read that kept failing, every try it made by itself (an interval, a push) put the region's skeleton back
    // over its failure for a whole retry cycle: the extension pages showed a skeleton nine seconds in ten. Only a retry
    // the person pressed is a wait again.
    it(`keeps a failure on screen through a try the read makes by itself, and waits on a retry the person asked for`, async () => {
        const read = ref<ReadFacts<string>>(facts({ error: `down` }));
        const refetch = jest.fn(() => {
            read.value = facts({ error: `down`, fetching: true });
        });
        const loaded = useLoaded(() => ({ ...read.value, retry: refetch }), { join: false });
        expect(loaded.value.state).toBe(`failed`);

        read.value = facts({ error: `down`, fetching: true });
        expect(loaded.value.state).toBe(`failed`);
        read.value = facts({ error: `down` });
        await nextTick();

        const failed = loaded.value;
        if (failed.state !== `failed`) {
            throw new Error(`expected a failure`);
        }
        failed.retry?.();
        expect(refetch).toHaveBeenCalledTimes(1);
        expect(loaded.value.state).toBe(`waiting`);

        read.value = facts({ error: `down` });
        await nextTick();
        expect(loaded.value.state).toBe(`failed`);
        // Settled, the next try it makes by itself is quiet again.
        read.value = facts({ error: `down`, fetching: true });
        expect(loaded.value.state).toBe(`failed`);
    });
});

// The two utilities <Await> lays its insides out with, as the app's stylesheet has them: jsdom loads no Tailwind.
beforeAll(() => {
    const sheet = document.createElement(`style`);
    sheet.textContent = `.contents { display: contents } .hidden { display: none }`;
    document.head.append(sheet);
});

const mounted: App[] = [];
afterEach(async () => {
    for (const app of mounted.splice(0)) {
        app.unmount();
    }
    document.body.innerHTML = ``;
    jest.useRealTimers();
    await clearImprints();
    configureSkeletonSnapshots({});
});

const mount = (render: () => ReturnType<typeof h>): HTMLElement => {
    const host = document.createElement(`div`);
    document.body.append(host);
    const app = createApp({ render });
    app.component(`Icon`, IconStub);
    app.mount(host);
    mounted.push(app);
    return host;
};

const flush = async (): Promise<void> => {
    for (let beat = 0; beat < 4; beat += 1) {
        await nextTick();
    }
};

const advance = async (ms: number): Promise<void> => {
    jest.advanceTimersByTime(ms);
    await flush();
};

const waiting = (): Loaded<string> => ({ state: `waiting`, since: Date.now(), retry: undefined });
const ready = (data: string): Loaded<string> => ({ state: `ready`, data, refreshing: false, refreshError: undefined });

// A remembered look of one bar, as a capture would have left it.
const remembered: SkeletonImprint = {
    v: IMPRINT_VERSION,
    at: 0,
    t: [`ghost-row`],
    root: { e: `div`, k: [{ e: `p`, c: 0, k: [{ h: 10, w: [80] }] }] },
};

const FALLBACK = { fallback: () => h(`p`, { "data-fallback": `` }) };
const answer = ({ data }: { readonly data: string }) => h(`p`, { "data-answer": `` }, data);

describe(`<Await>`, () => {
    beforeEach(() => jest.useFakeTimers());

    it(`draws nothing for a fast answer, then the fallback past the delay, and the answer once it holds long enough`, async () => {
        const read = shallowRef(waiting());
        const host = mount(() => h(Await, { of: read.value }, { default: answer, ...FALLBACK }));
        await advance(REVEAL_DELAY_MS - 1);
        expect(host.querySelector(`[data-fallback]`)).toBeNull();
        await advance(1);
        expect(host.querySelector(`[data-fallback]`)).not.toBeNull();

        read.value = ready(`rows`);
        await flush();
        expect(host.querySelector(`[data-fallback]`)).not.toBeNull();
        await advance(MINIMUM_HOLD_MS);
        expect(host.querySelector(`[data-fallback]`)).toBeNull();
        expect(host.querySelector(`[data-answer]`)?.textContent).toBe(`rows`);
    });

    // The look every later wait is drawn from: taken through <Await>'s two boxless wrappers, from the answer's own box.
    // Under the environment's chips stands what was installed at runtime: drawn in their place for a moment, it was pushed
    // half a screen down as their outline came.
    // A page somebody pressed for stood empty for the usual fifth of a second, then kept its placeholder up for longer than
    // its answer took: both read as a slow page (2026-12-26).
    it(`shows a page's placeholder almost at once, and its answer the moment it is here`, async () => {
        jest.useFakeTimers();
        const read = shallowRef<Loaded<string>>({ state: `waiting`, since: Date.now(), retry: undefined });
        const el = mount(() => h(Await, { of: read.value, page: true }, { default: ({ data }: { data: unknown }) => h(`p`, String(data)), fallback: () => h(`i`, `outline`) }));
        jest.advanceTimersByTime(PAGE_REVEAL_DELAY_MS - 1);
        await nextTick();
        expect(el.textContent).toBe(``);
        jest.advanceTimersByTime(1);
        await nextTick();
        expect(el.textContent).toBe(`outline`);
        read.value = { state: `ready`, data: `rows`, refreshing: false, refreshError: undefined };
        await nextTick();
        await nextTick();
        expect(el.textContent).toBe(`rows`);
    });

    it(`says whether it, or a read made inside it, is still out`, async () => {
        const read = shallowRef<Loaded<string>>({ state: `waiting`, since: Date.now(), retry: undefined });
        const within = ref<ReadFacts<string>>(facts({ fetching: true }));
        const Inside = defineComponent({
            setup() {
                const loaded = useLoaded(() => within.value);
                return () => h(`p`, loaded.value.state);
            },
        });
        const said: boolean[] = [];
        mount(() => h(Await, { of: read.value, onWaits: (waits: boolean) => said.push(waits) }, { default: () => h(Inside) }));
        await nextTick();
        expect(said).toEqual([true]);
        read.value = { state: `ready`, data: `rows`, refreshing: false, refreshError: undefined };
        await nextTick();
        await nextTick();
        expect(said).toEqual([true]);
        within.value = facts({ data: `inner` });
        await nextTick();
        await nextTick();
        expect(said).toEqual([true, false]);
    });

    it(`keeps its placeholder's room from the first frame where asked to, with nothing to see in it yet`, async () => {
        const read = shallowRef(waiting());
        const host = mount(() => h(Await, { of: read.value, room: true }, { default: answer, ...FALLBACK }));
        const unseen = (): boolean[] =>
            [...host.querySelectorAll(`[data-fallback]`)].map((mark) => mark.closest(`.invisible[aria-hidden="true"]`) !== null);
        expect(unseen()).toEqual([true]);
        await advance(REVEAL_DELAY_MS);
        expect(unseen()).toEqual([false]);

        read.value = ready(`rows`);
        await flush();
        await advance(MINIMUM_HOLD_MS);
        expect([unseen(), host.textContent]).toEqual([[], `rows`]);
    });

    it(`remembers the answer it drew as the region's look`, async () => {
        const box = jest.spyOn(Element.prototype, `getBoundingClientRect`).mockImplementation(function measure(this: Element): DOMRect {
            const [width, height] = this.hasAttribute(`data-answer`) ? [200, 16] : [0, 0];
            return { top: 0, left: 0, width, height, x: 0, y: 0, right: width, bottom: height, toJSON: () => ({}) };
        });
        // jsdom has no line boxes; a text with no lines is kept as its element alone.
        Range.prototype.getClientRects = (): DOMRectList => Object.assign([], { item: () => null });
        try {
            mount(() => h(Await, { of: ready(`rows`), imprint: NAME }, { default: answer }));
            await flush();
            await advance(1_000);
            // The answer's paragraph, inside the two wrappers: not nothing, and not the empty look of a region that drew none.
            expect(imprintOf(NAME)?.root).toMatchObject({ e: `div`, k: [{ e: `div`, k: [{ e: `p` }] }] });
        } finally {
            box.mockRestore();
            Reflect.deleteProperty(Range.prototype, `getClientRects`);
        }
    });

    // A region whose insides read something of their own as they first draw: the reads join its wait.
    const Reading = (state: Ref<Loaded<string>>): Component =>
        defineComponent({
            setup() {
                const read = useLoaded<string>(() => {
                    const now = state.value;
                    return now.state === `ready` ? facts({ data: now.data }) : facts({ fetching: true });
                });
                return () => (read.value.state === `ready` ? null : h(`p`, { "data-half-read": `` }));
            },
        });

    it(`keeps its remembered look until the reads its insides make have answered, and takes nothing while they are out`, async () => {
        rememberImprint(`default`, NAME, remembered);
        const inner = ref<Loaded<string>>(waiting());
        const Inside = Reading(inner);
        const host = mount(() => h(Await, { of: ready(`code`), imprint: NAME }, { default: () => h(Inside) }));
        await advance(REVEAL_DELAY_MS);
        // The insides are mounted (their read is going) but not shown: the remembered look stands in their place.
        expect(host.querySelector(`[data-skeleton-snapshot]`)).not.toBeNull();
        expect(host.querySelector(`.hidden [data-half-read]`)).not.toBeNull();
        await advance(500);
        // A half-read region is never what the look is taken from.
        expect(imprintOf(NAME)).toBe(remembered);

        inner.value = ready(`rows`);
        await flush();
        await advance(MINIMUM_HOLD_MS);
        expect(host.querySelector(`[data-skeleton-snapshot]`)).toBeNull();
        expect(host.querySelector(`.hidden`)).toBeNull();
    });

    it(`stops holding past its budget, leaving a slow read to the insides that made it`, async () => {
        rememberImprint(`default`, NAME, remembered);
        const inner = ref<Loaded<string>>(waiting());
        const Inside = Reading(inner);
        const host = mount(() => h(Await, { of: ready(`code`), imprint: NAME }, { default: () => h(Inside) }));
        await advance(2_500 + MINIMUM_HOLD_MS);
        expect(host.querySelector(`.hidden`)).toBeNull();
        expect(host.querySelector(`[data-half-read]`)).not.toBeNull();
    });

    it(`holds the region around it while a region inside still waits, so a page settles once`, async () => {
        rememberImprint(`default`, `outer`, remembered);
        const inner = shallowRef(waiting());
        const host = mount(() =>
            h(Await, { of: ready(`page`), imprint: `outer` }, { default: () => h(Await, { of: inner.value }, { default: answer, ...FALLBACK }) }),
        );
        await flush();
        expect(host.querySelector(`.hidden`)).not.toBeNull();

        inner.value = ready(`rows`);
        await flush();
        await advance(0);
        expect(host.querySelector(`.hidden`)).toBeNull();
        expect(host.querySelector(`[data-answer]`)?.textContent).toBe(`rows`);
    });

    // The store reads remembered looks from disk asynchronously. A section whose code landed first drew itself, was covered
    // by its own skeleton a tenth of a second later when its look arrived, and drew itself again once the hold ran out.
    it(`never covers insides already drawn with a remembered look that arrives after them`, async () => {
        const inner = shallowRef(waiting());
        const host = mount(() =>
            h(Await, { of: ready(`page`), imprint: `outer` }, { default: () => h(Await, { of: inner.value }, { default: answer, ...FALLBACK }) }),
        );
        await advance(REVEAL_DELAY_MS);
        expect(host.querySelector(`.hidden`)).toBeNull();

        rememberImprint(`default`, `outer`, remembered);
        await flush();
        await advance(100);
        expect(host.querySelector(`.hidden`)).toBeNull();
        expect(host.querySelector(`[data-skeleton-snapshot] + .hidden, .hidden [data-fallback]`)).toBeNull();
    });

    // A hub's route view is remembered per path (asyncView.ts), so a move between its sections renames the region while
    // its answer, the hub's code, stays the one on screen. Re-holding it there drew the whole hub outline, rail and
    // title, over the mounted hub until the new section's reads answered; the section's own wait is the section's.
    it(`keeps a drawn region shown when only the name it is remembered under changes`, async () => {
        const name = ref(`route:/hub/one`);
        const inner = shallowRef<Loaded<string>>(ready(`one`));
        const host = mount(() =>
            h(Await, { of: ready(`hub`), imprint: name.value }, { default: () => h(Await, { of: inner.value }, { default: answer, ...FALLBACK }) }),
        );
        await flush();
        expect(host.querySelector(`.hidden`)).toBeNull();

        name.value = `route:/hub/two`;
        inner.value = waiting();
        await flush();
        await advance(REVEAL_DELAY_MS);
        // The outer region stays as it is; only the inner one stands in its fallback.
        expect(host.querySelector(`[data-skeleton-snapshot]`)).toBeNull();
        expect(host.querySelector(`[data-fallback]`)).not.toBeNull();
        expect(host.querySelector(`.hidden [data-fallback]`)).toBeNull();
    });

    it(`says a read that gave up, with a way to try again`, async () => {
        const retry = jest.fn();
        const host = mount(() => h(Await, { of: { state: `failed`, error: `the daemon said no`, retry } }, { default: answer }));
        await flush();
        expect(host.textContent).toContain(`the daemon said no`);
        [...host.querySelectorAll(`button`)].find((button) => button.textContent?.includes(`Try again`))?.click();
        expect(retry).toHaveBeenCalledTimes(1);
    });

    it(`offers the same way under a view's own words`, async () => {
        const retry = jest.fn();
        const failed = (read: { error: string; retry: (() => void) | undefined }) =>
            h(Notice, { of: { tone: `danger`, title: `Couldn't read the rules.`, detail: read.error }, retry: read.retry });
        const host = mount(() => h(Await, { of: { state: `failed`, error: `the daemon said no`, retry } }, { default: answer, failed }));
        await flush();
        expect(host.textContent).toContain(`Couldn't read the rules.`);
        [...host.querySelectorAll(`button`)].find((button) => button.textContent?.includes(`Try again`))?.click();
        expect(retry).toHaveBeenCalledTimes(1);
    });
});

// A failure with nothing to press is where a phone's reader is left after a tunnel: seventeen views wrote words of their
// own over the kit's and dropped its "Try again" (2026-12-26).
it(`has every view that words its own failure say how to try again`, () => {
    const repo = join(import.meta.dir, `../../../..`);
    // A card that shows under a pointer and is read again when it next opens.
    const reopened = [`_editor/web/src/parts/workspace/FileRefPeek.vue`];
    const views = globSync([`_editor/web/src/**/*.vue`, `_extensions/*/src/**/*.vue`], { cwd: repo });
    const without = views.filter((view) => /#failed="\{(?![^}]*\bretry\b)[^}]*\}"/.test(readFileSync(join(repo, view), `utf8`)));
    expect(without).toEqual(reopened);
});
