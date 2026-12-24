import { windowsOf } from "@intentic/sandbox-contract/models/plan-pools";
import { readZaiUsage, zaiUsageGroups } from "./zai-usage.js";

/* Z.ai's quota answer in the shape its plan's published usage tools read: one row per pool, a window's length as a count of
   a unit, resets in milliseconds. */

const NOW = Date.parse("2026-12-23T12:00:00Z");
const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;

const FIVE_HOURS = { type: "CREDIT_LIMIT", unit: 3, number: 5, usage: 12_000, currentValue: 4_500, remaining: 7_500, percentage: 38, nextResetTime: NOW + 2 * HOUR_MS };
const WEEK = { type: "CREDIT_LIMIT", unit: 6, number: 1, usage: 60_000, currentValue: 16_500, remaining: 43_500, percentage: 28, nextResetTime: NOW + 3 * DAY_MS };
const WEB_TOOLS = {
    type: "TIME_LIMIT",
    unit: 5,
    number: 1,
    usage: 1_000,
    currentValue: 1_000,
    remaining: 0,
    percentage: 100,
    nextResetTime: NOW + 20 * DAY_MS,
    usageDetails: [{ modelCode: "search-prime", usage: 1_000 }],
};

const answer = (...limits: unknown[]) => ({ code: 200, msg: "Operation successful", success: true, data: { level: "pro", limits } });
const windows = (...limits: unknown[]) =>
    windowsOf({ groups: zaiUsageGroups(answer(...limits), NOW) }).map(({ id, utilization, resetsAt }) => [id, utilization, resetsAt]);
const seconds = (ms: number): number => ms / 1000;

test("a plan reads as five hours inside a week, which every model spends", () => {
    expect(zaiUsageGroups(answer(FIVE_HOURS, WEEK), NOW)).toEqual([
        {
            id: "plan",
            gates: "all",
            windows: [
                { id: "plan:7d", utilization: 28, resetsAt: seconds(WEEK.nextResetTime), periodSeconds: 604_800, gates: "all" },
                { id: "plan:5h", utilization: 38, resetsAt: seconds(FIVE_HOURS.nextResetTime), periodSeconds: 18_000, gates: "all", within: "plan:7d" },
            ],
        },
    ]);
});

test("a plan metered in tokens reads the same, and one from before the week has its five hours alone", () => {
    expect(windows({ ...FIVE_HOURS, type: "TOKENS_LIMIT" }, { ...WEEK, type: "TOKENS_LIMIT" })).toEqual(windows(FIVE_HOURS, WEEK));
    expect(windows({ ...FIVE_HOURS, type: "TOKENS_LIMIT" })).toEqual([["plan:5h", 38, seconds(FIVE_HOURS.nextResetTime)]]);
});

// Its name reads as the five-hour window; it is the month of web-tool calls, and a turn runs on without it.
test("TIME_LIMIT is the month of web tools: shown, and holding no model", () => {
    const groups = zaiUsageGroups(answer(WEB_TOOLS, FIVE_HOURS), NOW);
    expect(groups.map(({ id, gates }) => [id, gates])).toEqual([
        ["web-tools", "none"],
        ["plan", "all"],
    ]);
    expect(windowsOf({ groups })).toMatchObject([
        { id: "web-tools:1mo", utilization: 100, gates: "none" },
        { id: "plan:5h", utilization: 38, gates: "all" },
    ]);
    // Alone it says nothing of what a turn has left.
    expect(zaiUsageGroups(answer(WEB_TOOLS), NOW)).toEqual([]);
});

test("a reset a window cannot have is left out, and so is one it has not named", () => {
    expect(windows({ ...FIVE_HOURS, nextResetTime: NOW + 6 * DAY_MS }, WEEK)).toEqual([
        ["plan:7d", 28, seconds(WEEK.nextResetTime)],
        ["plan:5h", 38, undefined],
    ]);
    expect(windows({ ...FIVE_HOURS, percentage: 0, nextResetTime: undefined })).toEqual([["plan:5h", 0, undefined]]);
    // A window that has just opened resets its whole length away, a little more by this clock.
    expect(windows({ ...FIVE_HOURS, nextResetTime: NOW + 5 * HOUR_MS + 20_000 })).toEqual([["plan:5h", 38, seconds(NOW + 5 * HOUR_MS + 20_000)]]);
});

test("a row with no percent is read from its counts, one past its cap is full, and one with neither is no reading", () => {
    expect(windows({ ...FIVE_HOURS, percentage: undefined })).toEqual([["plan:5h", 37.5, seconds(FIVE_HOURS.nextResetTime)]]);
    expect(windows({ ...FIVE_HOURS, percentage: 104 })[0]?.[1]).toBe(100);
    expect(windows({ ...FIVE_HOURS, percentage: undefined, currentValue: undefined })).toEqual([]);
});

test("rows this build does not know: another kind is skipped, another length keeps its figure and states none", () => {
    expect(windows({ ...FIVE_HOURS, type: "SEAT_LIMIT" })).toEqual([]);
    expect(windows({ ...FIVE_HOURS, unit: 9 }, { ...WEEK, unit: 9, number: 2 }).map(([id, used]) => [id, used])).toEqual([
        ["plan:9x5", 38],
        ["plan:9x2", 28],
    ]);
    expect(zaiUsageGroups("nothing of the kind", NOW)).toEqual([]);
});

/* --- over HTTP -------------------------------------------------------------------------------------------- */

const read = async (body: unknown, base = "https://api.z.ai/api/coding/paas/v4") => {
    const calls: { url: string; authorization: string | null }[] = [];
    const observed: string[] = [];
    // SAFETY: the reader passes a URL string and an init, and reads only the answer's status and body.
    const fetchFn = (async (url: string, init?: RequestInit) => {
        calls.push({ url, authorization: new Headers(init?.headers).get("authorization") });
        return Response.json(body);
    }) as unknown as typeof fetch;
    const reading = await readZaiUsage({ apiKey: "id.secret", base, fetchFn, watch: { observe: (endpoint) => void observed.push(endpoint), disagree: () => {}, omits: () => {} } });
    return { reading, calls, observed };
};

test("each estate is asked on its own host, with the key as it is", async () => {
    const international = await read(answer(FIVE_HOURS));
    expect(international.calls).toEqual([{ url: "https://api.z.ai/api/monitor/usage/quota/limit", authorization: "id.secret" }]);
    expect(international.reading.groups).toHaveLength(1);
    expect(international.observed).toEqual(["zai:quota/limit"]);
    const mainland = await read(answer(FIVE_HOURS), "https://open.bigmodel.cn/api/coding/paas/v4");
    expect(mainland.calls[0]?.url).toBe("https://open.bigmodel.cn/api/monitor/usage/quota/limit");
});

// Observed on api.z.ai and open.bigmodel.cn, 2026-12-23: the status line says 200 whatever was refused.
test("a refusal inside a 200 is a failed read that says why, never an empty plan", async () => {
    const refused = async (body: unknown) => (await read(body)).reading;
    expect(await refused({ code: 1000, msg: "身份验证失败。", success: false })).toEqual({ groups: [], failure: "Z.ai no longer accepts this account's key" });
    expect(await refused({ code: 500, msg: "当前用户不存在coding plan", success: false })).toEqual({ groups: [], failure: "this account has no GLM Coding Plan" });
    expect(await refused({ code: 1234, msg: "Service busy", success: false })).toEqual({ groups: [], failure: "Service busy" });
    expect(await refused({ code: 1234, success: false })).toEqual({ groups: [], failure: "Z.ai answered error 1234" });
    expect(await refused(answer())).toEqual({ groups: [], failure: "the answer carried no plan limits" });
    // What was refused is not what the endpoint's answers are made of.
    expect((await read({ code: 1000, msg: "身份验证失败。", success: false })).observed).toEqual([]);
});
