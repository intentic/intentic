import type { TurnExperiment, TurnMetricReading } from "@intentic/sandbox-contract/schemas/settings";
import { headlineOf, outcomeOf, tableOf } from "./experimentReadings";

const reading = (overrides: Partial<TurnMetricReading> = {}): TurnMetricReading => ({
    metric: `callsBeforeTarget`,
    on: { turns: 133, mean: 3.2 },
    off: { turns: 14, mean: 6.4 },
    ...overrides,
});
const experiment = (readings: TurnMetricReading[], overrides: Partial<TurnExperiment> = {}): TurnExperiment => ({
    metrics: [readings[0] ?? reading(), ...readings.slice(1)],
    minTurns: 30,
    ...overrides,
});

it.each<[string, Partial<TurnMetricReading>, number | undefined, object]>([
    [`a drop, with the range around it`, { deltaPct: -63.7, marginPct: 29.6, saved: 388.4 }, undefined, { kind: `lower`, pct: 64, low: 34, high: 93, saved: 388 }],
    [`a rise, with no saving to claim`, { deltaPct: 7, marginPct: 3, saved: -12 }, undefined, { kind: `higher`, pct: 7, low: 4, high: 10 }],
    [`a range that never crosses zero`, { deltaPct: -5, marginPct: 5 }, undefined, { kind: `lower`, pct: 5, low: 0, high: 10 }],
    [`a margin with no delta as unclear`, { marginPct: 19.5, controlTurnsNeeded: 312 }, undefined, { kind: `unclear`, within: 20, needed: 312 }],
    [`no margin yet as early, counted by the smaller group`, {}, 30, { kind: `early`, have: 14, need: 30 }],
])(`outcomeOf reads %s`, (_what, over, minimum, outcome) => {
    expect(outcomeOf(reading(over), minimum)).toEqual(outcome as ReturnType<typeof outcomeOf>);
});

describe(`tableOf`, () => {
    // The calls before the edited file are read only on turns that edited, so that row stands on fewer than the table.
    it(`gives each row the samples it stands on, not the table's`, () => {
        const table = tableOf(
            experiment(
                [
                    reading({ metric: `openedWithListing`, on: { turns: 29, mean: 0.3 }, off: { turns: 27, mean: 0.2 } }),
                    reading({ metric: `callsBeforeTarget`, on: { turns: 16, mean: 84.1 }, off: { turns: 19, mean: 52.1 } }),
                ],
                { sampleUnit: `opening turns` },
            ),
        );
        expect(table).toMatchObject({ unit: `conversations`, on: 29, off: 27 });
        expect(table?.rows.map((row) => [row.samples, row.outcome])).toEqual([
            [{ on: 29, off: 27 }, { kind: `early`, have: 27, need: 30 }],
            [{ on: 16, off: 19 }, { kind: `early`, have: 16, need: 30 }],
        ]);
    });

    it(`carries an earlier comparison only where it answered something`, () => {
        const before = (metrics: TurnMetricReading[]) => tableOf(experiment([reading()], { previous: { from: 1000, to: 2000, metrics } }))?.previous;
        expect(before([reading({ deltaPct: -45, marginPct: 20 })])).toMatchObject({ from: 1000, to: 2000, rows: [{ outcome: { kind: `lower`, pct: 45 } }] });
        expect(before([])).toBeUndefined();
    });
});

describe(`headlineOf`, () => {
    const rise = reading({ metric: `failedCalls`, deltaPct: 12, marginPct: 4 });

    it(`picks the biggest measured drop, else a rise, so a cost is not hidden behind "no difference"`, () => {
        const small = reading({ metric: `openedWithListing`, deltaPct: -20, marginPct: 5 });
        const big = reading({ metric: `callsBeforeTarget`, deltaPct: -45, marginPct: 9 });
        expect(headlineOf(tableOf(experiment([reading({ marginPct: 10 }), rise, small, big])))?.row).toMatchObject({ key: `callsBeforeTarget`, outcome: { pct: 45 } });
        expect(headlineOf(tableOf(experiment([reading({ marginPct: 10 }), rise])))?.row.outcome.kind).toBe(`higher`);
    });

    it(`keeps the earlier comparison's answer while a restarted one has none, with that comparison's sample`, () => {
        const earlier = reading({ metric: `failedCalls`, deltaPct: -31, marginPct: 8, on: { turns: 84, mean: 3.2 }, off: { turns: 21, mean: 6.4 } });
        const table = tableOf(experiment([reading({ on: { turns: 5, mean: 3.2 }, off: { turns: 2, mean: 6.4 } })], { previous: { from: 1, to: 2, metrics: [earlier] } }));
        expect(headlineOf(table)).toMatchObject({ row: { key: `failedCalls`, outcome: { kind: `lower`, pct: 31 } }, on: 84, off: 21 });
    });
});
