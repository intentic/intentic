import { recordPerf, requestRoute, resetPerf, takeRequestTally } from "./perf";
import { requestRateFields, startRequestRateReports, type ReportFields } from "./requestRate";

test("a request is tallied by its route, with the ids in its path folded out", () => {
    expect(requestRoute(`GET`, `/agents/coral-moth-xd28/diff`)).toBe(`GET /agents/:id/diff`);
    expect(requestRoute(`POST`, `/usage/plan-limits/refresh`)).toBe(`POST /usage/plan-limits/refresh`);
});

test("the tally counts daemon calls only, and a take zeroes it", () => {
    resetPerf();
    recordPerf(`rpc.request`, 12, { path: `/agents/sub-true-gale-jcu5/diff`, method: `GET` });
    recordPerf(`rpc.request`, 30, { path: `/agents/coral-moth-xd28/diff`, method: `GET` });
    recordPerf(`query.fetch`, 30, { key: `agents` });
    expect([...takeRequestTally()]).toEqual([[`GET /agents/:id/diff`, 2]]);
    expect(takeRequestTally().size).toBe(0);
});

test("a period's report names the window, its rate and its busiest routes", () => {
    const tally = new Map([
        [`GET /chores`, 4],
        [`GET /ci/runs`, 18],
    ]);
    expect(requestRateFields(tally, 2 * 60_000, `floating:chat`)).toEqual({
        window: `floating:chat`,
        minutes: 2,
        requests: 22,
        perMinute: 11,
        routes: `GET /ci/runs ×18, GET /chores ×4`,
    });
    expect(requestRateFields(new Map(), 60_000, `main`)).toBeUndefined();
});

test("a window that makes no call arms no clock, and one that does reports its period once", () => {
    jest.useFakeTimers();
    try {
        resetPerf();
        const reports: ReportFields[] = [];
        startRequestRateReports(`main`, () => ({ visible: true }), (fields) => reports.push(fields));

        jest.advanceTimersByTime(60 * 60_000);
        expect(jest.getTimerCount()).toBe(0);
        expect(reports).toEqual([]);

        recordPerf(`rpc.request`, 12, { path: `/ci/runs`, method: `GET` });
        recordPerf(`rpc.request`, 12, { path: `/ci/runs`, method: `GET` });
        expect(jest.getTimerCount()).toBe(1);
        jest.advanceTimersByTime(11 * 60_000);
        expect(reports).toEqual([{ window: `main`, minutes: 11, requests: 2, perMinute: 0.2, routes: `GET /ci/runs ×2`, visible: true }]);

        jest.advanceTimersByTime(60 * 60_000);
        expect(jest.getTimerCount()).toBe(0);
        expect(reports).toHaveLength(1);
    } finally {
        jest.useRealTimers();
    }
});

test("a window going out of sight reports its period then, and runs no clock until it is seen again", () => {
    jest.useFakeTimers();
    try {
        resetPerf();
        const reports: ReportFields[] = [];
        const rates = startRequestRateReports(`main`, () => ({}), (fields) => reports.push(fields));
        recordPerf(`rpc.request`, 12, { path: `/ci/runs`, method: `GET` });
        jest.advanceTimersByTime(60_000);

        rates.hidden();
        expect(reports).toEqual([{ window: `main`, minutes: 1, requests: 1, perMinute: 1, routes: `GET /ci/runs ×1` }]);
        // Its presence going away, asked on the way out: tallied, but no period starts out of sight.
        recordPerf(`rpc.request`, 12, { path: `/presence`, method: `POST` });
        expect(jest.getTimerCount()).toBe(0);
        jest.advanceTimersByTime(60 * 60_000);
        expect(reports).toHaveLength(1);

        rates.shown();
        expect(jest.getTimerCount()).toBe(1);
        jest.advanceTimersByTime(11 * 60_000);
        expect(reports.at(-1)?.[`routes`]).toBe(`POST /presence ×1`);
    } finally {
        jest.useRealTimers();
    }
});
