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
    type FailureQueries,
    type FailureWrite,
    outageFrame,
} from "./classify-failure.js";
import { throttleAsOutage } from "./limits/limit-cause.js";
import { FAR_RERUN_MS } from "../../subagents/child-records.js";
import type { HeldReason } from "../turn/holds/held-turn.js";

const NOW = 1_800_000_000_000;
// Whatever the turn is attributed to rides its refusal, the actor included.
const attribution = { account: "acct", actor: "ada@example.com" };
const standing = { state: "no-code", paths: [], check: undefined } as const;

// A conversation's turn on a Claude account, as it stood when the frame arrived; each case changes what it is about.
const context = (change: Partial<FailureContext> = {}): FailureContext => ({
    turn: { agent: "claude", harness: "native", prompt: "ship it", conversationId: "c-1" },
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
});

// Canned answers to every question, recording each one asked.
const answering = (
    answers: {
        readonly policy?: TurnBreakPolicy;
        readonly reopensAt?: number;
        readonly standing?: number;
        readonly way?: LimitWay;
        readonly made?: number;
        readonly rung?: number;
        readonly verifying?: readonly string[];
    } = {},
): FailureQueries & { readonly asked: unknown[][] } => {
    const asked: unknown[][] = [];
    return {
        asked,
        breakPolicy: async (conversationId, ending) => {
            asked.push(["breakPolicy", conversationId, ending]);
            return answers.policy ?? "wait";
        },
        reopensAt: async (at) => {
            asked.push(["reopensAt", at]);
            return answers.reopensAt;
        },
        standingReopensAt: async (at) => {
            asked.push(["standingReopensAt", at]);
            return answers.standing;
        },
        limitWay: async (params) => {
            asked.push(["limitWay", params]);
            return params.turn.conversationId === undefined ? undefined : answers.way;
        },
        stopLadder: (conversationId) => {
            asked.push(["stopLadder", conversationId]);
            return { made: answers.made ?? 0, nextAt: answers.rung };
        },
        awaitingVerification: async (provider) => {
            asked.push(["awaitingVerification", provider]);
            return answers.verifying ?? [];
        },
    };
};

const way: LimitWay = { standing, contextTokens: 9_000, handoffTokens: 1_200 };
const limit: ErrorFrame = { kind: "error", code: "rate_limit", message: "Claude usage limit reached." };
const died: ErrorFrame = { kind: "error", message: "the harness crashed" };
const input = { agent: "claude", harness: "native", prompt: "ship it", conversationId: "c-1" } as const;

const refused = (kind: "limit" | "auth" | "entitlement", message: string, resetsAt?: number): FailureWrite[] => [
    {
        kind: "provider-refusal",
        provider: "claude",
        refusal: { at: NOW, kind, message, ...attribution, model: "opus", ...opt("resetsAt", resetsAt) },
    },
    { kind: "headroom-refresh", options: { scope: { providers: ["claude"], account: "acct" }, maxAgeMs: 0 } },
];

describe("a spent allowance", () => {
    test("held on its conversation, it names the stream's reset over the frame's own and asks no snapshot", async () => {
        const queries = answering({ way, reopensAt: 5 });
        const plan = await classifyFailure({ ...limit, resetsAt: 7 }, context({ limitReset: 1_900_000_000 }), queries);

        expect(plan).toStrictEqual({
            frame: {
                kind: "error",
                code: "rate_limit",
                message: "Claude usage limit reached.",
                resetsAt: 1_900_000_000,
                held: { ran: true, contextTokens: 9_000, handoffTokens: 1_200 },
                autoResume: "available",
            },
            // The refusal keeps the provider's own reset, which the next spawn listing reads as when it reopens.
            writes: refused("limit", "Claude usage limit reached.", 1_900_000_000),
            log: {
                level: "warn",
                message: "turn refused",
                fields: {
                    turnId: "t-1",
                    provider: "claude",
                    harness: "native",
                    code: "rate_limit",
                    model: "opus",
                    account: "acct",
                    actor: "ada@example.com",
                    conversationId: "c-1",
                    sessionId: "s-1",
                    reason: "Claude usage limit reached.",
                },
            },
            held: { input, reason: "limit", sessionId: "s-1", ran: true, reopensAt: 1_900_000_000, ...way },
        });
        expect(queries.asked).toStrictEqual([
            [
                "limitWay",
                {
                    turn: { agent: "claude", harness: "native", prompt: "ship it", conversationId: "c-1" },
                    provider: "claude",
                    model: "opus",
                    account: "acct",
                    ran: true,
                    standing,
                    checklist: undefined,
                    contextTokens: 9_000,
                    sessionId: "s-1",
                },
            ],
            ["breakPolicy", "c-1", "limit"],
        ]);
    });

    test("falls back to the frame's own reset, then to the snapshot", async () => {
        expect((await classifyFailure({ ...limit, resetsAt: 7 }, context(), answering({ way, reopensAt: 5 }))).frame.resetsAt).toBe(7);
        expect((await classifyFailure(limit, context(), answering({ way, reopensAt: 5 }))).frame.resetsAt).toBe(5);
    });

    // 2026-10-17: a child was booked to re-run against a quota reopening next week, its parent told not to hand the task on.
    test("a child's reset past its horizon is offered, never booked, and a near one is booked a little after it", async () => {
        const far = Math.ceil(NOW / 1000) + FAR_RERUN_MS / 1000 + 600;
        const offered = await classifyFailure(limit, context({ childRerunHorizonMs: FAR_RERUN_MS, limitReset: far }), answering({ way, policy: "resend" }));
        // Held for a press, as a reset nothing names is: never on a clock.
        expect(offered.frame).toMatchObject({ resetsAt: far, held: { ran: true } });
        expect(offered.frame.autoResume).toBeUndefined();
        expect(offered.frame.nextAt).toBeUndefined();
        // The hold carries no reopen instant either: the resume pass fires a limit hold at its `reopensAt` under `resend`,
        // whatever the frame said, so one kept there re-ran the child by itself at the far reset.
        expect(offered.held).toMatchObject({ reason: "limit" });
        expect(offered.held?.reopensAt).toBeUndefined();
        const near = Math.ceil(NOW / 1000) + 600;
        const booked = await classifyFailure(limit, context({ childRerunHorizonMs: FAR_RERUN_MS, limitReset: near }), answering({ way, policy: "resend" }));
        expect(booked.frame).toMatchObject({ autoResume: "scheduled", nextAt: near });
        expect(booked.held).toMatchObject({ reason: "limit", reopensAt: childRerunAt(near, "c-1") });
    });

    // 2026-10-18: every child behind a five-hour window with more than ninety minutes left ended instead of waiting it out.
    test("a child under a six-hour horizon waits out a reset three hours off", async () => {
        const reset = Math.ceil(NOW / 1000) + 3 * 3_600;
        const booked = await classifyFailure(limit, context({ childRerunHorizonMs: 6 * 3_600_000, limitReset: reset }), answering({ way, policy: "resend" }));
        expect(booked.frame).toMatchObject({ autoResume: "scheduled", nextAt: reset });
        expect(booked.held?.reopensAt).toBe(childRerunAt(reset, "c-1"));
    });

    test("a child's re-run goes a little after the reset, siblings spread apart by their ids", () => {
        expect(childRerunAt(1_000, "sub-a")).toBe(1_000 + 15 + 4);
        const spread = new Set(["sub-a", "sub-b", "sub-c", "sub-d", "sub-e"].map((id) => childRerunAt(1_000, id)));
        expect(spread.size).toBeGreaterThan(1);
        for (const at of spread) {
            expect(at).toBeGreaterThanOrEqual(1_015);
            expect(at).toBeLessThanOrEqual(1_045);
        }
    });

    // Cursor's team spend limit is an admin's to raise, and no reading measures it.
    test("an allowance an admin grants is filed as one no reading measures", async () => {
        const cursor: ErrorFrame = { ...limit, message: "You're out of usage. Switch to Auto or Composer 2.5, or ask your admin to increase your limit to continue." };
        const [write] = (await classifyFailure(cursor, context({ provider: "cursor", model: "composer-2.5" }), answering({ way }))).writes;
        expect(write).toMatchObject({ kind: "provider-refusal", refusal: { kind: "limit", unmetered: true } });
    });

    test("a free Grok account's daily cap is filed as one no reading measures", async () => {
        const grok: ErrorFrame = { ...limit, message: "You've used all the included free usage for model grok-4.7 for now. Usage resets over a rolling 24-hour window." };
        const [write] = (await classifyFailure(grok, context({ provider: "grok", model: "grok-4.7" }), answering({ way }))).writes;
        expect(write).toMatchObject({ kind: "provider-refusal", refusal: { kind: "limit", unmetered: true } });
    });

    // 2026-12-16: filed under swe-2-flash-medium, Devin's weekly quota held that model alone, and the account read open
    // for swe-1-6-slow and took the next turn to be refused again.
    test("a spent allowance every model of the account shares is filed under no model", async () => {
        const devin: ErrorFrame = { ...limit, message: "Your weekly usage quota has been exhausted. Visit https://app.devin.ai/settings/usage to purchase on-demand usage or turn on auto-reload." };
        const [write] = (await classifyFailure(devin, context({ provider: "devin", model: "swe-2-flash-medium" }), answering({ way }))).writes;
        expect(write).toMatchObject({ kind: "provider-refusal", provider: "devin", refusal: { kind: "limit", account: "acct", model: undefined } });
        // A provider whose models spend allowances of their own keeps the model the turn ran.
        const [cursor] = (await classifyFailure(limit, context({ provider: "cursor", model: "composer-2.5" }), answering({ way }))).writes;
        expect(cursor).toMatchObject({ kind: "provider-refusal", refusal: { kind: "limit", model: "composer-2.5" } });
    });

    // 2026-10-15, -17, -19: each "send a request to your admin or try again at …" named the team plan's 5-hour window,
    // which the reading measured full. Filed as a credit no reading answers, the last held every Codex account a day.
    test("Codex's admin wording is a spent window a reading measures, with the reset the vendor named", async () => {
        const codex: ErrorFrame = { ...limit, message: "You’ve hit your usage limit. To get more access now, send a request to your admin or try again at 5:46 PM." };
        const [write] = (await classifyFailure(codex, context({ provider: "codex", model: "gpt-6.1-sol" }), answering({ way }))).writes;
        expect(write).toMatchObject({ kind: "provider-refusal", refusal: { kind: "limit", resetsAt: expect.any(Number) } });
        expect(write?.kind === "provider-refusal" ? write.refusal : undefined).not.toHaveProperty("unmetered");
    });

    // 2026-10-19: a held turn re-fired at 13:53:00 for a window reopening at 13:53:35 was refused "try again at 1:53 PM"
    // 35 seconds into that minute. Filed a day out, as an admin's credit no reading answers, it held every Codex account
    // spent for that day. Written on this process's own clock, as the vendor's loop writes it.
    test("a refusal naming the minute under way reopens at that minute's end, a reading's to answer", async () => {
        const said = Date.parse("2026-10-19T13:53:35.875Z");
        const local = new Date(said);
        const clock = `${String(local.getHours() % 12 || 12)}:${String(local.getMinutes()).padStart(2, "0")} ${local.getHours() < 12 ? "AM" : "PM"}`;
        const codex: ErrorFrame = { ...limit, message: `You’ve hit your usage limit. To get more access now, send a request to your admin or try again at ${clock}.` };
        const plan = await classifyFailure(codex, context({ provider: "codex", model: "gpt-6.1-sol", now: said }), answering({ way }));
        const minuteEnds = (Math.floor(said / 60_000) + 1) * 60;
        expect(plan.frame.resetsAt).toBe(minuteEnds);
        const [write] = plan.writes;
        expect(write).toMatchObject({ kind: "provider-refusal", refusal: { kind: "limit", resetsAt: minuteEnds } });
        expect(write?.kind === "provider-refusal" ? write.refusal : undefined).not.toHaveProperty("unmetered");
    });

    // 2026-10-17: each of these was booked at the loop's own instant and refused again when it came.
    test("the vendor's own named instant outranks the loop's, which is only a floor", async () => {
        const gemini: ErrorFrame = { ...limit, message: "Individual quota reached. Resets in 166h40m39s.", resetsAt: Math.ceil(NOW / 1000) + 900 };
        const queries = answering({ way, reopensAt: 5 });
        expect((await classifyFailure(gemini, context(), queries)).frame.resetsAt).toBe(Math.ceil(NOW / 1000 + 166 * 3_600 + 40 * 60 + 39));
        expect(queries.asked.map(([name]) => name)).not.toContain("reopensAt");
    });

    test("a pool the sentence names by length reopens at the later of the loop's floor and that pool's reset", async () => {
        const kimi: ErrorFrame = {
            ...limit,
            message: "You've reached your 5-hour usage limit. Your quota will reset when the current 5-hour window ends.",
            resetsAt: 1_800,
        };
        const queries = answering({ way, reopensAt: 7_200 });
        expect((await classifyFailure(kimi, context(), queries)).frame.resetsAt).toBe(7_200);
        expect(queries.asked).toContainEqual(["reopensAt", { provider: "claude", model: "opus", account: "acct", period: 5 * 3_600 }]);
    });

    // 2026-10-17: the refusal kept OpenCode's fifteen-minute retry while the turn was booked at the window's reset two
    // hours out, so from the fifteenth minute the listing and the spawn gate called the model ready, and it was refused again.
    const refusalReset = (plan: Awaited<ReturnType<typeof classifyFailure>>): number | undefined => {
        const write = plan.writes.find((candidate) => candidate.kind === "provider-refusal");
        return write?.kind === "provider-refusal" && write.refusal.kind !== "plan" ? write.refusal.resetsAt : undefined;
    };
    test("the refusal it files stands until the reopening the provider's words decided, not the loop's floor", async () => {
        const kimi: ErrorFrame = { ...limit, message: "You've reached your 5-hour usage limit.", resetsAt: 1_800 };
        const queries = answering({ way, reopensAt: 7_200 });
        const plan = await classifyFailure(kimi, context(), queries);
        expect(refusalReset(plan)).toBe(7_200);
        expect(plan.frame.resetsAt).toBe(7_200);
        // Asked once, for both.
        expect(queries.asked.filter(([name]) => name === "reopensAt")).toHaveLength(1);
    });

    test("a loop's floor alone is filed as it is, and a snapshot's guess is never filed", async () => {
        const floorOnly = await classifyFailure({ ...limit, resetsAt: 1_800 }, context(), answering({ way, reopensAt: 7_200 }));
        expect(refusalReset(floorOnly)).toBe(1_800);
        // No instant from the provider: the booking reads the snapshot, and the refusal waits for a reading with room.
        const guessed = await classifyFailure(limit, context(), answering({ way, reopensAt: 7_200 }));
        expect(guessed.frame.resetsAt).toBe(7_200);
        expect(refusalReset(guessed)).toBeUndefined();
    });

    const RESET = NOW / 1000 + 3_600;
    const armed: [string, TurnBreakPolicy, LimitWay, Partial<ErrorFrame>][] = [
        ["an armed conversation keeps the reset as its appointment", "resend", way, { autoResume: "scheduled", nextAt: RESET }],
        ["an unarmed one only offers", "wait", way, { autoResume: "available" }],
        [
            "a booked move is scheduled now, so it names no instant",
            "move",
            { ...way, move: { account: "sibling", carry: false } },
            { autoResume: "scheduled", held: { ran: true, contextTokens: 9_000, handoffTokens: 1_200, moving: "sibling" } },
        ],
    ];
    test.each(armed)("%s", async (_case, policy, booked, dressed) => {
        const { frame } = await classifyFailure(limit, context({ limitReset: RESET }), answering({ policy, way: booked }));
        expect(frame).toStrictEqual({ ...limit, resetsAt: RESET, held: { ran: true, contextTokens: 9_000, handoffTokens: 1_200 }, ...dressed });
    });

    // The pass never fires a hold at a reset already past when it was refused (it would only loop, limit-booking.ts), so
    // the frame does not promise it: a card reading "resends shortly" in Active would wait there for nothing.
    test("a reset already past at the refusal books nothing, whatever the answer", async () => {
        const { frame } = await classifyFailure(limit, context({ limitReset: NOW / 1000 - 60 }), answering({ policy: "resend", way }));
        expect(frame.autoResume).not.toBe("scheduled");
        expect(frame.nextAt).toBeUndefined();
    });

    test("with no reset anywhere it is still held, with nothing to schedule", async () => {
        const queries = answering({ way });
        const plan = await classifyFailure(limit, context({ answered: false }), queries);
        expect(plan.frame).toStrictEqual({ ...limit, held: { ran: false, contextTokens: 9_000, handoffTokens: 1_200 } });
        expect(plan.held).toStrictEqual({ input, reason: "limit", sessionId: "s-1", ran: false, ...way });
        expect(queries.asked.map(([name]) => name)).toStrictEqual(["reopensAt", "standingReopensAt", "limitWay"]);
    });

    // A refusal naming no instant, minutes after the provider told a sibling on the same pool when it reopens: that word,
    // still on file, times this one too. Two Codex turns refused that way were held with no reset, so "Send again" booked
    // neither, while the sibling told "try again at 1:53 PM" was booked for it (2026-10-19).
    test("with no reset of its own it takes the sandbox's standing word on the pool, booked and filed again", async () => {
        const queries = answering({ way, standing: 1_900_000_000, policy: "resend" });
        const plan = await classifyFailure(limit, context(), queries);
        expect(plan.frame).toMatchObject({ resetsAt: 1_900_000_000, autoResume: "scheduled", nextAt: 1_900_000_000 });
        expect(plan.held).toMatchObject({ reason: "limit", reopensAt: 1_900_000_000 });
        expect(plan.writes[0]).toMatchObject({ kind: "provider-refusal", refusal: { kind: "limit", resetsAt: 1_900_000_000 } });
        expect(queries.asked).toContainEqual(["standingReopensAt", { provider: "claude", model: "opus", account: "acct" }]);
    });

    test("a reading's reset outranks the standing word, which is not asked", async () => {
        const queries = answering({ way, reopensAt: 5, standing: 1_900_000_000 });
        expect((await classifyFailure(limit, context(), queries)).frame.resetsAt).toBe(5);
        expect(queries.asked.map(([name]) => name)).not.toContain("standingReopensAt");
    });

    test("with no reset and no conversation it goes out bare, and says it held nothing", async () => {
        const turn = { agent: "claude", harness: "native", prompt: "ship it" } as const;
        const plan = await classifyFailure(limit, context({ turn }), answering({ way }));
        expect(plan.frame).toBe(limit);
        expect(plan.held).toBeUndefined();
        expect(plan.log.fields).toStrictEqual({
            turnId: "t-1",
            provider: "claude",
            harness: "native",
            code: "rate_limit",
            model: "opus",
            account: "acct",
            actor: "ada@example.com",
            sessionId: "s-1",
            reason: "Claude usage limit reached.",
        });
    });

    // The model's refusal, to the resolved reset, is the one record: every surface reads the model spent off it (a
    // routed model's bench was once a second copy only the picker read, 2026-10-09).
    test("on a routed provider files the model's refusal to the resolved reset, and nothing beside it", async () => {
        const plan = await classifyFailure(
            { ...limit, message: "429 usage limit" },
            context({ provider: "codex", model: "gpt-5.1", account: undefined, attribution: {}, limitReset: 1_900_000_000 }),
            answering({ way }),
        );
        expect(plan.writes).toStrictEqual([
            {
                kind: "provider-refusal",
                provider: "codex",
                refusal: { at: NOW, kind: "limit", message: "429 usage limit", account: undefined, model: "gpt-5.1", resetsAt: 1_900_000_000 },
            },
            { kind: "headroom-refresh", options: { scope: { providers: ["codex"] }, maxAgeMs: 0 } },
        ]);
    });

    // Codex's subscription turns ride as "codex-subscription", the key of no reading: filed under it, the refusal read as
    // one for a disconnected account, so the listing ignored it, and its re-read was scoped to nothing (2026-10-13).
    test("on a routed provider names no account, whatever label the turn rode under", async () => {
        const parent = { actor: "agent:parent" };
        const plan = await classifyFailure(
            { ...limit, message: "You've hit your usage limit." },
            context({
                provider: "codex",
                model: "gpt-6.1-sol",
                account: "codex-subscription",
                attribution: { account: "codex-subscription", ...parent },
                limitReset: 1_900_000_000,
            }),
            answering({ way }),
        );
        expect(plan.writes.slice(0, 2)).toStrictEqual([
            {
                kind: "provider-refusal",
                provider: "codex",
                // The actor still rides it, as every refusal's does; only the label is left off.
                refusal: { at: NOW, kind: "limit", message: "You've hit your usage limit.", ...parent, account: undefined, model: "gpt-6.1-sol", resetsAt: 1_900_000_000 },
            },
            { kind: "headroom-refresh", options: { scope: { providers: ["codex"] }, maxAgeMs: 0 } },
        ]);
    });

    // Held at the door for a spent allowance (spent-door.ts): nothing went out, so nothing is filed against the provider
    // (a refusal filed now would only push its reopening out), and the hold re-runs on the session as it stood.
    test("held at the door, it files nothing and books the hold as turned away, on the run it never sent", async () => {
        const plan = await classifyFailure(
            { ...limit, resetsAt: 1_900_000_000 },
            context({ provider: "codex", model: "gpt-6.1-sol", account: undefined, attribution: {}, answered: false, door: true, run: "run-held" }),
            answering({ way }),
        );
        expect(plan.writes).toStrictEqual([]);
        expect(plan.held).toMatchObject({ reason: "limit", ran: false, turnedAway: true, run: "run-held", reopensAt: 1_900_000_000 });
        expect(plan.frame).toMatchObject({ code: "rate_limit", resetsAt: 1_900_000_000, held: { ran: false } });
    });

    test("on a routed provider with no reset files the refusal alone", async () => {
        const plan = await classifyFailure(
            limit,
            context({ provider: "codex", model: "gpt-5.1", account: undefined, attribution: {} }),
            answering({ way }),
        );
        expect(plan.writes.map(({ kind }) => kind)).toStrictEqual(["provider-refusal", "headroom-refresh"]);
    });

    // 2026-11-08: the translator gateway files each routed refusal under the account that gave it (translator-gateway.ts).
    // The turn's own copy, filed under no account, stood over every account of the provider and flip-flopped their verdicts.
    describe("after the translator gateway filed the refusal under its account", () => {
        const quota: ErrorFrame = { ...limit, message: "Individual quota reached. Please upgrade your subscription to increase your limits." };
        const routed = context({ provider: "gemini", model: "gemini-3.8-flash-high", account: undefined, attribution: {}, limitReset: 1_900_000_000 });
        const filedByGateway = (filed: boolean | "throttled" | "benched", asked: unknown[][] = []): FailureQueries => ({
            ...answering({ way }),
            gatewayRefused: (provider, model) => {
                asked.push([provider, model]);
                return filed === "throttled" || filed === "benched" ? filed : filed ? "spent" : undefined;
            },
        });

        test("a routed turn files no refusal under no account, only the re-read, and still holds", async () => {
            const asked: unknown[][] = [];
            const plan = await classifyFailure(quota, routed, filedByGateway(true, asked));
            expect(asked).toStrictEqual([["gemini", "gemini-3.8-flash-high"]]);
            expect(plan.writes).toStrictEqual([{ kind: "headroom-refresh", options: { scope: { providers: ["gemini"] }, maxAgeMs: 0 } }]);
            expect(plan.held).toMatchObject({ reason: "limit", reopensAt: 1_900_000_000 });
        });

        // The loop was handed the translator's bench, every account asked resting there: the bench is on each account's
        // row already (TranslatorAccount.cooldowns), so a copy under no account would only hold every other one with it.
        test("one that ended on the translator's bench files nothing under no account, only the re-read, and still holds", async () => {
            const bench: ErrorFrame = { ...limit, message: 'API Error: 429 {"error":{"code":"model_cooldown","message":"All credentials are cooling down","reset_seconds":1800}}' };
            const plan = await classifyFailure(bench, routed, filedByGateway("benched"));
            expect(plan.writes).toStrictEqual([{ kind: "headroom-refresh", options: { scope: { providers: ["gemini"] }, maxAgeMs: 0 } }]);
            expect(plan.frame.code).toBe("rate_limit");
            expect(plan.held).toMatchObject({ reason: "limit" });
        });

        test("one the gateway did not file is filed under no account, as before", async () => {
            const plan = await classifyFailure(quota, routed, filedByGateway(false));
            expect(plan.writes).toStrictEqual([
                {
                    kind: "provider-refusal",
                    provider: "gemini",
                    refusal: { at: NOW, kind: "limit", message: quota.message, account: undefined, model: "gemini-3.8-flash-high", resetsAt: 1_900_000_000 },
                },
                { kind: "headroom-refresh", options: { scope: { providers: ["gemini"] }, maxAgeMs: 0 } },
            ]);
        });

        // 2026-11-14: Google throttling Gemini 3.8 Flash ("Resource has been exhausted (e.g. check quota).") was filed under
        // no account, and stood over all 31 until each was re-read: every throttled turn flipped them spent and back.
        // 2026-11-15: the code stayed `rate_limit`, so the throttle was still held "behind a spent allowance" for the loop's
        // retry instant, beside a "Usage left" that rightly showed 95% of the Gemini pool. It is an outage now.
        const throttled: ErrorFrame = { ...limit, message: "Resource has been exhausted (e.g. check quota).", resetsAt: 1_800_000_150 };
        test("a throttle the gateway handed back, every account's own answer, is an outage: nothing filed, nothing re-read", async () => {
            const plan = await classifyFailure(throttled, routed, filedByGateway("throttled"));
            expect(plan.writes).toStrictEqual([]);
            expect(plan.frame.code).toBe("provider-outage");
            expect(plan.frame.resetsAt).toBeUndefined();
            expect(plan.frame.message).toMatch(/^Resource has been exhausted \(e\.g\. check quota\)\. The provider is rate-limiting this model for now/u);
            expect(plan.log).toMatchObject({ level: "warn", fields: { code: "provider-outage" } });
        });

        test("on a conversation the breaker counted, the throttle is held for the outage's retry, not an allowance's reopen", async () => {
            const plan = await classifyFailure(throttled, { ...routed, outage: { attempt: 0, retryAt: 1_800_000_030_400 } }, filedByGateway("throttled"));
            expect(plan.held).toMatchObject({ reason: "outage" });
            expect(plan.frame).toMatchObject({ code: "provider-outage", outage: { retryAt: 1_800_000_030 } });
        });

        test("re-coding is the caller's to do first, and doing it again changes nothing", () => {
            const once = throttleAsOutage(throttled, routed, filedByGateway("throttled").gatewayRefused);
            expect(throttleAsOutage(once, routed, filedByGateway("throttled").gatewayRefused)).toBe(once);
            expect(throttleAsOutage(throttled, routed, filedByGateway(true).gatewayRefused)).toBe(throttled);
            expect(throttleAsOutage(throttled, routed, filedByGateway(false).gatewayRefused)).toBe(throttled);
        });

        // Nothing went out for a turn held at the door, so a throttle the gateway saw since, on another turn's request, says
        // nothing about it: it stays the spent allowance the records hold.
        test("a turn held at the door is no throttle, whatever the gateway saw since", async () => {
            const held: ErrorFrame = { ...limit, message: "Every Google account is spent.", own: true, resetsAt: 1_900_000_000 };
            const plan = await classifyFailure(held, { ...routed, door: true, answered: false }, filedByGateway("throttled"));
            expect(plan.frame.code).toBe("rate_limit");
            expect(plan.held).toMatchObject({ reason: "limit", turnedAway: true });
        });

        test("the provider's own words for a spent allowance are still filed, whatever the gateway last saw", async () => {
            const plan = await classifyFailure(quota, routed, filedByGateway("throttled"));
            expect(plan.writes.map(({ kind }) => kind)).toStrictEqual(["provider-refusal", "headroom-refresh"]);
        });

        // A sign-in of the loop's own (Grok Build) never went through the gateway: its refusal is that sign-in's alone.
        test("a loop on a sign-in of its own still files its refusal under that sign-in", async () => {
            const plan = await classifyFailure(
                quota,
                context({ provider: "grok", turn: { ...input, agent: "grok", harness: "vendor" }, model: "grok-code-fast-1", account: "build", attribution: { account: "build" } }),
                filedByGateway(true),
            );
            expect(plan.writes[0]).toMatchObject({ kind: "provider-refusal", refusal: { kind: "limit", account: "build" } });
        });

        test("a refused credential is still filed: the gateway files spent allowances alone", async () => {
            const plan = await classifyFailure({ ...quota, code: "claude-token-refused", message: "invalid api key" }, routed, filedByGateway(true));
            expect(plan.writes.map(({ kind }) => kind)).toStrictEqual(["provider-refusal", "headroom-refresh"]);
        });
    });

    // 2026-11-19: a runtime's throttle (a native Claude account's API 429, Codex's `rateLimitExceeded`) was `rate_limit`,
    // filed against the account it ran on, which then read spent until a reading or a turn answered it.
    test("a throttle a runtime decided files nothing against the account, and is held for the outage's retry", async () => {
        const throttle: ErrorFrame = { kind: "error", code: "provider-outage", throttle: true, message: "429 Too Many Requests. The provider is rate-limiting this model for now." };
        const plan = await classifyFailure(throttle, context({ outage: { attempt: 0, retryAt: NOW + 30_000 } }), answering({ policy: "resend" }));
        expect(plan.writes).toStrictEqual([]);
        expect(plan.held).toMatchObject({ reason: "outage" });
        expect(plan.frame).toMatchObject({ code: "provider-outage", throttle: true, autoResume: "scheduled", outage: { retryAt: Math.round((NOW + 30_000) / 1000) } });
        expect(plan.log).toMatchObject({ level: "warn", message: "turn refused" });
    });

    // 2026-10-13: a Cursor run-out was filed in a ledger of its own that only the role ladder read. The refusal against
    // the account and model is the whole record, and every surface reads it.
    test("on a plan with nothing to poll files the refusal against the account and the model, and nothing beside it", async () => {
        const plan = await classifyFailure(
            limit,
            context({ provider: "cursor", model: "composer-2.5", attribution: { account: "acct" } }),
            answering({ way }),
        );
        expect(plan.writes).toStrictEqual([
            {
                kind: "provider-refusal",
                provider: "cursor",
                refusal: { at: NOW, kind: "limit", message: "Claude usage limit reached.", account: "acct", model: "composer-2.5" },
            },
            { kind: "headroom-refresh", options: { scope: { providers: ["cursor"], account: "acct" }, maxAgeMs: 0 } },
        ]);
    });

    // 2026-10-17: `[role_forbidden]` went out bare, nothing was filed, and the next child was placed on the same account.
    test("an account refused outright is filed against the account for every model, whatever model it was on", async () => {
        const roleForbidden: ErrorFrame = {
            kind: "error",
            code: "account-not-entitled",
            message: "[role_forbidden] Cloud Agent is not available for non-billable admins.",
        };
        const plan = await classifyFailure(roleForbidden, context({ provider: "cursor", model: "claude-opus-5-5", attribution: { account: "acct" } }), answering());
        expect(plan.writes).toContainEqual({
            kind: "provider-refusal",
            provider: "cursor",
            refusal: { at: NOW, kind: "entitlement", message: roleForbidden.message, account: "acct", model: "claude-opus-5-5" },
        });
        expect(plan.writes.map(({ kind }) => kind)).toStrictEqual(["provider-refusal", "headroom-refresh"]);
        expect(plan.log.level).toBe("warn");
    });

    test.each([
        ["no account", { account: undefined }],
        ["no model", { model: undefined }],
        ["the catalog default", { model: "" }],
    ] as const)("on such a plan with %s files the refusal alone", async (_case, change) => {
        const plan = await classifyFailure(limit, context({ provider: "cursor", ...change }), answering({ way }));
        expect(plan.writes.map(({ kind }) => kind)).toStrictEqual(["provider-refusal", "headroom-refresh"]);
    });
});

describe("an outage", () => {
    test("within the attempt budget is the breaker's retry frame, offered", async () => {
        const plan = await classifyFailure(
            { kind: "error", code: "provider-outage", message: "overloaded" },
            context({ outage: { attempt: 0, retryAt: 1_800_000_030_400 } }),
            answering(),
        );
        expect(plan.frame).toStrictEqual({
            kind: "error",
            code: "provider-outage",
            message: "overloaded",
            autoResume: "available",
            outage: { retryAt: 1_800_000_030 },
            retries: { made: 0, max: OUTAGE_MAX_ATTEMPTS },
        });
        expect(plan.writes).toStrictEqual([]);
        expect(plan.held).toStrictEqual({ input, reason: "outage", sessionId: "s-1", ran: true });
        expect(plan.log.level).toBe("warn");
    });

    test("on a conversation armed to retry names the breaker's own clock", () => {
        expect(
            outageFrame({ kind: "error", code: "provider-outage", message: "overloaded" }, true, { attempt: 2, retryAt: 1_800_000_030_600 }),
        ).toStrictEqual({
            kind: "error",
            code: "provider-outage",
            message: "overloaded",
            autoResume: "scheduled",
            nextAt: 1_800_000_031,
            outage: { retryAt: 1_800_000_031 },
            retries: { made: 2, max: OUTAGE_MAX_ATTEMPTS },
        });
    });

    test("past the budget goes out bare and holds nothing", async () => {
        const outage = { kind: "error", code: "provider-outage", message: "overloaded" } as const;
        const plan = await classifyFailure(outage, context({ outage: { attempt: OUTAGE_MAX_ATTEMPTS, retryAt: NOW } }), answering());
        expect(plan.frame).toBe(outage);
        expect(plan.held).toBeUndefined();
    });
});

describe("a refused credential", () => {
    const token: ErrorFrame = { kind: "error", code: "claude-token-refused", message: "401 invalid bearer token" };

    test("is promised a re-mint when the turn can be resumed, and held for it", async () => {
        const remint = { account: "acct", refusedToken: "tok-1" };
        const plan = await classifyFailure(token, context({ remint }), answering());
        expect(plan.frame).toStrictEqual({ ...token, autoResume: "scheduled" });
        expect(plan.held).toStrictEqual({ input, reason: "auth", sessionId: "s-1", ran: true, remint });
        expect(plan.writes).toStrictEqual(refused("auth", "401 invalid bearer token"));
    });

    test("goes out bare when it cannot be, holding nothing", async () => {
        const plan = await classifyFailure(token, context(), answering());
        expect(plan.frame).toBe(token);
        expect(plan.held).toBeUndefined();
    });

    // 2026-12-05 (a0816aa3): another turn's refresh retired the token a running turn held, and its refusal read the
    // account "blocked (reconnect)" while the account held a newer token that served.
    test("of a token the account has since replaced files nothing against the account, and is still held for its re-mint", async () => {
        const remint = { account: "acct", refusedToken: "tok-1" };
        const asked: string[] = [];
        const replaced = {
            ...answering(),
            tokenReplaced: async (account: string, refusedToken: string) => {
                asked.push(`${account}:${refusedToken}`);
                return true;
            },
        };
        const plan = await classifyFailure(token, context({ remint }), replaced);
        expect(asked).toStrictEqual(["acct:tok-1"]);
        expect(plan.writes).toStrictEqual([]);
        expect(plan.held).toMatchObject({ reason: "auth", remint });
        expect(plan.log.fields).toMatchObject({ tokenReplaced: true });
        // The token the account holds now, refused, is the account's refusal as ever.
        const current = await classifyFailure(token, context({ remint }), { ...answering(), tokenReplaced: async () => false });
        expect(current.writes).toStrictEqual(refused("auth", "401 invalid bearer token"));
    });

    // 2026-11-24, ferret-c2eb: an auth re-run that worked for 8 hours was cut by the next rotation and never re-run.
    test("on a re-mint's own re-run that ran first is a later rotation, held for another re-mint", async () => {
        const remint = { account: "acct", refusedToken: "tok-2" };
        const rerun = { ...input, resume: "auth" as const };
        const plan = await classifyFailure(token, context({ turn: rerun, remint, answered: true }), answering());
        expect(plan.frame).toStrictEqual({ ...token, autoResume: "scheduled" });
        expect(plan.held).toStrictEqual({ input: rerun, reason: "auth", sessionId: "s-1", ran: true, remint });
    });

    test("on a re-mint's own re-run before it ran is the re-minted token dead, holding nothing", async () => {
        const remint = { account: "acct", refusedToken: "tok-2" };
        const rerun = { ...input, resume: "auth" as const };
        const plan = await classifyFailure(token, context({ turn: rerun, remint, answered: false }), answering());
        expect(plan.frame).toBe(token);
        expect(plan.held).toBeUndefined();
    });

    test("that reads as a spent allowance is filed as one", async () => {
        const spent = { ...token, message: "You've hit your usage limit" };
        expect((await classifyFailure(spent, context(), answering())).writes).toStrictEqual(refused("limit", "You've hit your usage limit"));
    });
});

test("a switched-off seat is filed against the account, after the provider's refusal", async () => {
    const seat: ErrorFrame = { kind: "error", code: "claude-not-entitled", message: "not enabled" };
    const plan = await classifyFailure(seat, context(), answering());
    expect(plan.held).toBeUndefined();
    expect(plan.writes).toStrictEqual([...refused("entitlement", "not enabled"), { kind: "seat-refusal", account: "acct", reason: "not enabled" }]);
    expect((await classifyFailure(seat, context({ account: undefined }), answering())).writes.map(({ kind }) => kind)).toStrictEqual([
        "provider-refusal",
        "headroom-refresh",
    ]);
});

const unavailable: [string, string | undefined, FailureWrite[]][] = [
    [
        "the named model is filed",
        "opus",
        [{ kind: "provider-refusal", provider: "claude", refusal: { at: NOW, kind: "plan", message: "not on your plan", account: "acct", model: "opus" } }],
    ],
    ["no model files nothing", undefined, []],
    ["the catalog default files nothing", "", []],
];
test.each(unavailable)("a model the plan does not cover: %s", async (_case, model, writes) => {
    const plan = await classifyFailure({ kind: "error", code: "model-unavailable", message: "not on your plan" }, context({ model }), answering());
    expect(plan.writes).toStrictEqual(writes);
    expect(plan.log.level).toBe("warn");
});

// 2026-12-23: filed with no account, one account's plan hid the model for every account of its provider for a day. The turn
// knows whose plan it was wherever it ran on one sign-in; a routed turn's gateway asked every account before it gave up.
test.each([
    ["the account a native turn ran on", { provider: "cursor", account: "a", attribution: { account: "a" } }, "a"],
    ["the sign-in a loop of its own ran on", { provider: "grok", turn: { ...input, agent: "grok", harness: "vendor" }, account: "build" }, "build"],
    ["no account on a routed turn, whatever label it rode under", { provider: "codex", turn: { ...input, agent: "codex" }, account: "codex-subscription" }, undefined],
    ["no account where the turn knew none", { provider: "cursor", account: undefined, attribution: {} }, undefined],
] as const)("a model the plan does not cover names %s", async (_case, change, account) => {
    const plan = await classifyFailure({ kind: "error", code: "model-unavailable", message: "not on your plan" }, context(change), answering());
    expect(plan.writes).toStrictEqual([
        { kind: "provider-refusal", provider: change.provider, refusal: { at: NOW, kind: "plan", message: "not on your plan", account, model: "opus" } },
    ]);
});

// A key the vendor refuses refuses every model behind it: hiding the one the turn named for a day kept it off the list
// after a working key replaced the dead one (2026-11-06).
test("a refused API key files no model refusal", async () => {
    const plan = await classifyFailure(
        { kind: "error", code: "model-unavailable", message: "invalid x-api-key: the vendor refused the API key this chat runs on." },
        context({ model: "opus" }),
        answering(),
    );
    expect(plan.writes).toStrictEqual([]);
});

// Nor a key whose credit ran out, nor one removed from its endpoint: the key refuses every model behind it alike.
test.each([
    ["out of credit", "The API key this chat runs on has no credit left (Credit balance is too low). Top it up with its vendor, or pick another model for this chat."],
    ["removed", "No API key is set for the model endpoint this chat runs on: it was removed. Add the key again, or pick another model for this chat. (Not logged in · Please run /login)"],
])("a key %s files no model refusal", async (_case, message) => {
    const plan = await classifyFailure({ kind: "error", code: "model-unavailable", message }, context({ model: "opus" }), answering());
    expect(plan.writes).toStrictEqual([]);
});

describe("an uncoded death", () => {
    test("after an answer is held as stopped, offered when the conversation waits", async () => {
        const queries = answering();
        const plan = await classifyFailure(died, context(), queries);
        expect(plan).toStrictEqual({
            frame: { ...died, held: { ran: true, contextTokens: 9_000 }, autoResume: "available" },
            writes: [],
            log: {
                level: "error",
                message: "turn failed",
                fields: {
                    turnId: "t-1",
                    provider: "claude",
                    harness: "native",
                    model: "opus",
                    account: "acct",
                    actor: "ada@example.com",
                    conversationId: "c-1",
                    sessionId: "s-1",
                    reason: "the harness crashed",
                },
            },
            held: { input, reason: "stopped", sessionId: "s-1", ran: true, standing, contextTokens: 9_000 },
        });
        expect(queries.asked).toStrictEqual([
            ["breakPolicy", "c-1", "stopped"],
            ["stopLadder", "c-1"],
        ]);
    });

    test("on a conversation that retries names the ladder's next rung, in epoch seconds, and which try it is", async () => {
        const plan = await classifyFailure(
            died,
            context({ contextTokens: undefined }),
            answering({ policy: "retry", made: 1, rung: 1_800_000_060_500 }),
        );
        expect(plan.frame).toStrictEqual({
            ...died,
            held: { ran: true },
            autoResume: "scheduled",
            nextAt: 1_800_000_061,
            retries: { made: 1, max: RETRY_LADDER_TRIES },
        });
    });

    test("with a spent ladder offers the press instead, and says the ladder is spent", async () => {
        const plan = await classifyFailure(died, context(), answering({ policy: "retry", made: RETRY_LADDER_TRIES }));
        expect(plan.frame).toStrictEqual({
            ...died,
            held: { ran: true, contextTokens: 9_000 },
            autoResume: "available",
            retries: { made: RETRY_LADDER_TRIES, max: RETRY_LADDER_TRIES },
        });
    });

    test("still counts the rungs already sent once the conversation stops retrying", async () => {
        const plan = await classifyFailure(died, context(), answering({ made: 2 }));
        expect(plan.frame).toStrictEqual({
            ...died,
            held: { ran: true, contextTokens: 9_000 },
            autoResume: "available",
            retries: { made: 2, max: RETRY_LADDER_TRIES },
        });
    });

    test.each([
        ["without a conversation", { turn: { agent: "claude", harness: "native", prompt: "ship it" } }],
        ["on a stopped resume the provider never answered", { answered: false, turn: { ...input, resume: "stopped" } }],
    ] as const)("goes out bare %s", async (_case, change) => {
        const plan = await classifyFailure(died, context(change), answering());
        expect(plan.frame).toBe(died);
        expect(plan.held).toBeUndefined();
    });

    // One decision dresses the frame and fills the hold, so the frame cannot promise the ladder while the hold books a move.
    test("on a carried re-run the other account refused before it answered is booked there fresh, and the frame says so", async () => {
        const carried = { ...input, account: "sibling", resume: "carried" } as const;
        const queries = answering({ policy: "retry", rung: 1_800_000_060_500 });
        const plan = await classifyFailure(died, context({ answered: false, turn: carried, carriedOff: true }), queries);
        expect(plan.frame).toStrictEqual({ ...died, held: { ran: true, contextTokens: 9_000, moving: "sibling" }, autoResume: "scheduled" });
        expect(plan.held).toStrictEqual({
            input: carried,
            reason: "limit",
            sessionId: "s-1",
            ran: true,
            carryRefused: true,
            move: { account: "sibling", carry: false },
            standing,
            contextTokens: 9_000,
        });
        expect(queries.asked).toStrictEqual([]);
    });

    // A trimmed hand-off is a way to continue, not a move: re-sent on the account it was refused on and dying unanswered,
    // no other account refused a carry, so nothing is booked onto the account it is already on; it is an ordinary death.
    test("a trimmed re-run on the same account that dies unanswered is held as stopped, never moved onto itself", async () => {
        const trimmed = { ...input, account: "acct", resume: "trimmed" } as const;
        const plan = await classifyFailure(died, context({ answered: false, turn: trimmed }), answering());
        expect(plan.frame.held).toStrictEqual({ ran: false, contextTokens: 9_000 });
        expect(plan.frame.held?.moving).toBeUndefined();
        expect(plan.held).toMatchObject({ reason: "stopped", input: trimmed });
        expect(plan.held?.move).toBeUndefined();
        expect(plan.held?.carryRefused).toBeUndefined();
    });

    // Trimmed onto another account, the account refused the carry exactly as a whole-session carry: booked there fresh.
    test("a trimmed re-run carried onto another account that refused before it answered is booked there fresh", async () => {
        const trimmed = { ...input, account: "sibling", resume: "trimmed" } as const;
        const plan = await classifyFailure(died, context({ answered: false, turn: trimmed, carriedOff: true }), answering());
        expect(plan.held).toMatchObject({ reason: "limit", carryRefused: true, move: { account: "sibling", carry: false } });
        expect(plan.frame.held?.moving).toBe("sibling");
    });

    test("never answered on an ordinary message is still held, as not having run", async () => {
        expect((await classifyFailure(died, context({ answered: false }), answering())).frame).toStrictEqual({
            ...died,
            held: { ran: false, contextTokens: 9_000 },
            autoResume: "available",
        });
    });
});

describe("a session past its window", () => {
    const overflow: ErrorFrame = { kind: "error", code: "context-overflow", message: "Prompt is too long" };

    // Resuming the session that overflowed only overflows again, so no policy is asked: the daemon opens a fresh one.
    test("is promised a fresh session at once, on no policy, asking nothing", async () => {
        const queries = answering({ policy: "wait" });
        const plan = await classifyFailure(overflow, context(), queries);
        expect(plan).toStrictEqual({
            frame: {
                kind: "error",
                code: "context-overflow",
                message:
                    "Prompt is too long. Resuming this session would only overflow again, so the turn is being sent again in a fresh session that carries the conversation so far and where the work stands.",
                held: { ran: true },
                autoResume: "scheduled",
            },
            writes: [],
            log: {
                level: "error",
                message: "turn failed",
                fields: {
                    turnId: "t-1",
                    provider: "claude",
                    harness: "native",
                    code: "context-overflow",
                    model: "opus",
                    account: "acct",
                    actor: "ada@example.com",
                    conversationId: "c-1",
                    sessionId: "s-1",
                    reason: "Prompt is too long",
                },
            },
            held: { input, reason: "overflow", sessionId: "s-1", ran: true, standing, contextTokens: 9_000 },
        });
        expect(queries.asked).toStrictEqual([]);
    });

    // At most once per turn: the fresh re-run overflowing as well means no session can hold the turn as asked.
    test("on the fresh re-run itself ends, telling the reader to split the task", async () => {
        const rerun = context({ turn: { ...input, resume: "overflow" } });
        const plan = await classifyFailure({ ...overflow, message: "Prompt is too long." }, rerun, answering());
        expect(plan.frame).toStrictEqual({
            kind: "error",
            code: "context-overflow",
            message:
                "Prompt is too long. A fresh session could not hold this turn either: the message, an attachment or a tool output it read is larger than the model's context window. Split the task into smaller steps, or read large files and command output in parts.",
        });
        expect(plan.held).toBeUndefined();
    });

    test("without a conversation goes out bare, in the provider's words", async () => {
        const plan = await classifyFailure(overflow, context({ turn: { agent: "claude", harness: "native", prompt: "ship it" } }), answering());
        expect(plan.frame).toBe(overflow);
        expect(plan.held).toBeUndefined();
    });
});

test("a coded failure with a remedy of its own is logged as a failure and goes out bare", async () => {
    const coded: ErrorFrame = { kind: "error", code: "context-window-too-small", message: "too small" };
    const plan = await classifyFailure(coded, context({ sessionId: undefined, model: undefined, attribution: {} }), answering());
    expect(plan).toStrictEqual({
        frame: coded,
        writes: [],
        log: {
            level: "error",
            message: "turn failed",
            fields: {
                turnId: "t-1",
                provider: "claude",
                harness: "native",
                code: "context-window-too-small",
                conversationId: "c-1",
                reason: "too small",
            },
        },
        held: undefined,
    });
});

// The run id is what the transcript's rows carry, the turn id what the activity log does: the line names both.
test("a failure's line names the run carrying the turn beside its turn id", async () => {
    const coded: ErrorFrame = { kind: "error", code: "context-window-too-small", message: "too small" };
    const plan = await classifyFailure(coded, context({ run: "run-7" }), answering());
    expect(plan.log.fields).toMatchObject({ turnId: "t-1", run: "run-7" });
});

test("the log keeps a failure's sentence to its first stretch", async () => {
    const long: ErrorFrame = { kind: "error", message: "x".repeat(ERROR_MESSAGE_CHARS + 50) };
    expect((await classifyFailure(long, context({ turn: { agent: "claude", harness: "native", prompt: "p" } }), answering())).log.fields["reason"]).toBe("x".repeat(ERROR_MESSAGE_CHARS));
});

// The one decision the frame dresses and the settle records: whether a failure holds the turn, and for which wall.
const overflowed: ErrorFrame = { kind: "error", code: "context-overflow", message: "Prompt is too long" };
const refusedToken: ErrorFrame = { kind: "error", code: "claude-token-refused", message: "401" };
const outage: ErrorFrame = { kind: "error", code: "provider-outage", message: "overloaded" };
test.each([
    ["a spent allowance", "limit", limit, {}],
    ["an outage within its budget", "outage", outage, { outage: { attempt: 0, retryAt: NOW } }],
    ["an outage past its budget", undefined, outage, { outage: { attempt: OUTAGE_MAX_ATTEMPTS, retryAt: NOW } }],
    ["a refused credential that will be re-minted", "auth", refusedToken, { remint: { account: "acct", refusedToken: "tok-1" } }],
    ["a refused credential that will not", undefined, refusedToken, {}],
    ["a first overflow", "overflow", overflowed, {}],
    ["the fresh re-run's own overflow", undefined, overflowed, { turn: { ...input, resume: "overflow" } }],
    ["an overflow on a stopped resume", "overflow", overflowed, { turn: { ...input, resume: "stopped" } }],
    ["an uncoded death after an answer", "stopped", died, {}],
    ["one before any answer", "stopped", died, { answered: false }],
    ["a stopped resume never answered", undefined, died, { answered: false, turn: { ...input, resume: "stopped" } }],
    ["a stopped resume that answered", "stopped", died, { turn: { ...input, resume: "stopped" } }],
    ["a carried re-run refused unanswered", "limit", died, { answered: false, carriedOff: true, turn: { ...input, account: "sibling", resume: "carried" } }],
    ["a carried re-run that answered first", "stopped", died, { turn: { ...input, account: "sibling", resume: "carried" } }],
    ["a coded failure with a remedy of its own", undefined, { kind: "error", code: "context-window-too-small", message: "too small" }, {}],
    ["an uncoded death with no conversation", undefined, died, { turn: { agent: "claude", harness: "native", prompt: "ship it" } }],
] as const)("%s is held as %s", async (_case, reason, event, change) => {
    expect((await classifyFailure(event, context(change), answering({ way }))).held?.reason).toBe(reason);
});

// Google's "Verify your account to continue." names no account, and on a routed turn the proxy chose it: the frame
// says which accounts wait on their owner and where the fix is, and keeps Google's sentence when none is benched yet.
describe("a routed turn Google refused until an account is verified", () => {
    const verify: ErrorFrame = { kind: "error", message: "Verify your account to continue." };
    const routed = context({ provider: "gemini", turn: { agent: "gemini", harness: "native", prompt: "p" }, account: undefined });

    test("names the one account waiting", async () => {
        const plan = await classifyFailure(verify, routed, answering({ verifying: ["a@example.com"] }));
        expect(plan.frame.message).toBe(
            "Google wants an account verified before it takes turns again: a@example.com. Open Sandbox ▸ Agent and follow the Verify link on its row.",
        );
        // The log keeps the provider's own words, which is what a search for the failure finds.
        expect(plan.log.fields["reason"]).toBe("Verify your account to continue.");
    });

    test("names the first few of many and counts the rest", async () => {
        const plan = await classifyFailure(verify, routed, answering({ verifying: ["a@x", "b@x", "c@x", "d@x", "e@x"] }));
        expect(plan.frame.message).toBe(
            "Google wants 5 accounts verified before they take turns again: a@x, b@x, c@x and 2 more. Open Sandbox ▸ Agent and follow the Verify link on each row.",
        );
    });

    // Uncoded, it was a turn that stopped short: the stop ladder re-ran it into the same wall and its record kept no code
    // (sub-yard-berw, 2026-11-29). Coded, nothing re-runs it, and the log files it as a refusal under its code.
    test("is coded, held for nothing and logged as a refusal, whether or not the door coded it", async () => {
        for (const frame of [verify, { ...verify, code: "account-not-verified" } as const]) {
            const plan = await classifyFailure(frame, routed, answering({ verifying: ["a@example.com"] }));
            expect(plan.frame.code).toBe("account-not-verified");
            expect(plan.held).toBeUndefined();
            expect(plan.frame.autoResume).toBeUndefined();
            expect(plan.writes).toStrictEqual([]);
            expect(plan.log).toMatchObject({ level: "warn", message: "turn refused", fields: { code: "account-not-verified" } });
        }
        expect((await classifyFailure(verify, routed, answering())).frame.code).toBe("account-not-verified");
    });

    test("keeps Google's sentence when nothing is benched for it yet, and never asks about a native provider", async () => {
        expect((await classifyFailure(verify, routed, answering())).frame.message).toBe("Verify your account to continue.");
        const native = answering({ verifying: ["a@x"] });
        expect((await classifyFailure(verify, context(), native)).frame.message).toBe(
            "Verify your account to continue.",
        );
        expect(native.asked.some(([question]) => question === "awaitingVerification")).toBe(false);
    });
});

// The provider's safety classifier stopped the turn: nothing re-runs it by itself, whatever the conversation answers
// for a stopped turn, and the hold keeps where the session is cut back to for the person's press.
describe("a turn the safety classifier stopped", () => {
    const flagged: ErrorFrame = {
        kind: "error",
        code: "safeguard-flagged",
        message: "API Error: Opus 5.5's safeguards flagged this message.",
        refusal: { category: "cyber", resumeAt: "entry-7" },
    };

    test("is held for a press with its resume point, offered and never scheduled, asking no policy", async () => {
        const queries = answering({ policy: "retry", rung: 1_800_000_060_500 });
        const plan = await classifyFailure(flagged, context(), queries);
        expect(plan.frame).toStrictEqual({ ...flagged, held: { ran: true, contextTokens: 9_000 }, autoResume: "available" });
        expect(plan.held).toStrictEqual({
            input,
            reason: "flagged",
            sessionId: "s-1",
            ran: true,
            standing,
            contextTokens: 9_000,
            resumeAt: "entry-7",
        });
        expect(plan.writes).toStrictEqual([]);
        expect(plan.log.level).toBe("warn");
        expect(queries.asked).toStrictEqual([]);
    });

    test("with no resume point the CLI named is held for a plain resume", async () => {
        const plan = await classifyFailure({ ...flagged, refusal: { category: "cyber" } }, context(), answering());
        expect(plan.held).toStrictEqual({ input, reason: "flagged", sessionId: "s-1", ran: true, standing, contextTokens: 9_000 });
    });

    test("goes out bare without a conversation to hold it on", async () => {
        const plan = await classifyFailure(flagged, context({ turn: { agent: "claude", harness: "native", prompt: "ship it" } }), answering());
        expect(plan.frame).toBe(flagged);
        expect(plan.held).toBeUndefined();
    });
});

// A loop with a sign-in of its own (Kimi CLI, Grok Build) ran on that sign-in, so its refusal names it: filed under no
// account, a spent first sign-in read like every other and took each turn naming none (2026-10-29).
describe("a spent allowance on a routed provider", () => {
    const kimi = (harness: "native" | "vendor") =>
        context({ turn: { agent: "kimi", harness, prompt: "ship it", conversationId: "c-1" }, provider: "kimi", model: "kimi-k3", account: "cli-a", attribution: { ...attribution, account: "cli-a" } });
    const filedAccount = async (harness: "native" | "vendor") => {
        const write = (await classifyFailure(limit, kimi(harness), answering({ way }))).writes.find((candidate) => candidate.kind === "provider-refusal");
        return write?.kind === "provider-refusal" ? write.refusal.account : "none filed";
    };

    test("names the sign-in a vendor CLI loop ran on", async () => {
        expect(await filedAccount("vendor")).toBe("cli-a");
    });

    test("names no account where the translator picked the credential", async () => {
        expect(await filedAccount("native")).toBeUndefined();
    });
});

/* WHICH HOLD A FAILURE MAKES IS ITS CODE'S COURSE IN THE CONTRACT'S TABLE (failure-codes.ts), the row every window's offer
   reads too. Before it, only a death nothing coded was held for a press: a turn that hit its own iteration or time
   ceiling (turn-cap) or ended incomplete was held by nothing, no window offered to carry it on, and people typed
   "Continue" by hand (2026-11). */
describe("a failure, by its code's course", () => {
    // The fact each wall's hold stands on beside its code; none for the walls whose code alone decides.
    interface Wall {
        readonly held: HeldReason | undefined;
        readonly change?: Partial<FailureContext>;
    }
    const WALLS = {
        limit: { held: "limit" },
        outage: { held: "outage", change: { outage: { attempt: 0, retryAt: NOW } } },
        remint: { held: "auth", change: { remint: { account: "acct", refusedToken: "tok-1" } } },
        overflow: { held: "overflow" },
        flagged: { held: "flagged" },
        carry: { held: "stopped" },
        door: { held: undefined },
        bare: { held: undefined },
        note: { held: undefined },
    } satisfies { readonly [C in FailureCourse]: Wall };
    const wallOf = (code: string | undefined): Wall => WALLS[failureCourseOf(code)];
    const codes = [...AgentErrorCodeSchema.options, undefined].map((code) => [code ?? "uncoded", code] as const);

    test.each(codes)("%s on a conversation is held as its course says, standing on its wall's own fact", async (_name, code) => {
        const wall = wallOf(code);
        const plan = await classifyFailure({ kind: "error", code, message: "words" }, context(wall.change), answering({ way }));
        expect([code, plan.held?.reason]).toStrictEqual([code, wall.held]);
        // A hold the frame does not promise is one no window offers: every held frame says so.
        expect([code, plan.held === undefined || plan.frame.held !== undefined || plan.frame.autoResume !== undefined]).toStrictEqual([code, true]);
    });

    // Without the breaker's state or a credential to re-mint, an outage and a refused token hold nothing.
    test.each(codes)("%s without its wall's own fact holds only where its code alone decides", async (_name, code) => {
        const course = failureCourseOf(code);
        const plan = await classifyFailure({ kind: "error", code, message: "words" }, context(), answering({ way }));
        const holds = course === "limit" || course === "overflow" || course === "flagged" || course === "carry";
        expect([code, plan.held !== undefined]).toStrictEqual([code, holds]);
    });

    test.each(codes)("%s holds nothing off a conversation", async (_name, code) => {
        const wall = wallOf(code);
        const plan = await classifyFailure({ kind: "error", code, message: "words" }, context({ ...wall.change, turn: { agent: "claude", harness: "native", prompt: "ship it" } }), answering());
        expect([code, plan.held]).toStrictEqual([code, undefined]);
    });

    // A ceiling re-run by a clock is the runaway it exists to stop: offered for a press, whatever the conversation
    // answers for a stop and however far a ladder got, asking neither.
    test.each(["turn-cap", "harness-incomplete"] as const)("%s is held for a press alone, never laddered", async (code) => {
        const event: ErrorFrame = { kind: "error", code, message: "Reached the turn's own ceiling." };
        const queries = answering({ policy: "retry", made: 1, rung: 1_800_000_060_500 });
        const plan = await classifyFailure(event, context(), queries);
        // The frame says so too, so the window that watched it asks no question nothing would act on.
        expect(plan.frame).toStrictEqual({ ...event, held: { ran: true, contextTokens: 9_000, pressOnly: true }, autoResume: "available" });
        expect(plan.held).toStrictEqual({ input, reason: "stopped", pressOnly: true, sessionId: "s-1", ran: true, standing, contextTokens: 9_000 });
        expect(queries.asked).toStrictEqual([]);
    });

    test("a death nothing coded still climbs the ladder, and is not held for a press alone", async () => {
        const queries = answering({ policy: "retry", made: 1, rung: 1_800_000_060_500 });
        const plan = await classifyFailure(died, context(), queries);
        expect(plan.frame).toMatchObject({ autoResume: "scheduled", nextAt: 1_800_000_061, retries: { made: 1, max: RETRY_LADDER_TRIES } });
        expect(plan.held).toMatchObject({ reason: "stopped" });
        expect(plan.held?.pressOnly).toBeUndefined();
        expect(plan.frame.kind === "error" ? plan.frame.held?.pressOnly : "not an error frame").toBeUndefined();
        expect(queries.asked).toStrictEqual([
            ["breakPolicy", "c-1", "stopped"],
            ["stopLadder", "c-1"],
        ]);
    });
});
