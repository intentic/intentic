// needs jsdom: pins rendered geometry (percentages, stack order, rounded data-end) that a NaN width or inverted
// stack would get wrong silently, with no thrown error or type failure.
import "@intentic/testing/dom";
import { type App, createApp, h } from "vue";
import UsageColumnChart from "./UsageColumnChart.vue";
import type { SpendBucket, UsageTotals } from "./usageChart";

const totals = (over: Partial<UsageTotals> = {}): UsageTotals => ({
    costUsd: 0,
    costKnown: true,
    turns: 0,
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheCreationTokens: 0,
    durationMs: 0,
    ...over,
});

const bucket = (start: string, costUsd: number, segments: { key: string; value: number }[]): SpendBucket => ({
    start,
    bucket: `day`,
    label: start,
    totals: totals({ costUsd, turns: 1 }),
    segments,
});

let app: App | undefined;
const host = (): HTMLElement => {
    const element = document.createElement(`div`);
    document.body.append(element);
    return element;
};

// Charts carry `v-tooltip` (installed app-wide); a no-op stand-in avoids pulling in the whole UI plugin, since
// tooltip content isn't under test here.
const mount = (component: unknown, props: Record<string, unknown>): HTMLElement => {
    const element = host();
    app = createApp({ render: () => h(component as never, props) });
    app.directive(`tooltip`, {});
    app.mount(element);
    return element;
};

afterEach(() => {
    app?.unmount();
    app = undefined;
    document.body.innerHTML = ``;
});

const percent = (style: string, property: string): number => Number(new RegExp(`${property}:\\s*([\\d.]+)%`).exec(style)?.[1] ?? Number.NaN);

describe(`UsageColumnChart`, () => {
    const series = [
        bucket(`2026-07-20`, 0, [
            { key: `claude`, value: 0 },
            { key: `codex`, value: 0 },
        ]),
        bucket(`2026-07-21`, 4, [
            { key: `claude`, value: 3 },
            { key: `codex`, value: 1 },
        ]),
        bucket(`2026-07-22`, 7, [
            { key: `claude`, value: 7 },
            { key: `codex`, value: 0 },
        ]),
    ];
    const columnsOf = (element: HTMLElement): Element[] => [...element.querySelectorAll(`.max-w-6`)];

    it(`scales columns against the axis top, never against the tallest column`, () => {
        const element = mount(UsageColumnChart, { series, providers: [`claude`, `codex`] });
        // niceMax(7) = 8, so $7 is 87.5% tall, not 100% (which scaling to the leader would give).
        expect(columnsOf(element).map((node) => percent(node.getAttribute(`style`) ?? ``, `height`))).toEqual([0, 50, 87.5]);
    });

    it(`stacks bottom-up in slot order, so the first provider sits on the baseline`, () => {
        const element = mount(UsageColumnChart, { series, providers: [`claude`, `codex`] });
        const segments = [...(columnsOf(element)[1]?.children ?? [])]; // the $4 column, the only one with two segments
        expect(segments).toHaveLength(2);
        // A flex column paints its first child at the top, so DOM order is top-down: codex above claude.
        expect(segments[0]?.getAttribute(`style`)).toContain(`--color-series-2`);
        expect(segments[1]?.getAttribute(`style`)).toContain(`--color-series-1`);
        // Only the topmost segment carries the rounded data-end; the baseline stays square.
        expect(segments[0]?.classList.contains(`rounded-t-xs`)).toBe(true);
        expect(segments[1]?.classList.contains(`rounded-t-xs`)).toBe(false);
    });

    it(`draws no segment at all for a period nothing ran: a gap, not a zero-height sliver`, () => {
        const element = mount(UsageColumnChart, { series, providers: [`claude`, `codex`] });
        expect(columnsOf(element)[0]?.children).toHaveLength(0);
    });

    it(`never emits a NaN dimension, whatever the totals are`, () => {
        const element = mount(UsageColumnChart, { series, providers: [`claude`, `codex`] });
        expect(element.innerHTML).not.toContain(`NaN`);
    });

    it(`names each period for a screen reader with its figure and, past one provider, every provider's`, () => {
        const element = mount(UsageColumnChart, { series, providers: [`claude`, `codex`] });
        const names = [...element.querySelectorAll(`[role="img"]`)].map((node) => node.getAttribute(`aria-label`));
        expect(names[1]).toBe(`2026-07-21: $4.00, Claude Code $3.00, Codex $1.00`);
        expect(names[0]).toBe(`2026-07-20: $0.00`);
    });

    it(`labels the ends of the axis and its middle, not every column`, () => {
        const element = mount(UsageColumnChart, { series, providers: [`claude`] });
        const ticks = element.querySelector(`.ml-13`);
        expect([...(ticks?.children ?? [])].map((node) => node.textContent)).toEqual([`2026-07-20`, `2026-07-21`, `2026-07-22`]);
    });

    it(`draws the window's average as a line once there are periods to average`, () => {
        const element = mount(UsageColumnChart, { series, providers: [`claude`] });
        const line = element.querySelector(`.border-dashed`);
        // ($0 + $4 + $7) / 3 periods = $3.67, on an $8 axis.
        expect(percent(line?.getAttribute(`style`) ?? ``, `bottom`)).toBeCloseTo((11 / 3 / 8) * 100);
        expect(line?.textContent).toContain(`$3.67`);
    });

    it(`says which period is pointed at, pins one on a press, and lets go of a pressed one`, () => {
        const pointed: (number | undefined)[] = [];
        const pins: (number | undefined)[] = [];
        const element = mount(UsageColumnChart, {
            series,
            providers: [`claude`],
            pinned: 2,
            onPoint: (index: number | undefined) => pointed.push(index),
            onPin: (index: number | undefined) => pins.push(index),
        });
        const columns = [...element.querySelectorAll(`[role="img"]`)];
        columns[1]?.dispatchEvent(new Event(`pointerenter`));
        (columns[1] as HTMLElement).click();
        (columns[2] as HTMLElement).click();
        expect(pointed).toEqual([1]);
        expect(pins).toEqual([1, undefined]);
    });

    it(`walks the periods by keyboard and pins the one walked to`, () => {
        const pointed: (number | undefined)[] = [];
        const pins: (number | undefined)[] = [];
        const element = mount(UsageColumnChart, {
            series,
            providers: [`claude`],
            active: 1,
            onPoint: (index: number | undefined) => pointed.push(index),
            onPin: (index: number | undefined) => pins.push(index),
        });
        const plot = element.querySelector(`[role="group"]`)!;
        for (const key of [`ArrowRight`, `ArrowLeft`, `End`, `Enter`]) {
            plot.dispatchEvent(new KeyboardEvent(`keydown`, { key, bubbles: true }));
        }
        expect(pointed).toEqual([2, 0, 2]);
        expect(pins).toEqual([1]);
    });
});
