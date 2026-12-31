import "@intentic/testing/dom";
import type { SandboxMetrics } from "@intentic/sandbox-contract/schemas/metrics";
import { computed, nextTick } from "vue";
import { provided } from "../../../testing/inSetup";
import { mounting } from "../../../testing/mounting";

// The overlay's placing and dismissing are the kit's own suite; here only when the readout opens, and what a row opens.
jest.doMock("@intentic/ui", async () => {
    const vue = await import("vue");
    const Bare = vue.defineComponent({ setup: () => () => null });
    return {
        Button: Bare,
        // Shut: what stands in it is the rows drawn either way.
        Fold: vue.defineComponent({ setup: (_props, { slots }) => () => slots[`default`]?.({ open: false, press: {} }) }),
        FoldMark: Bare,
        Meter: Bare,
        SectionHeader: Bare,
        StatusBadge: Bare,
        ResponsiveOverlay: vue.defineComponent({
            props: { modelValue: Boolean },
            setup: (props, { slots }) => () => (props.modelValue ? vue.h(`div`, { "data-overlay": `` }, slots[`default`]?.()) : null),
        }),
        meterSwatch: () => ``,
        ui: (await import("@intentic/ui/recipes")).ui,
    };
});
const opened = jest.fn();
jest.doMock("../../../models/fleet/useAgents", () => ({
    useAgents: () => ({ agentById: (id: string) => (id === `a1` ? { title: `Wire the checkout`, status: `running` } : undefined) }),
}));
jest.doMock("../../../models/fleet/useAgents-actions", () => ({ showById: opened }));

// The disk's own lists read the Disk card's scan, which is that card's to test.
jest.doMock("./useDiskEaters", () => ({
    useDiskEaters: () => ({ available: { value: false }, fills: { value: undefined }, freeable: { value: undefined }, freeableBytes: { value: undefined }, measuredAt: { value: undefined }, scanning: { value: false } }),
}));

const { default: BoardMetrics } = await import("./BoardMetrics.vue");
const { metricsAsked } = await import("./boardMetricsAsk");
const { CARD_METRICS_KEY, cardUsages, runCardKey } = await import("../../../models/sandbox/liveMetrics");

const MIB = 2 ** 20;
const none = { processes: 0, rssBytes: 0 };
const metrics: SandboxMetrics = {
    at: 1,
    windowMs: 3_000,
    sandbox: {
        cores: 16,
        memoryBytes: 1,
        memoryLimitBytes: 2,
        memoryRoom: { reservedBytes: 0, personNeedBytes: 1, stallPercent: 0, stallLimitPercent: 20 },
        loadAverage: [0, 0, 0],
        processes: 1,
    },
    daemon: { rssBytes: 0, heapUsedBytes: 0 },
    sessions: { a1: { processes: 2, rssBytes: 300 * MIB }, step: { processes: 1, rssBytes: 200 * MIB }, filed: { processes: 1, rssBytes: 100 * MIB } },
    roles: {},
    unattributed: { daemon: none, shared: none, unstamped: { ...none, programs: [] } },
    processTotal: none,
};

const onPage = mounting();
const mount = (): HTMLElement => {
    // As the board groups them: one of the conversations is a step of a run, which has a card and no chat of its own.
    const run = runCardKey(`r1`);
    const cards = computed(() => ({
        usage: cardUsages(metrics.sessions, (id) => (id === `step` ? run : id), () => undefined),
        runs: new Map([[run, { title: `Nightly review`, opens: `step` }]]),
    }));
    return onPage(BoardMetrics, { metrics }, { provides: [provided(CARD_METRICS_KEY, cards)] });
};
afterEach(() => {
    metricsAsked.value = false;
});

const shown = (element: HTMLElement): boolean => element.querySelector(`[data-overlay]`) !== null;

it(`opens the full readout on a press, or by itself when the rail asked for it, and spends the ask`, async () => {
    const element = mount();
    expect(shown(element)).toBe(false);
    const press = async (): Promise<void> => {
        element.querySelector<HTMLElement>(`[data-board-metrics]`)!.click();
        await nextTick();
    };
    await press();
    expect(shown(element)).toBe(true);
    await press();
    expect(shown(element)).toBe(false);

    metricsAsked.value = true;
    await nextTick();
    expect([shown(element), metricsAsked.value]).toEqual([true, false]);
});

// The one eating the box is a press from being stopped.
it(`opens the conversation behind a row: its own, a run's step, or one the board has no card for by its id`, async () => {
    metricsAsked.value = true;
    const element = mount();
    await nextTick();
    const rows = [...element.querySelectorAll<HTMLElement>(`[data-section="sessions"] button[data-figure]`)];
    expect(rows.map((row) => row.querySelector(`.truncate`)?.textContent)).toEqual([`Wire the checkout`, `Nightly review`, `filed`]);
    for (const row of rows) {
        row.click();
    }
    expect(opened.mock.calls).toEqual([
        [`a1`, `Wire the checkout`],
        [`step`, undefined],
        [`filed`, undefined],
    ]);
});
