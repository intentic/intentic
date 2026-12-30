import type { BacklogSummary } from "@intentic/sandbox-contract/schemas/backlogs";
import { leftOf, onBoard, paceOf, standingOf, underWay } from "./backlogStanding";

const NOW = Date.parse(`2026-12-30T12:00:00Z`);

const list = (over: Partial<BacklogSummary> = {}): BacklogSummary => ({
    id: `videos`,
    title: `Videos`,
    batch: 5,
    order: `oldest`,
    pace: { kind: `off` },
    counts: { waiting: 10, working: 0, done: 0, nothing: 0, ask: 0 },
    groups: [],
    months: [],
    batchNow: [],
    ...over,
});
const batchNow = [
    { id: `a`, title: `A`, state: `done` as const },
    { id: `b`, title: `B`, state: `ask` as const },
    { id: `c`, title: `C`, state: `working` as const },
];

test(`a batch says how far it is, and whether it is the last`, () => {
    expect(standingOf(list({ batchNow, pace: { kind: `going` } }), NOW)).toEqual({ kind: `running`, settled: 2, of: 3, last: false });
    expect(standingOf(list({ batchNow }), NOW)).toMatchObject({ last: true });
    expect(standingOf(list({ batchNow, pace: { kind: `going`, until: { kind: `batches`, left: 1 } } }), NOW)).toMatchObject({ last: true });
    expect(standingOf(list({ batchNow, pace: { kind: `daily`, at: `08:00` } }), NOW)).toMatchObject({ last: false });
});

test(`between batches it is on its way, at a time, caught up or off`, () => {
    expect(standingOf(list({ pace: { kind: `going` }, nextAt: NOW }), NOW)).toEqual({ kind: `soon` });
    expect(standingOf(list({ pace: { kind: `daily`, at: `08:00` }, nextAt: NOW + 3_600_000 }), NOW)).toEqual({ kind: `waits`, at: NOW + 3_600_000 });
    const none = { waiting: 0, working: 0, done: 3, nothing: 0, ask: 0 };
    expect(standingOf(list({ pace: { kind: `going` }, counts: none }), NOW)).toEqual({ kind: `caughtUp` });
    expect(standingOf(list(), NOW)).toEqual({ kind: `off` });
    expect([list({ batchNow }), list({ pace: { kind: `going` }, nextAt: NOW }), list()].map((one) => underWay(standingOf(one, NOW)))).toEqual([true, true, false]);
    expect([list(), list({ counts: none }), list({ counts: none, pace: { kind: `going` } })].map(onBoard)).toEqual([true, false, true]);
});

test(`what is left counts to the month the run ends with`, () => {
    const months = [
        { month: `2026-06`, waiting: 2, settled: 9 },
        { month: `2026-07`, waiting: 4, settled: 0 },
        { month: `2026-08`, waiting: 7, settled: 0 },
    ];
    const counts = { waiting: 12, working: 1, done: 9, nothing: 0, ask: 0 };
    expect(leftOf(list({ months, counts, pace: { kind: `going` } }))).toBe(12);
    expect(leftOf(list({ months, counts, pace: { kind: `going`, until: { kind: `month`, month: `2026-07` } } }))).toBe(5);
});

test(`a press on the pace it has already keeps its hour and its end`, () => {
    const going = { kind: `going`, until: { kind: `batches`, left: 3 } } as const;
    expect(paceOf(`going`, going)).toBe(going);
    expect(paceOf(`daily`, going)).toEqual({ kind: `daily`, at: `08:00` });
    expect(paceOf(`going`, { kind: `daily`, at: `09:00` })).toEqual({ kind: `going` });
});
