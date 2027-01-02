import { type BacklogSummary, deriveStanding } from "@intentic/sandbox-contract/schemas/backlogs";
import { leftOf, onBoard, paceOf, standingOf, underWay } from "./backlogStanding";

const NOW = Date.parse(`2026-12-30T12:00:00Z`);

const list = (over: Partial<BacklogSummary> = {}): BacklogSummary => {
    const base = {
        id: `videos`,
        title: `Videos`,
        batch: 5,
        order: `oldest` as const,
        pace: { kind: `off` as const },
        counts: { waiting: 10, working: 0, done: 0, nothing: 0, ask: 0 },
        groups: [],
        months: [],
        batchNow: [],
        ...over,
    };
    return { ...base, standing: over.standing ?? deriveStanding(base, NOW) };
};
const batchNow = [
    { id: `a`, title: `A`, state: `done` as const },
    { id: `b`, title: `B`, state: `ask` as const },
    { id: `c`, title: `C`, state: `working` as const },
];

test(`a batch says how far it is and whether it is the last while its turn runs`, () => {
    expect(deriveStanding(list({ batchNow, pace: { kind: `going` } }), NOW, { live: true })).toEqual({ kind: `running`, settled: 2, of: 3, last: false });
    expect(deriveStanding(list({ batchNow }), NOW, { live: true })).toMatchObject({ last: true });
    expect(deriveStanding(list({ batchNow, pace: { kind: `going`, until: { kind: `batches`, left: 1 } } }), NOW, { live: true })).toMatchObject({ last: true });
    expect(deriveStanding(list({ batchNow, pace: { kind: `daily`, at: `08:00` } }), NOW, { live: true })).toMatchObject({ last: false });
});

test(`a batch whose session holds after a wall is held, never running, even while its items stay in batchNow`, () => {
    const at = NOW + 2 * 3_600_000;
    const heldLimit = list({
        batchNow,
        standing: deriveStanding(list({ batchNow }), NOW, { live: false, next: { kind: `rerun`, at } }),
    });
    // The exact regression: batchNow is still non-empty, but the summary's standing is the session's hold.
    expect(standingOf(heldLimit, NOW)).toEqual({ kind: `held`, settled: 2, of: 3, next: { kind: `rerun`, at } });
    expect(underWay(standingOf(heldLimit, NOW))).toBe(false);

    const heldPress = deriveStanding(list({ batchNow }), NOW, { live: false });
    expect(heldPress).toEqual({ kind: `held`, settled: 2, of: 3 });
    expect(underWay(heldPress)).toBe(false);
});

test(`standingOf reads the daemon's standing for an open batch and the clock between batches`, () => {
    const running = list({ batchNow, standing: { kind: `running`, settled: 2, of: 3, last: false } });
    expect(standingOf(running, NOW)).toMatchObject({ kind: `running` });
    expect(underWay(standingOf(running, NOW))).toBe(true);

    expect(standingOf(list({ pace: { kind: `going` }, nextAt: NOW }), NOW)).toEqual({ kind: `soon` });
    expect(standingOf(list({ pace: { kind: `daily`, at: `08:00` }, nextAt: NOW + 3_600_000 }), NOW)).toEqual({ kind: `waits`, at: NOW + 3_600_000 });
    const none = { waiting: 0, working: 0, done: 3, nothing: 0, ask: 0 };
    expect(standingOf(list({ pace: { kind: `going` }, counts: none }), NOW)).toEqual({ kind: `caughtUp` });
    expect(standingOf(list(), NOW)).toEqual({ kind: `off` });
    expect([list({ pace: { kind: `going` }, nextAt: NOW }), list()].map((one) => underWay(standingOf(one, NOW)))).toEqual([true, false]);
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
