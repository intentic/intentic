import { installPerfReporter, recordPerf, resetPerf, stalledPaths } from "./perf";

// `stalledPaths` is what the connecting gate turns into an accusation ("this route is what you are waiting on"), so a
// wrong op, window or threshold here names an innocent path on a screen somebody is reading during an outage.

beforeEach(() => {
    resetPerf();
    // Slow spans warn by design; the suite is not the place to read them.
    jest.spyOn(console, `warn`).mockImplementation(() => {});
});

afterEach(() => {
    jest.restoreAllMocks();
});

it(`names the daemon paths that ran out their deadline within the window, worst first`, () => {
    recordPerf(`rpc.request`, 45_001, { path: `/x/acme.one/slow` });
    recordPerf(`rpc.request`, 45_002, { path: `/x/acme.two/slower` });
    recordPerf(`rpc.request`, 45_003, { path: `/x/acme.two/slower` });
    // Merely slow, spent in this tab, or naming nothing.
    recordPerf(`rpc.request`, 44_999, { path: `/nearly/there` });
    recordPerf(`query.fetch`, 90_000, { path: `/not/a/request` });
    recordPerf(`rpc.request`, 45_000, { method: `GET` });
    expect(stalledPaths(45_000, 60_000)).toEqual([`/x/acme.two/slower`, `/x/acme.one/slow`]);
    expect(stalledPaths(45_000, 60_000, Date.now() + 61_000)).toEqual([]);
});

it(`reports a span past its budget with its own fields and the build it ran on, and nothing under it`, () => {
    const reported: Record<string, string | number | boolean>[] = [];
    installPerfReporter((_op, _ms, fields) => void reported.push(fields));
    recordPerf(`boot`, 1_000, {});
    recordPerf(`boot`, 8_000, { route: `inside:agents` });
    installPerfReporter(() => {});
    expect(reported).toEqual([expect.objectContaining({ op: `boot`, mode: `dev`, route: `inside:agents` })]);
});
