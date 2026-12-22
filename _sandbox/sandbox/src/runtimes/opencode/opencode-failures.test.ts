import { OPENCODE_GEMINI_PROVIDER } from "@intentic/sandbox-contract/models/provider-specs";
import { opt } from "../../opt.js";
import { RETRY_HORIZON_S } from "../../usage/reset-sentences.js";
import { type EventOf, sessionNotice } from "./opencode-frames.js";
import { executionErrorFrame, OUTAGE_ATTEMPTS, RATE_LIMIT_PATIENCE_MS, retryFrame, retryHandover, type StructuredError } from "./opencode-failures.js";
import { OPENCODE_XAI_PROVIDER } from "./xai-models.js";
import { SPENT_WORDS, THROTTLE_WORDS } from "../../agent/run/frames/limits/limit-cause.testing.js";

// How an OpenCode turn's failures are coded: OpenCode 2's own failure types first (the types its 2.0.26 build gives a
// provider's answer), the sentence only where the type says nothing more.

const GOOGLE = { provider: OPENCODE_GEMINI_PROVIDER, model: "gemini-pro-agent" };
const GROK = { provider: OPENCODE_XAI_PROVIDER, model: "grok-4" };
const failure = (type: string, message: string, status?: number): StructuredError => ({ type, message, ...opt("status", status) });

describe("an execution's failure", () => {
    test.each([
        ["provider.quota", "You have used up your allowance", undefined, "rate_limit"],
        ["provider.transport", "ConnectionRefused: Unable to connect.", undefined, "provider-outage"],
        ["provider.internal", "No capacity available for model gemini-pro-agent", 503, "provider-outage"],
        ["provider.timeout", "The request timed out", undefined, "provider-outage"],
        // A 5xx is the provider's trouble whatever OpenCode called it.
        ["provider.invalid-output", "Bad gateway", 502, "provider-outage"],
    ] as const)("typed %s is coded %#", (type, message, status, code) => {
        expect(executionErrorFrame(failure(type, message, status), GOOGLE)).toEqual({ kind: "error", code, message });
    });

    /* A rate limit OpenCode typed `provider.rate-limit`, or a 429 under no type of its own, is a spent allowance only
       where its words or the body behind them show one (limit-cause.ts); otherwise the throttle it is, waited out on the
       backoff with nothing filed. 2026-11-19: each was `rate_limit`, filed against Google's accounts and Grok's. */
    test.each([
        ["provider.rate-limit", THROTTLE_WORDS.google, undefined],
        ["unknown", "slow down", 429],
    ] as const)("typed %s with words that show nothing spent is a throttle", (type, message, status) => {
        expect(executionErrorFrame(failure(type, message, status), GOOGLE)).toMatchObject({ kind: "error", code: "provider-outage", throttle: true });
    });

    test("a rate limit whose words, or the body behind them, show an allowance spent is one", () => {
        expect(executionErrorFrame(failure("provider.rate-limit", SPENT_WORDS.google, 429), GOOGLE)).toEqual({ kind: "error", code: "rate_limit", message: SPENT_WORDS.google });
        const body: StructuredError = { type: "provider.rate-limit", message: "429 Too Many Requests", status: 429, response: { body: `{"error":{"message":"${SPENT_WORDS.google}"}}` } };
        expect(executionErrorFrame(body, GOOGLE)).toEqual({ kind: "error", code: "rate_limit", message: "429 Too Many Requests" });
    });

    // Z.ai refuses a model its plan lacks, and a plan that expired, with a 429, which OpenCode types as a quota run out:
    // held for a reset that never comes, where another model, or a renewed plan, is the way on.
    test("a plan that lacks the model, or expired, is not a spent allowance, whatever OpenCode typed it", () => {
        const zai = { provider: "intentic-route-zai", model: "glm-5.4" };
        const lacks = failure("provider.quota", "Your current subscription plan does not yet include access to GLM-5.4", 429);
        const expired = failure("provider.quota", "Your GLM Coding Plan package has expired and is temporarily unavailable.", 429);
        expect(executionErrorFrame(lacks, zai)).toMatchObject({ code: "model-unavailable" });
        expect(executionErrorFrame(expired, zai)).toMatchObject({ code: "account-not-entitled" });
        expect(retryHandover({ attempt: 1, at: 5_000, error: lacks }, 60_000, 0)).toMatchObject({ code: "model-unavailable" });
    });

    test("a model OpenCode cannot route is off the picker on Google, and reloads xAI's catalog on Grok", () => {
        const unroutable = failure("provider.no-route", "Model unavailable: intentic-gemini/gemini-pro-agent");

        expect(executionErrorFrame(unroutable, GOOGLE)).toMatchObject({ kind: "error", code: "model-unavailable" });
        expect(executionErrorFrame(unroutable, GOOGLE).message).toContain("gemini-pro-agent");
        expect(executionErrorFrame(unroutable, GROK)).toEqual({ kind: "error", code: "grok-model-invalid", message: unroutable.message });
    });

    // An overflow is an invalid request to most providers: read before the type, so it is re-run fresh rather than held.
    test("a session past the model's window is coded context-overflow whatever type it came under", () => {
        const overflow = failure("provider.invalid-request", "prompt is too long: 210000 tokens > 200000 maximum");

        expect(executionErrorFrame(overflow, GOOGLE)).toEqual({ kind: "error", code: "context-overflow", message: overflow.message });
    });

    // OpenCode's words when a step finishes `content-filter` (Gemini's SAFETY, PROHIBITED_CONTENT, BLOCKLIST… or a prompt's
    // blockReason): six such turns on gemini-3.8-flash-high went out uncoded and were re-run on the stopped ladder into
    // the same filter (2026-11-01). Held for a person instead, never re-run by a clock.
    test("a response the provider's filter blocked is held for a person as safeguard-flagged", () => {
        const blocked = failure("provider.content-filter", "Provider blocked the response");
        const withheld = failure("provider.content-filter", "Google withheld its output (PROHIBITED_CONTENT)");

        expect(executionErrorFrame(blocked, GOOGLE)).toEqual({ kind: "error", code: "safeguard-flagged", message: "Provider blocked the response" });
        expect(executionErrorFrame(withheld, GOOGLE)).toEqual({ kind: "error", code: "safeguard-flagged", message: withheld.message });
        // The same words under no type of OpenCode's are not read as a block.
        expect(executionErrorFrame(failure("unknown", "Provider blocked the response"), GOOGLE)).toEqual({ kind: "error", message: "Provider blocked the response" });
    });

    test("a type that says nothing more falls back on the sentence, and a sentence that says nothing stays uncoded", () => {
        expect(executionErrorFrame(failure("unknown", "Rate limit exceeded, retry later"), GOOGLE)).toMatchObject({ code: "provider-outage", throttle: true });
        expect(executionErrorFrame(failure("unknown", SPENT_WORDS.google), GOOGLE)).toMatchObject({ code: "rate_limit" });
        expect(executionErrorFrame(failure("unknown", "Model not found: grok-9. Did you mean grok-4?"), GROK)).toMatchObject({ code: "grok-model-invalid" });
        expect(executionErrorFrame(failure("tool.execution", "The edit did not apply"), GOOGLE)).toEqual({ kind: "error", message: "The edit did not apply" });
    });
});

describe("a retry OpenCode scheduled", () => {
    const NOW = 1_000_000;
    const CAP_LEFT = 20 * 60_000;
    const retry = (error: StructuredError, attempt: number, waitMs: number) => ({ error, attempt, at: NOW + waitMs });

    test("a filter's block is OpenCode's to retry, but handed over as held once its wait would pass the turn's cap", () => {
        const blocked = failure("provider.content-filter", "Provider blocked the response");
        expect(retryHandover(retry(blocked, 1, 30_000), CAP_LEFT, NOW)).toBeUndefined();
        expect(retryHandover(retry(blocked, 1, CAP_LEFT), CAP_LEFT, NOW)).toEqual({ kind: "error", code: "safeguard-flagged", message: "Provider blocked the response" });
    });

    test("a short rate limit and an outage's first tries are OpenCode's to wait out", () => {
        expect(retryHandover(retry(failure("provider.rate-limit", "slow down", 429), 2, 30_000), CAP_LEFT, NOW)).toBeUndefined();
        expect(retryHandover(retry(failure("provider.internal", "No capacity", 503), OUTAGE_ATTEMPTS - 1, 4_000), CAP_LEFT, NOW)).toBeUndefined();
    });

    test("a spent quota is handed over at once, with the reset OpenCode named", () => {
        expect(retryHandover(retry(failure("provider.quota", "quota exceeded"), 2, 5_000), CAP_LEFT, NOW)).toEqual({
            kind: "error",
            code: "rate_limit",
            message: "quota exceeded",
            resetsAt: Math.ceil((NOW + 5_000) / 1_000),
        });
    });

    // 2026-10-17: Google said "Resets in 166h40m39s" and the turn was booked fifteen minutes out, at OpenCode's capped
    // retry, and refused again.
    test("a quota whose vendor names its own reset is handed over at that reset, not at OpenCode's capped retry", () => {
        const said = "Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 166h40m39s.";
        expect(retryHandover(retry(failure("provider.quota", said, 429), 2, 15 * 60_000), CAP_LEFT, NOW)).toMatchObject({
            code: "rate_limit",
            resetsAt: Math.ceil(NOW / 1_000 + 166 * 3_600 + 40 * 60 + 39),
        });
    });

    // A wait the provider put further out than a retry is a pool reopening; one inside it, a throttle that outlasted
    // patience, handed to the outage's backoff with no reset (2026-11-19: both were a spent allowance, filed).
    test("a rate limit whose wait outlasts the turn's patience is handed over: spent past a retry's horizon, else a throttle", () => {
        const past = RETRY_HORIZON_S * 1_000 + 60_000;
        expect(retryHandover(retry(failure("provider.rate-limit", "slow down", 429), 2, past), CAP_LEFT, NOW)).toMatchObject({
            code: "rate_limit",
            resetsAt: Math.ceil((NOW + past) / 1_000),
        });
        const throttle = retryHandover(retry(failure("provider.rate-limit", "slow down", 429), 2, RATE_LIMIT_PATIENCE_MS + 1_000), CAP_LEFT, NOW);
        expect(throttle).toMatchObject({ code: "provider-outage", throttle: true });
        expect(throttle?.resetsAt).toBeUndefined();
    });

    test("a rate limit whose words show an allowance spent is handed over at once, however short OpenCode's wait", () => {
        expect(retryHandover(retry(failure("provider.rate-limit", SPENT_WORDS.google, 429), 2, 5_000), CAP_LEFT, NOW)).toMatchObject({ code: "rate_limit" });
    });

    test("an outage that keeps failing is handed to the daemon's backoff", () => {
        expect(retryHandover(retry(failure("provider.internal", "No capacity", 503), OUTAGE_ATTEMPTS, 8_000), CAP_LEFT, NOW)).toEqual({
            kind: "error",
            code: "provider-outage",
            message: "No capacity",
        });
    });

    // The turn would end on its cap before the retry came: waiting for it only turns a resumable failure into a timeout.
    test("any retry falling past what is left of the turn's cap is handed over", () => {
        expect(retryHandover(retry(failure("provider.transport", "socket hang up"), 2, 60_000), 30_000, NOW)).toMatchObject({ code: "provider-outage" });
        expect(retryHandover(retry(failure("provider.rate-limit", "slow down", 429), 2, 60_000), 30_000, NOW)).toMatchObject({ code: "provider-outage", throttle: true });
    });

    test("is shown as a wait, a rate limit by its status", () => {
        expect(retryFrame({ attempt: 2, at: 5, error: failure("provider.rate-limit", "slow down") })).toEqual({ kind: "provider_retry", attempt: 2, nextAttemptAt: 5, status: 429 });
        expect(retryFrame({ attempt: 3, at: 9, error: failure("provider.transport", "socket hang up") })).toEqual({ kind: "provider_retry", attempt: 3, nextAttemptAt: 9 });
    });
});

// What an OpenCode session says of itself between its calls is filed as every loop's is: a compaction as one, so the
// notes the summary dropped are said again (opencode-frames.ts sessionNotice).
const compacted = (reason: "auto" | "manual"): EventOf<"session.compaction.ended"> => ({
    id: "evt_1",
    created: 1,
    type: "session.compaction.ended",
    durable: { aggregateID: "s1", seq: 1, version: 1 },
    data: { sessionID: "s1", reason, text: "summary" },
});

test("a compaction is filed as every loop's is, and a delta is no session notice", () => {
    expect(sessionNotice(compacted("auto"))).toEqual({ kind: "compact", trigger: "auto" });
    expect(sessionNotice(compacted("manual"))).toEqual({ kind: "compact", trigger: "manual" });
    expect(sessionNotice({ id: "evt_2", created: 2, type: "session.text.delta", data: { sessionID: "s1", assistantMessageID: "m1", ordinal: 0, delta: "hi" } })).toBeUndefined();
});
