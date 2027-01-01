import { RETRY_LADDER_TRIES, type TurnBreakPolicy } from "@intentic/sandbox-contract/schemas/turn-break";
import { AgentErrorCodeSchema } from "@intentic/sandbox-contract/events/agent-events";
import { type FailureCourse, failureCourseOf } from "@intentic/sandbox-contract/policy/failure-codes";
import { opt } from "../../../opt.js";
import type { LimitWay } from "../../models/limit-way.js";
import { OUTAGE_MAX_ATTEMPTS } from "../../../usage/serviceability/provider-health.js";
import {
    classifyFailure,
    ERROR_MESSAGE_CHARS,
    type ErrorFrame,
    childRerunAt,
    type FailureContext,
    type FailurePlan,
    type FailureQueries,
    type FailureWrite,
} from "./classify-failure.js";
import type { HeldReason } from "../turn/holds/held-turn.js";

const NOW = 1_800_000_000_000;
const NOW_S = NOW / 1000;
const HOUR_S = 3_600;
const input = { agent: "claude", harness: "native", prompt: "ship it", conversationId: "c-1" } as const;
const noConversation = { agent: "claude", harness: "native", prompt: "ship it" } as const;
// Whatever the turn is attributed to rides its refusal, the actor included.
const attribution = { account: "acct", actor: "ada@example.com" };
const standing = { state: "no-code", paths: [], check: undefined } as const;
const way: LimitWay = { standing, contextTokens: 9_000, handoffTokens: 1_200 };

interface Answers {
    readonly policy?: TurnBreakPolicy;
    readonly reopensAt?: number;
    readonly standing?: number;
    readonly way?: LimitWay;
    readonly made?: number;
    readonly rung?: number;
    readonly verifying?: readonly string[];
    readonly gateway?: "spent" | "throttled" | "benched";
    readonly tokenReplaced?: boolean;
}

// One frame classified on a conversation's answered turn on a Claude account; each case changes what it is about. `asked`
// is every question the classification put, by name.
const classify = async (event: ErrorFrame, change: Partial<FailureContext> = {}, answers: Answers = {}): Promise<FailurePlan & { readonly asked: readonly string[] }> => {
    const asked: string[] = [];
    const answer = <T>(question: string, value: T): T => {
        asked.push(question);
        return value;
    };
    const queries: FailureQueries = {
        breakPolicy: async (_conversationId, ending) => answer(`breakPolicy ${ending}`, answers.policy ?? "wait"),
        reopensAt: async ({ period }) => answer(period === undefined ? "reopensAt" : `reopensAt ${period}`, answers.reopensAt),
        standingReopensAt: async () => answer("standingReopensAt", answers.standing),
        limitWay: async ({ turn }) => answer("limitWay", turn.conversationId === undefined ? undefined : (answers.way ?? way)),
        stopLadder: () => answer("stopLadder", { made: answers.made ?? 0, nextAt: answers.rung }),
        awaitingVerification: async () => answer("awaitingVerification", answers.verifying ?? []),
        gatewayRefused: () => answers.gateway,
        tokenReplaced: async () => answers.tokenReplaced === true,
    };
    const context: FailureContext = {
        turn: input,
        turnId: "t-1",
        provider: "claude",
        model: "opus",
        account: "acct",
        attribution,
        sessionId: "s-1",
        answered: true,
        remint: undefined,
        limitReset: undefined,
        outage: undefined,
        standing,
        checklist: undefined,
        contextTokens: 9_000,
        now: NOW,
        ...change,
    };
    return { ...(await classifyFailure(event, context, queries)), asked };
};

const limit: ErrorFrame = { kind: "error", code: "rate_limit", message: "Claude usage limit reached." };
const died: ErrorFrame = { kind: "error", message: "the harness crashed" };
const overflow: ErrorFrame = { kind: "error", code: "context-overflow", message: "Prompt is too long" };
const token: ErrorFrame = { kind: "error", code: "claude-token-refused", message: "401 invalid bearer token" };
const outage: ErrorFrame = { kind: "error", code: "provider-outage", message: "overloaded" };
const flagged: ErrorFrame = { kind: "error", code: "safeguard-flagged", message: "flagged", refusal: { category: "cyber", resumeAt: "entry-7" } };

const refused = (kind: "limit" | "auth" | "entitlement", message: string, resetsAt?: number): FailureWrite[] => [
    { kind: "provider-refusal", provider: "claude", refusal: { at: NOW, kind, message, ...attribution, model: "opus", ...opt("resetsAt", resetsAt) } },
    { kind: "headroom-refresh", options: { scope: { providers: ["claude"], account: "acct" }, maxAgeMs: 0 } },
];
// The refusal a plan files, or undefined for none.
const filed = ({ writes }: FailurePlan) => writes.flatMap((write) => (write.kind === "provider-refusal" ? [{ resetsAt: undefined, ...write.refusal }] : []))[0];

describe("a spent allowance", () => {
    test("is held on its conversation, filed to its reset and offered, the stream's reset over the frame's own", async () => {
        const plan = await classify({ ...limit, resetsAt: 7 }, { limitReset: 1_900_000_000, run: "run-7" }, { reopensAt: 5 });
        expect(plan).toStrictEqual({
            frame: { ...limit, resetsAt: 1_900_000_000, held: { ran: true, contextTokens: 9_000, handoffTokens: 1_200 }, autoResume: "available" },
            writes: refused("limit", limit.message, 1_900_000_000),
            log: {
                level: "warn",
                message: "turn refused",
                fields: {
                    turnId: "t-1",
                    run: "run-7",
                    provider: "claude",
                    harness: "native",
                    code: "rate_limit",
                    model: "opus",
                    ...attribution,
                    conversationId: "c-1",
                    sessionId: "s-1",
                    reason: limit.message,
                },
            },
            held: { input, reason: "limit", sessionId: "s-1", ran: true, reopensAt: 1_900_000_000, ...way },
            asked: ["limitWay", "breakPolicy limit"],
        });
    });

    /* When it reopens, and what the refusal it files may stand on: only the provider's own word, never a snapshot's guess.
       2026-10-17: a Gemini quota and a Kimi window were each booked, or filed, at the loop's own retry instant and refused
       again when it came. 2026-10-19: a refusal naming no instant takes the standing word a sibling on the pool was told. */
    const kimi = "You've reached your 5-hour usage limit. Your quota will reset when the current 5-hour window ends.";
    test.each<[string, ErrorFrame, Answers, { booked: number | undefined; filed: number | undefined }]>([
        ["the frame's own instant, over the snapshot's", { ...limit, resetsAt: 7 }, { reopensAt: 5 }, { booked: 7, filed: 7 }],
        ["the snapshot's, which is never filed, over the standing word", limit, { reopensAt: 5, standing: 9 }, { booked: 5, filed: undefined }],
        ["the instant the vendor names, over the loop's floor", { ...limit, message: "Individual quota reached. Resets in 166h40m39s.", resetsAt: NOW_S + 900 }, { reopensAt: 5 }, { booked: NOW_S + 600_039, filed: NOW_S + 600_039 }],
        ["the reset of the pool the vendor names, later than the loop's floor", { ...limit, message: kimi, resetsAt: 1_800 }, { reopensAt: 7_200 }, { booked: 7_200, filed: 7_200 }],
        ["the standing word on the pool where nothing else knows", limit, { standing: 1_900_000_000 }, { booked: 1_900_000_000, filed: 1_900_000_000 }],
        ["nothing where nobody knows", limit, {}, { booked: undefined, filed: undefined }],
    ])("reopens at %s", async (_case, event, answers, at) => {
        const plan = await classify(event, {}, answers);
        expect({ booked: plan.frame.resetsAt, filed: filed(plan)?.resetsAt }).toEqual(at);
        expect(plan.held).toMatchObject({ reason: "limit", ...opt("reopensAt", at.booked) });
    });

    test("asks for the reset of the pool the sentence names by its length", async () => {
        expect((await classify({ ...limit, message: kimi })).asked).toContain(`reopensAt ${5 * HOUR_S}`);
    });

    /* A child's re-run, held to its horizon. 2026-10-17: one was booked against a quota reopening next week, its parent told
       not to hand the task on; the far reset is kept off the hold too, which the resume pass fires at whatever the frame said. */
    test.each([
        ["within its horizon is booked a little after the reset", 3 * HOUR_S, true],
        ["past its horizon is offered, never booked", 7 * HOUR_S, false],
    ])("a child's reset %s", async (_case, after, books) => {
        const resetsAt = NOW_S + after;
        const { frame, held } = await classify(limit, { childRerunHorizonMs: 6 * HOUR_S * 1000, limitReset: resetsAt }, { policy: "resend" });
        expect(frame.resetsAt).toBe(resetsAt);
        expect([frame.autoResume, frame.nextAt, held?.reopensAt]).toEqual(books ? ["scheduled", resetsAt, childRerunAt(resetsAt, "c-1")] : [undefined, undefined, undefined]);
        expect(held?.reason).toBe("limit");
    });

    test("siblings' re-runs are spread within half a minute, past the reset's own margin", () => {
        const spread = new Set(["sub-a", "sub-b", "sub-c", "sub-d", "sub-e"].map((id) => childRerunAt(1_000, id)));
        expect(spread.size).toBeGreaterThan(1);
        expect(Math.min(...spread)).toBeGreaterThanOrEqual(1_015);
        expect(Math.max(...spread)).toBeLessThanOrEqual(1_045);
    });

    const RESET = NOW_S + HOUR_S;
    test.each<[string, TurnBreakPolicy, number, LimitWay, Partial<ErrorFrame>]>([
        ["an armed conversation keeps the reset as its appointment", "resend", RESET, way, { autoResume: "scheduled", nextAt: RESET }],
        ["an unarmed one only offers", "wait", RESET, way, { autoResume: "available" }],
        ["a booked move is scheduled now, so it names no instant", "move", RESET, { ...way, move: { account: "sibling", carry: false } }, { autoResume: "scheduled", held: { ran: true, contextTokens: 9_000, handoffTokens: 1_200, moving: "sibling" } }],
        // The resume pass never fires at an instant already past when the turn was refused, so nothing promises it.
        ["a reset already past books nothing", "resend", NOW_S - 60, way, {}],
    ])("%s", async (_case, policy, limitReset, booked, dressed) => {
        const { frame } = await classify(limit, { limitReset }, { policy, way: booked });
        expect(frame).toStrictEqual({ ...limit, resetsAt: limitReset, held: { ran: true, contextTokens: 9_000, handoffTokens: 1_200 }, ...dressed });
    });

    // Held before anything went out (spent-door.ts): a refusal filed now would only push its reopening out.
    test("held at the door files nothing, and re-runs as turned away on the run it never sent", async () => {
        const plan = await classify({ ...limit, resetsAt: 1_900_000_000 }, { provider: "codex", account: undefined, attribution: {}, answered: false, door: true, run: "run-held" }, { gateway: "throttled" });
        expect(plan.writes).toStrictEqual([]);
        expect(plan.held).toMatchObject({ reason: "limit", ran: false, turnedAway: true, run: "run-held", reopensAt: 1_900_000_000 });
        expect(plan.frame).toMatchObject({ code: "rate_limit", held: { ran: false } });
    });
});

/* WHO A REFUSAL IS FILED AGAINST. Each row was once filed wrong: a team plan's window as a credit no reading answers held
   every Codex account a day (2026-10-19); Devin's one weekly quota under one of its models left the account reading open
   (2026-12-16); a routed turn's label read as an account since disconnected (2026-10-13); one account's plan hid a model on
   every account of the provider (2026-12-23); a dead key hid a model a working key then served (2026-11-06). */
describe("the refusal a frame files", () => {
    const planned: ErrorFrame = { kind: "error", code: "model-unavailable", message: "not on your plan" };
    test.each<[string, ErrorFrame, Partial<FailureContext>, Record<string, unknown> | undefined]>([
        ["a limit an admin raises, as one no reading measures", { ...limit, message: "You're out of usage. Switch to Auto or Composer 2.5, or ask your admin to increase your limit to continue." }, { provider: "cursor", model: "composer-2.5" }, { kind: "limit", unmetered: true, model: "composer-2.5" }],
        ["a free Grok account's cap, as one no reading measures", { ...limit, message: "You've used all the included free usage for model grok-4.7 for now. Usage resets over a rolling 24-hour window." }, { provider: "grok" }, { kind: "limit", unmetered: true }],
        ["Codex's admin wording, as a window a reading measures", { ...limit, message: "You’ve hit your usage limit. To get more access now, send a request to your admin or try again at 5:46 PM." }, { provider: "codex" }, { kind: "limit", unmetered: undefined, resetsAt: expect.any(Number) }],
        ["an allowance every model of the account shares, under no model", { ...limit, message: "Your weekly usage quota has been exhausted." }, { provider: "devin", model: "swe-2-flash-medium" }, { kind: "limit", account: "acct", model: undefined }],
        ["a routed turn's, under no account whatever label it rode under", limit, { provider: "codex", account: "codex-subscription", attribution: { account: "codex-subscription", actor: "agent:parent" } }, { kind: "limit", account: undefined, actor: "agent:parent" }],
        ["a vendor CLI loop's, under the sign-in it ran on", limit, { provider: "kimi", account: "cli-a", turn: { ...input, agent: "kimi", harness: "vendor" } }, { kind: "limit", account: "cli-a" }],
        ["a refused credential whose words are a spent allowance, as one", { ...token, message: "You've hit your usage limit" }, {}, { kind: "limit" }],
        ["an account refused outright, against the account", { kind: "error", code: "account-not-entitled", message: "[role_forbidden]" }, { provider: "cursor" }, { kind: "entitlement", account: "acct" }],
        ["a model off the plan, for the account whose plan it was", planned, { provider: "cursor" }, { kind: "plan", account: "acct", model: "opus" }],
        ["a model off the plan on a routed turn, for no account", planned, { provider: "codex", account: "codex-subscription" }, { kind: "plan", account: undefined, model: "opus" }],
        ["no model named files no plan refusal", planned, { model: "" }, undefined],
        ["a dead key is no model's refusal", { ...planned, message: "invalid x-api-key: the vendor refused the API key this chat runs on." }, {}, undefined],
        ["a key out of credit is no model's refusal", { ...planned, message: "The API key this chat runs on has no credit left (Credit balance is too low)." }, {}, undefined],
    ])("%s", async (_case, event, change, refusal) => {
        const plan = await classify(event, change);
        // Only the fields a row names: a key it names as undefined must be absent, or unset.
        const written: Record<string, unknown> | undefined = filed(plan);
        expect(written && Object.fromEntries(Object.keys(refusal ?? written).map((key) => [key, written[key]]))).toEqual(refusal);
        expect(plan.log.level).toBe("warn");
    });

    test("a switched-off seat is filed against the account too, after the provider's refusal", async () => {
        const plan = await classify({ kind: "error", code: "claude-not-entitled", message: "not enabled" });
        expect(plan.writes).toStrictEqual([...refused("entitlement", "not enabled"), { kind: "seat-refusal", account: "acct", reason: "not enabled" }]);
    });
});

/* The translator gateway files each routed refusal under the account that gave it (translator-gateway.ts). The turn's own
   copy, filed under no account, stood over every account of the provider and flip-flopped their verdicts (2026-11-08), and
   a throttle filed that way held all 31 Gemini accounts spent (2026-11-14). */
describe("a routed turn after the translator gateway's verdict", () => {
    const quota: ErrorFrame = { ...limit, message: "Individual quota reached. Please upgrade your subscription to increase your limits." };
    const routed: Partial<FailureContext> = { provider: "gemini", model: "gemini-3.8-flash-high", account: undefined, attribution: {}, limitReset: 1_900_000_000 };
    const reread: FailureWrite = { kind: "headroom-refresh", options: { scope: { providers: ["gemini"] }, maxAgeMs: 0 } };
    const copy: FailureWrite = {
        kind: "provider-refusal",
        provider: "gemini",
        refusal: { at: NOW, kind: "limit", message: quota.message, account: undefined, model: "gemini-3.8-flash-high", resetsAt: 1_900_000_000 },
    };
    test.each<[string, Answers, FailureWrite[]]>([
        ["filed it: only the re-read is owed", { gateway: "spent" }, [reread]],
        ["handed back its bench, on each account's row already: only the re-read", { gateway: "benched" }, [reread]],
        ["saw none of it: filed under no account", {}, [copy, reread]],
        ["saw a throttle, against the provider's own words for a spent allowance: filed", { gateway: "throttled" }, [copy, reread]],
    ])("the gateway %s", async (_case, answers, writes) => {
        const plan = await classify(quota, routed, answers);
        expect(plan.writes).toStrictEqual(writes);
        expect(plan.held).toMatchObject({ reason: "limit", reopensAt: 1_900_000_000 });
    });

    /* 2026-12-26: refused on two free ChatGPT accounts, the turn said 20 January, while the Team account beside them, not
       asked because its window was known to be shut, reopened that evening. */
    test.each<[string, string, Answers, number]>([
        ["the soonest any account is back", quota.message, { gateway: "spent", reopensAt: NOW_S + 4 * HOUR_S }, NOW_S + 4 * HOUR_S],
        ["that over a time the last account's own words name", "You've hit your usage limit. Resets in 600h0m0s", { gateway: "spent", reopensAt: NOW_S + 4 * HOUR_S }, NOW_S + 4 * HOUR_S],
        ["the refusal's own where the records know none sooner", quota.message, { gateway: "spent", reopensAt: 1_900_000_001 }, 1_900_000_000],
        ["the refusal's own where the records' is past", quota.message, { gateway: "spent", reopensAt: NOW_S - 60 }, 1_900_000_000],
        ["the refusal's own where the gateway filed nothing", quota.message, { reopensAt: NOW_S + 4 * HOUR_S }, 1_900_000_000],
    ])("is held for %s", async (_case, message, answers, reopensAt) => {
        const plan = await classify({ ...quota, message }, message === quota.message ? routed : { ...routed, limitReset: undefined }, answers);
        expect(plan.held).toMatchObject({ reason: "limit", reopensAt });
        expect(plan.frame.resetsAt).toBe(reopensAt);
    });

    test("a throttle it handed back is an outage: nothing filed, held for the backoff rather than a reopening", async () => {
        const throttled: ErrorFrame = { ...limit, message: "Resource has been exhausted (e.g. check quota).", resetsAt: 1_800_000_150 };
        const plan = await classify(throttled, { ...routed, outage: { attempt: 0, retryAt: 1_800_000_030_400 } }, { gateway: "throttled" });
        expect(plan.writes).toStrictEqual([]);
        expect(plan.frame).toMatchObject({ code: "provider-outage", throttle: true, outage: { retryAt: 1_800_000_030 } });
        expect(plan.frame.resetsAt).toBeUndefined();
        expect(plan.held?.reason).toBe("outage");
        expect(plan.log).toMatchObject({ level: "warn", fields: { code: "provider-outage" } });
    });

    test("files spent allowances alone, so a refused credential is still the turn's to file", async () => {
        expect(filed(await classify({ ...token, message: "invalid api key" }, routed, { gateway: "spent" }))).toMatchObject({ kind: "auth" });
    });
});

test.each([
    ["offered", "wait", { autoResume: "available" }],
    ["named with the breaker's own clock on an armed conversation", "retry", { autoResume: "scheduled", nextAt: 1_800_000_031 }],
] as const)("an outage within its attempt budget is %s", async (_case, policy, dressed) => {
    const plan = await classify(outage, { outage: { attempt: 2, retryAt: 1_800_000_030_600 } }, { policy });
    expect(plan.frame).toStrictEqual({ ...outage, ...dressed, outage: { retryAt: 1_800_000_031 }, retries: { made: 2, max: OUTAGE_MAX_ATTEMPTS } });
    expect(plan.writes).toStrictEqual([]);
    expect(plan.held).toStrictEqual({ input, reason: "outage", sessionId: "s-1", ran: true });
});

describe("a refused credential", () => {
    const remint = { account: "acct", refusedToken: "tok-1" };

    test("is promised a re-mint, held for it, and filed against the account", async () => {
        const plan = await classify(token, { remint });
        expect(plan.frame).toStrictEqual({ ...token, autoResume: "scheduled" });
        expect(plan.held).toStrictEqual({ input, reason: "auth", sessionId: "s-1", ran: true, remint });
        expect(plan.writes).toStrictEqual(refused("auth", token.message));
    });

    // 2026-12-05: another turn's refresh retired the token, and the account read blocked while it held one that served.
    test("the account has since replaced is filed against nothing, and still held for its re-mint", async () => {
        const plan = await classify(token, { remint }, { tokenReplaced: true });
        expect(plan.writes).toStrictEqual([]);
        expect(plan.held).toMatchObject({ reason: "auth", remint });
        expect(plan.log.fields).toMatchObject({ tokenReplaced: true });
    });
});

test("an advisory is filed nowhere, holds nothing, and is logged as a warning, not a failure", async () => {
    const advisory = { kind: "error", code: "codex-advisory", message: "Codex couldn't save diagnostic logs to its local database." } as const;
    const plan = await classify(advisory);
    expect(plan).toMatchObject({ frame: advisory, writes: [], log: { level: "warn", message: "turn warned" } });
    expect(plan.held).toBeUndefined();
});

describe("an uncoded death", () => {
    test("is held as stopped and logged as a failure, offered when the conversation waits", async () => {
        const plan = await classify(died);
        expect(plan.frame).toStrictEqual({ ...died, held: { ran: true, contextTokens: 9_000 }, autoResume: "available" });
        expect(plan.held).toStrictEqual({ input, reason: "stopped", sessionId: "s-1", ran: true, standing, contextTokens: 9_000 });
        expect(plan.writes).toStrictEqual([]);
        expect(plan.log).toMatchObject({ level: "error", message: "turn failed" });
    });

    test.each<[string, Answers, Partial<ErrorFrame>]>([
        ["names the ladder's next rung and which try it is", { policy: "retry", made: 1, rung: 1_800_000_060_500 }, { autoResume: "scheduled", nextAt: 1_800_000_061, retries: { made: 1, max: RETRY_LADDER_TRIES } }],
        ["offers the press once the ladder is spent", { policy: "retry", made: RETRY_LADDER_TRIES }, { autoResume: "available", retries: { made: RETRY_LADDER_TRIES, max: RETRY_LADDER_TRIES } }],
        ["still counts the rungs sent once the conversation stops retrying", { made: 2 }, { autoResume: "available", retries: { made: 2, max: RETRY_LADDER_TRIES } }],
    ])("%s", async (_case, answers, dressed) => {
        expect((await classify(died, {}, answers)).frame).toStrictEqual({ ...died, held: { ran: true, contextTokens: 9_000 }, ...dressed });
    });

    // One decision dresses the frame and fills the hold, so the frame cannot promise the ladder while the hold books a move.
    test("of a carry another account refused before it answered is booked there fresh, on no policy", async () => {
        const carried = { ...input, account: "sibling", resume: "carried" } as const;
        const plan = await classify(died, { answered: false, turn: carried, carriedOff: true }, { policy: "retry", rung: 1_800_000_060_500 });
        expect(plan.frame).toStrictEqual({ ...died, held: { ran: true, contextTokens: 9_000, moving: "sibling" }, autoResume: "scheduled" });
        expect(plan.held).toStrictEqual({ input: carried, reason: "limit", sessionId: "s-1", ran: true, carryRefused: true, move: { account: "sibling", carry: false }, standing, contextTokens: 9_000 });
        expect(plan.asked).toStrictEqual([]);
    });

    // Memory killed it on a runner: this machine cannot see its memory come back, so no try here says when.
    test("only a press may send again is held for one, whatever the conversation answers", async () => {
        const plan = await classify(died, { pressOnly: true }, { policy: "retry", rung: 1_800_000_060_500 });
        expect(plan.held).toMatchObject({ reason: "stopped", pressOnly: true });
        expect(plan.frame).toMatchObject({ autoResume: "available", held: { pressOnly: true } });
        expect(plan.frame.nextAt).toBeUndefined();
    });

    // 2026-10-10: read as a carry, a trimmed hand-off re-sent on its own account was booked as a move onto that account.
    test("of a trimmed re-run on the account it was held on is never a move onto itself", async () => {
        const plan = await classify(died, { answered: false, turn: { ...input, account: "acct", resume: "trimmed" } });
        expect(plan.held).toMatchObject({ reason: "stopped", ran: false });
        expect(plan.held?.move).toBeUndefined();
        expect(plan.frame.held?.moving).toBeUndefined();
    });
});

describe("a session past its window", () => {
    test("is sent again in a fresh session at once, on no policy", async () => {
        const plan = await classify(overflow);
        expect(plan.frame).toStrictEqual({ ...overflow, message: expect.stringMatching(/^Prompt is too long\. .*fresh session/u), held: { ran: true }, autoResume: "scheduled" });
        expect(plan.held).toStrictEqual({ input, reason: "overflow", sessionId: "s-1", ran: true, standing, contextTokens: 9_000 });
        expect(plan.log.level).toBe("error");
        expect(plan.asked).toStrictEqual([]);
    });

    test("again on the fresh re-run ends, telling the reader to split the task", async () => {
        const plan = await classify(overflow, { turn: { ...input, resume: "overflow" } });
        expect(plan.frame).toStrictEqual({ ...overflow, message: expect.stringContaining("Split the task") });
        expect(plan.held).toBeUndefined();
    });
});

// A recording a tool returned stays in the session, which sends it with every request: resumed, a plain "continue" was
// refused the same way (pingdotgg/t3code#54834).
describe("a session holding input the provider refuses", () => {
    const audioRefused: ErrorFrame = { kind: "error", code: "input-refused", message: "Audio input is not available." };

    test("is sent again in a fresh session at once, keeping the provider's words for the re-run", async () => {
        const plan = await classify(audioRefused);
        expect(plan.frame).toStrictEqual({ ...audioRefused, message: expect.stringMatching(/^Audio input is not available\. .*fresh session/u), held: { ran: true }, autoResume: "scheduled" });
        expect(plan.held).toStrictEqual({ input, reason: "overflow", sessionId: "s-1", ran: true, standing, contextTokens: 9_000, refusedInput: audioRefused.message });
    });

    test.each(["inputRefused", "overflow"] as const)("on a re-run already in a fresh session (%s) ends, naming another model as the way on", async (resume) => {
        const plan = await classify(audioRefused, { turn: { ...input, resume } });
        expect(plan.frame).toStrictEqual({ ...audioRefused, message: expect.stringContaining("pick another model") });
        expect(plan.held).toBeUndefined();
    });
});

// The conversation keeps the dead session on record, so each send after it was refused the same way (2026-12-31).
describe("a session its runtime lost", () => {
    const lost: ErrorFrame = { kind: "error", code: "session-not-found", message: "The agent no longer has this chat's session." };
    const resuming = { ...input, sessionId: "s-1" };

    test("is sent again in a fresh session at once, its unread run left out of the hand-off", async () => {
        const plan = await classify(lost, { turn: resuming, answered: false, run: "run-7" });
        expect(plan.frame).toStrictEqual({ ...lost, message: expect.stringContaining("fresh session"), held: { ran: false }, autoResume: "scheduled" });
        expect(plan.held).toStrictEqual({ input: resuming, reason: "overflow", sessionId: "s-1", ran: false, standing, contextTokens: 9_000, sessionLost: true, run: "run-7" });
    });

    test("keeps the run's rows where the model answered before it was lost", async () => {
        expect((await classify(lost, { turn: resuming, run: "run-7" })).held).toStrictEqual({ input: resuming, reason: "overflow", sessionId: "s-1", ran: true, standing, contextTokens: 9_000, sessionLost: true });
    });

    test("by a turn that resumed none ends, since a fresh session was what it had", async () => {
        const plan = await classify(lost, { turn: { ...input, resume: "door" } });
        expect([plan.frame, plan.held]).toStrictEqual([lost, undefined]);
    });
});

test("the log keeps a failure's sentence to its first stretch", async () => {
    expect((await classify({ kind: "error", message: "x".repeat(ERROR_MESSAGE_CHARS + 50) })).log.fields["reason"]).toBe("x".repeat(ERROR_MESSAGE_CHARS));
});

// Google's "Verify your account to continue." names no account, and on a routed turn the proxy chose it. Uncoded, the stop
// ladder re-ran it into the same wall (2026-11-29).
test("a routed turn refused until an account is verified names the accounts waiting, and is held for nothing", async () => {
    const verify: ErrorFrame = { kind: "error", message: "Verify your account to continue." };
    const routed: Partial<FailureContext> = { provider: "gemini", turn: { ...input, agent: "gemini" }, account: undefined };
    const plan = await classify(verify, routed, { verifying: ["a@x", "b@x", "c@x", "d@x", "e@x"] });
    expect(plan.frame).toMatchObject({ code: "account-not-verified", message: expect.stringContaining("a@x, b@x, c@x and 2 more") });
    expect([plan.held, plan.frame.autoResume, plan.writes]).toStrictEqual([undefined, undefined, []]);
    // The log keeps the provider's own words, which is what a search for the failure finds.
    expect(plan.log).toMatchObject({ level: "warn", fields: { code: "account-not-verified", reason: verify.message } });
    // Nobody waits on it yet, or a native provider said it: Google's sentence stands.
    expect((await classify(verify, routed)).frame).toMatchObject({ code: "account-not-verified", message: verify.message });
    expect((await classify(verify, {}, { verifying: ["a@x"] })).frame.message).toBe(verify.message);
});

/* WHICH HOLD A FAILURE MAKES IS ITS CODE'S COURSE IN THE CONTRACT'S TABLE (failure-codes.ts), the row every window's offer
   reads too. Before it, a turn that hit its own ceiling was held by nothing and people typed "Continue" by hand (2026-11). */
describe("whether a failure holds the turn", () => {
    // The fact each wall's hold stands on beside its code; none for the walls whose code alone decides.
    const WALLS: { readonly [C in FailureCourse]: { readonly held: HeldReason | undefined; readonly fact?: Partial<FailureContext> } } = {
        limit: { held: "limit" },
        outage: { held: "outage", fact: { outage: { attempt: 0, retryAt: NOW } } },
        remint: { held: "auth", fact: { remint: { account: "acct", refusedToken: "tok-1" } } },
        overflow: { held: "overflow" },
        flagged: { held: "flagged" },
        carry: { held: "stopped" },
        door: { held: undefined },
        bare: { held: undefined },
        note: { held: undefined },
    };
    const codes = [...AgentErrorCodeSchema.options, undefined].map((code) => [code ?? "uncoded", code] as const);
    test.each(codes)("%s is held as its course says, on a conversation and on its wall's own fact alone", async (_name, code) => {
        // A lost session's other fact is that the turn asked for one.
        const { held, fact = code === "session-not-found" ? { turn: { ...input, sessionId: "s-1" } } : undefined } = WALLS[failureCourseOf(code)];
        const event: ErrorFrame = { kind: "error", code, message: "words" };
        const plan = await classify(event, fact);
        expect(plan.held?.reason).toBe(held);
        // A hold the frame does not promise is one no window offers.
        expect(plan.held === undefined || plan.frame.held !== undefined || plan.frame.autoResume !== undefined).toBe(true);
        expect((await classify(event)).held?.reason).toBe(fact === undefined ? held : undefined);
        const off = await classify(event, { ...fact, turn: noConversation });
        expect([off.held, off.frame]).toStrictEqual([undefined, event]);
    });

    const rerun = (resume: "stopped" | "carried" | "auth") => ({ turn: { ...input, account: "sibling", resume } });
    const remint = { account: "acct", refusedToken: "tok-1" };
    test.each<[string, HeldReason | undefined, ErrorFrame, Partial<FailureContext>]>([
        ["an outage past its attempt budget", undefined, outage, { outage: { attempt: OUTAGE_MAX_ATTEMPTS, retryAt: NOW } }],
        ["an overflow on a stopped resume", "overflow", overflow, rerun("stopped")],
        ["a death before any answer", "stopped", died, { answered: false }],
        ["a stopped resume never answered", undefined, died, { answered: false, ...rerun("stopped") }],
        ["a stopped resume that answered", "stopped", died, rerun("stopped")],
        ["a carried re-run that answered first", "stopped", died, rerun("carried")],
        // 2026-11-24: an auth re-run that worked for 8 hours was cut by the next rotation and never re-run.
        ["a re-mint's own re-run that ran first", "auth", token, { remint, ...rerun("auth") }],
        ["a re-mint's own re-run refused before it ran", undefined, token, { remint, answered: false, ...rerun("auth") }],
    ])("%s is held as %s", async (_case, reason, event, change) => {
        expect((await classify(event, change)).held?.reason).toBe(reason);
    });

    // Neither a ceiling (a clock re-running it is the runaway it stops) nor a flagged turn is ever re-run by itself.
    test.each<[string, ErrorFrame, Record<string, unknown>, Record<string, unknown>]>([
        ["a turn at its own ceiling", { kind: "error", code: "turn-cap", message: "Reached the ceiling." }, { pressOnly: true }, { reason: "stopped", pressOnly: true }],
        ["a turn the safety classifier stopped", flagged, {}, { reason: "flagged", resumeAt: "entry-7" }],
    ])("%s is held for a press alone, asking no policy", async (_case, event, offered, held) => {
        const plan = await classify(event, {}, { policy: "retry", made: 1, rung: 1_800_000_060_500 });
        expect(plan.frame).toStrictEqual({ ...event, held: { ran: true, contextTokens: 9_000, ...offered }, autoResume: "available" });
        expect(plan.held).toStrictEqual({ input, sessionId: "s-1", ran: true, standing, contextTokens: 9_000, ...held } as unknown as FailurePlan["held"]);
        expect(plan.asked).toStrictEqual([]);
    });
});
