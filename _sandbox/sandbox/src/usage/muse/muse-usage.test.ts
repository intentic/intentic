import type { AllowanceGroup } from "@intentic/sandbox-contract/schemas/providers/plan-limits";
import { musePlanGroups, museSubscriptionGroups, readMuseUsage } from "./muse-usage.js";

// The two places Meta says what a Muse Code plan has left: what Muse Code tells a turn (camel case, milliseconds), and
// the answer that issues the key (snake case, seconds). The same plan reads the same from both.

const WINDOW_RESET = 1_798_050_000;
const WEEK_RESET = 1_798_300_000;

const SUBSCRIPTION = {
    tier: "plus",
    window: { used_percent: 34, window_duration_mins: 300, resets_at: WINDOW_RESET },
    weekly: { used_percent: 61, resets_at: WEEK_RESET },
};

const PLAN: AllowanceGroup[] = [
    {
        id: "plan",
        gates: "all",
        windows: [
            { id: "plan:7d", utilization: 61, resetsAt: WEEK_RESET, periodSeconds: 604_800, gates: "all" },
            { id: "plan:5h", utilization: 34, resetsAt: WINDOW_RESET, periodSeconds: 18_000, gates: "all", within: "plan:7d" },
        ],
    },
];

test("both answers read as the same five hours inside a week", () => {
    expect(museSubscriptionGroups(SUBSCRIPTION)).toEqual(PLAN);
    expect(
        musePlanGroups({
            window: { usedPercent: 34, windowDurationMins: 300, resetsAtMs: WINDOW_RESET * 1000 + 250 },
            weekly: { usedPercent: 61, resetsAtMs: WEEK_RESET * 1000 },
        }),
    ).toEqual(PLAN);
});

test("a pool counted past its end is full, and one not started yet names no reset", () => {
    const [group] = musePlanGroups({ window: { usedPercent: 0, windowDurationMins: 300, resetsAtMs: 0 }, weekly: { usedPercent: 112, resetsAtMs: WEEK_RESET * 1000 } });
    expect(group?.windows.map(({ id, utilization, resetsAt }) => [id, utilization, resetsAt])).toEqual([
        ["plan:7d", 100, WEEK_RESET],
        ["plan:5h", 0, undefined],
    ]);
});

test("a half that is missing costs its own ring alone", () => {
    expect(museSubscriptionGroups({ weekly: SUBSCRIPTION.weekly })[0]?.windows.map(({ id }) => id)).toEqual(["plan:7d"]);
    expect(museSubscriptionGroups("nothing of the kind")).toEqual([]);
});

/* --- at rest ---------------------------------------------------------------------------------------------- */

const read = async (body: unknown) => {
    const calls: { url: string; method: string | undefined; headers: Headers; body: unknown }[] = [];
    const observed: unknown[] = [];
    // SAFETY: the reader passes a URL string and an init, and reads only the answer's status and body.
    const fetchFn = (async (url: string, init?: RequestInit) => {
        calls.push({ url, method: init?.method, headers: new Headers(init?.headers), body: init?.body });
        return Response.json(body);
    }) as unknown as typeof fetch;
    const reading = await readMuseUsage({
        signInToken: "dca:token",
        url: "https://api.meta.test/muse-code/key",
        userAgent: "muse-code/1.0.2",
        fetchFn,
        watch: { observe: (_endpoint, answer) => void observed.push(answer), disagree: () => {}, omits: () => {} },
    });
    return { reading, calls, observed };
};

const KEY_ANSWER = { api_key: "LLM|minted-key", user_email: "someone@example.com", is_subs_active: true, require_payment: false };

test("the key endpoint is asked with the sign-in's token, and only the plan's part of its answer is kept", async () => {
    const { reading, calls, observed } = await read({ ...KEY_ANSWER, subs_usage: SUBSCRIPTION });
    expect(reading).toEqual({ groups: PLAN });
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ url: "https://api.meta.test/muse-code/key", method: "POST", body: `{"onboard":false}` });
    expect(calls[0]?.headers.get("authorization")).toBe("Bearer dca:token");
    // The answer watch keeps samples on disk: the key and the address beside the figures never reach it.
    expect(observed).toEqual([{ subs_usage: SUBSCRIPTION }]);
});

// Meta leaves the figures out until the plan is used in a new window. Read as zero, a week nearly spent would look free.
test("an idle plan's answer is no reading rather than an unused one", async () => {
    const idle = { groups: [], failure: "Meta names no usage until the plan is used in a new window" };
    expect((await read(KEY_ANSWER)).reading).toEqual(idle);
    expect((await read({ ...KEY_ANSWER, subs_usage: null })).reading).toEqual(idle);
    expect((await read(KEY_ANSWER)).observed).toEqual([]);
});

test("an account with no plan, and an answer of another shape, each say so", async () => {
    const lapsed = { groups: [], failure: "this account has no active Muse Code plan" };
    expect((await read({ ...KEY_ANSWER, require_payment: true })).reading).toEqual(lapsed);
    expect((await read({ ...KEY_ANSWER, is_subs_active: false })).reading).toEqual(lapsed);
    const unread = { groups: [], failure: "the answer carried no plan limits" };
    expect((await read([])).reading).toEqual(unread);
    expect((await read({ ...KEY_ANSWER, subs_usage: { tier: "plus" } })).reading).toEqual(unread);
});
