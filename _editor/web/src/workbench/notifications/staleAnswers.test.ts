// What is said about a pane's old answers: nothing for a routine poll or a quick refresh, a line along the pane's top
// edge for a slow one, and one card in the notification lane, never anything floated over the pane, once that has gone
// on past a blip or a refresh failed. A silent sandbox is the outage card's to speak for.
import { advanceTimersByTimeAsync } from "@intentic/testing/bun";
import "@intentic/testing/dom";
import { type ReadFreshness, reportFreshness } from "@intentic/ui";
import { type App, createApp, defineComponent, effectScope, type EffectScope, h, nextTick, ref } from "vue";

const MINUTE = 60_000;
const START = Date.UTC(2026, 9, 21, 12, 0, 0);

const reachable = ref(true);
const lostAt = ref<number | undefined>(undefined);
jest.doMock(`../../client/sandbox/useSandbox`, () => ({ useSandbox: () => ({ reachable }) }));
jest.doMock(`../../client/sandbox/freshness/queryFreshness`, () => ({ lostAt }));

const { default: PaneFreshness } = await import("./PaneFreshness.vue");
const { holdStaleAnswer } = await import("./staleAnswers");
const { useNotifications } = await import("./notifications");

let app: App | undefined;
let held: EffectScope | undefined;
const fresh: ReadFreshness = { shown: true, updatedAt: undefined, refreshingSince: undefined, refreshError: undefined };
const facts = ref<ReadFreshness>(fresh);
const other = ref<ReadFreshness>(fresh);
const quiet = ref(false);

const reader = (of: typeof facts) =>
    defineComponent({
        setup() {
            reportFreshness(() => of.value);
            return () => h(`div`);
        },
    });
const Page = reader(facts);
const Beside = reader(other);

const mount = async (): Promise<HTMLElement> => {
    const el = document.createElement(`div`);
    document.body.append(el);
    app = createApp({
        render: () => [h(PaneFreshness, { quiet: quiet.value }, { default: () => h(Page) }), h(PaneFreshness, null, { default: () => h(Beside) })],
    });
    app.mount(el);
    await nextTick();
    return el;
};
// Async, so the reactive work a timer starts (Vue's scheduler, a microtask) arms its own timer inside the window: Bun's
// synchronous advanceTimersByTime stopped running promise callbacks between timers in 1.5.
const settle = async (ms: number): Promise<void> => {
    await advanceTimersByTimeAsync(ms);
    await nextTick();
};
// The line leaves through a fade (FreshnessFrame's <Transition>), which Vue ends a few animation frames on: the frames
// a reader would watch it go in.
const fadedOut = async (): Promise<void> => {
    for (let frame = 0; frame < 5; frame++) {
        await settle(100);
    }
};
const line = (el: HTMLElement): boolean => el.querySelector(`.ui-freshness-edge`) !== null;
const cards = () => useNotifications().notifications.value;

beforeEach(async () => {
    jest.useFakeTimers();
    jest.setSystemTime(START - 10_000);
    facts.value = fresh;
    other.value = fresh;
    quiet.value = false;
    reachable.value = true;
    lostAt.value = undefined;
    held = effectScope(true);
    held.run(holdStaleAnswer);
    // Past the moments a sandbox just back is given.
    await settle(10_000);
});

afterEach(() => {
    app?.unmount();
    app = undefined;
    held?.stop();
    document.body.innerHTML = ``;
    jest.useRealTimers();
});

it(`says nothing for a refresh of an answer confirmed a moment ago, however long it takes`, async () => {
    facts.value = { ...fresh, updatedAt: START - 2_000, refreshingSince: START };
    const el = await mount();
    await settle(10_000);
    expect(line(el)).toBe(false);
    expect(cards()).toEqual([]);
});

it(`draws the line for a slow refresh of an old answer, then says in the lane how old the answer is`, async () => {
    facts.value = { ...fresh, updatedAt: START - 5 * MINUTE, refreshingSince: START };
    const el = await mount();
    // The line waits out a second (FreshnessFrame's LINE_AFTER_MS): under that, a reader stays in their flow.
    await settle(1_200);
    expect(line(el)).toBe(true);
    expect(cards()).toEqual([]);
    await settle(2_400);
    expect(cards().map(({ title, spin }) => ({ title, spin }))).toEqual([{ title: `Updated 5m ago`, spin: true }]);
    // The pane itself carries no words.
    expect(el.textContent).toBe(``);
    facts.value = { ...fresh, updatedAt: Date.now() };
    await settle(1_000);
    await fadedOut();
    expect(line(el)).toBe(false);
    expect(cards()).toEqual([]);
});

it(`says one card for every pane on screen, the failed one first, and none for a pane out of sight`, async () => {
    facts.value = { ...fresh, updatedAt: START - 5 * MINUTE, refreshError: `boom` };
    other.value = { ...fresh, updatedAt: START - 20 * MINUTE, refreshingSince: START };
    await mount();
    await settle(4_000);
    expect(cards().map(({ title, tone }) => ({ title, tone }))).toEqual([{ title: `Updated 5m ago`, tone: `warning` }]);
    expect(cards()[0]?.detail).toContain(`boom`);
    quiet.value = true;
    await settle(0);
    expect(cards().map(({ title }) => title)).toEqual([`Updated 20m ago`]);
});

it(`stays put away while the same answer goes on failing, and speaks again for a later one`, async () => {
    facts.value = { ...fresh, updatedAt: START - 5 * MINUTE, refreshError: `boom` };
    await mount();
    cards()[0]?.dismiss?.();
    expect(cards()).toEqual([]);
    facts.value = { ...facts.value, refreshError: `boom again` };
    await settle(0);
    expect(cards()).toEqual([]);
    facts.value = { ...facts.value, updatedAt: START - 2 * MINUTE };
    await settle(0);
    expect(cards()).toHaveLength(1);
});

it(`leaves a silent sandbox to the outage card, and dates what it left from the drop once it is back`, async () => {
    facts.value = { ...fresh, updatedAt: START - 3 * 60 * MINUTE, refreshError: `gone` };
    lostAt.value = START - 10 * MINUTE;
    reachable.value = false;
    await mount();
    await settle(10_000);
    expect(cards()).toEqual([]);
    // Back, with the failure of the silence still on every read until it is asked again.
    reachable.value = true;
    await settle(1_000);
    expect(cards()).toEqual([]);
    await settle(2_500);
    expect(cards().map(({ title }) => title)).toEqual([`Updated 10m ago`]);
});
