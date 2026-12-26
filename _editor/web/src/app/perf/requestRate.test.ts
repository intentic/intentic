import { recordPerf, resetPerf } from "./perf";
import { type ReportFields, startRequestRateReports } from "./requestRate";

const reports: ReportFields[] = [];
beforeEach(() => {
    jest.useFakeTimers();
    resetPerf();
    reports.length = 0;
});
afterEach(() => {
    jest.useRealTimers();
});

test("a window that makes no call arms no clock, and one that does reports its period once", () => {
    startRequestRateReports(
        `main`,
        () => ({ visible: true }),
        (fields) => reports.push(fields),
    );

    jest.advanceTimersByTime(60 * 60_000);
    expect(jest.getTimerCount()).toBe(0);
    expect(reports).toEqual([]);

    // Tallied by route, the ids in a path folded out, daemon calls only.
    recordPerf(`rpc.request`, 12, { path: `/usage/plan-limits/refresh`, method: `POST` });
    recordPerf(`rpc.request`, 12, { path: `/agents/coral-moth-xd28/diff`, method: `GET` });
    recordPerf(`rpc.request`, 12, { path: `/agents/sub-true-gale-jcu5/diff`, method: `GET` });
    recordPerf(`query.fetch`, 30, { key: `agents` });
    expect(jest.getTimerCount()).toBe(1);
    jest.advanceTimersByTime(11 * 60_000);
    expect(reports).toEqual([
        {
            window: `main`,
            minutes: 11,
            requests: 3,
            perMinute: 0.3,
            routes: `GET /agents/:id/diff ×2, POST /usage/plan-limits/refresh ×1`,
            visible: true,
        },
    ]);

    jest.advanceTimersByTime(60 * 60_000);
    expect(jest.getTimerCount()).toBe(0);
    expect(reports).toHaveLength(1);
});

test("a window going out of sight reports its period then, and runs no clock until it is seen again", () => {
    const rates = startRequestRateReports(
        `main`,
        () => ({}),
        (fields) => reports.push(fields),
    );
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
});
