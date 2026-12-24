import { RETRY_HORIZON_S } from "../../../../usage/reset-sentences.js";
import type { ErrorFrame } from "../classify-failure.js";
import { limitCause, type LimitEvidence, limitFrame, saysSpent, throttleAsOutage, throttled } from "./limit-cause.js";
import { SPENT_WORDS, THROTTLE_WORDS } from "./limit-cause.testing.js";

/* ONE DECISION FOR EVERY RUNTIME: A RATE LIMIT IS A SPENT ALLOWANCE ONLY ON EVIDENCE. 2026-11-14 to -19: Google's bare
   RESOURCE_EXHAUSTED, Anthropic's API 429s, Codex's and Cursor's were each coded `rate_limit` and filed on the refusal
   ledger, holding healthy accounts spent until a reading or a turn answered it. */

const NOW = 1_800_000_000_000;
const NOW_S = NOW / 1000;

test.each<["spent" | "throttle", string, LimitEvidence]>([
    // The provider's own words for a spent allowance decide it, whatever else is said.
    ...Object.entries(SPENT_WORDS).map(([who, said]): ["spent", string, LimitEvidence] => ["spent", `${who}'s own words, over the gateway's throttle`, { said, spent: true, gateway: () => "throttled" }]),
    ...Object.entries(THROTTLE_WORDS).map(([who, said]): ["throttle", string, LimitEvidence] => ["throttle", `${who} turning requests away, with nothing else`, { said }]),
    ["spent", "a key out of credit, a wall no wait lifts", { said: "402 Insufficient Balance" }],
    ["throttle", "a throttle the gateway handed back, over the loop's guess and the records", { spent: true, retryAt: NOW_S + 3_600, gateway: () => "throttled" }],
    ["spent", "a spent allowance the gateway filed", { said: THROTTLE_WORDS.google, gateway: () => "spent" }],
    ["spent", "a typed signal that the allowance ran out", { said: THROTTLE_WORDS.codex, spent: true }],
    ["spent", "an instant to ask again past a retry's horizon", { retryAt: NOW_S + RETRY_HORIZON_S + 1 }],
    ["throttle", "one within it", { retryAt: NOW_S + RETRY_HORIZON_S }],
    ["throttle", "nothing at all", {}],
    ["throttle", "a wording nobody foresaw", { said: "429 the provider rephrased everything" }],
])("%s: %s", (cause, _evidence, evidence) => {
    expect(limitCause({ ...evidence, now: NOW })).toBe(cause);
});

// A quota's reset was read as spent by the word "quota" alone: Google's countdown of a few seconds to its next request
// filed each account that gave it spent. A reset is judged by the instant it names, in a JSON body too.
const cooldown = (seconds: number) => `429 {"error":{"code":"model_cooldown","message":"cooling down","reset_seconds":${seconds}}}`;
const google = (countdown: string) => `{"error":{"code":429,"message":"You have exhausted your capacity on this model. Your quota will reset after ${countdown}.","status":"RESOURCE_EXHAUSTED"}}`;
test.each([
    [cooldown(RETRY_HORIZON_S + 60), true],
    [cooldown(RETRY_HORIZON_S - 60), false],
    ["Rate limited. Resets in 3h.", true],
    ["Rate limited. Resets in 30s.", false],
    [google("0s"), false],
    [google("3h20m35s"), true],
    // With no instant, a quota's reset still says the allowance ran out.
    ["Your quota will reset when the current 5-hour window ends.", true],
])("%s says an allowance is spent: %p", (said, spent) => {
    expect(saysSpent(said, NOW)).toBe(spent);
});

test("the sandbox's own sentence is no evidence, and is replaced where it said an allowance was spent", () => {
    const own: ErrorFrame = { kind: "error", code: "rate_limit", message: "Claude usage limit reached. Send again once it resets.", own: true };
    const frame = limitFrame(own);
    expect(frame).toMatchObject({ code: "provider-outage", throttle: true, own: true });
    expect(frame.message).not.toContain("usage limit reached");
    expect(limitFrame({ ...own, own: undefined })).toMatchObject({ code: "rate_limit" });
});

test("a throttle's frame is an outage marked so, without the loop's retry instant, the provider's words read and kept", () => {
    const frame = throttled({ kind: "error", code: "rate_limit", message: `429 {"error":{"code":429,"message":"${THROTTLE_WORDS.google}","status":"RESOURCE_EXHAUSTED"}}`, resetsAt: NOW_S + 30 });
    expect(frame).toMatchObject({ kind: "error", code: "provider-outage", throttle: true });
    expect(frame.resetsAt).toBeUndefined();
    expect(frame.message).toMatch(/^429 Resource has been exhausted \(e\.g\. check quota\)\. \(RESOURCE_EXHAUSTED\)\. The provider/u);
});

test("the door re-codes only a routed turn's rate limit the gateway handed back as a throttle", () => {
    const routed = { provider: "gemini", model: "gemini-3.8-flash-high", turn: { harness: "opencode" } } as const;
    const limit: ErrorFrame = { kind: "error", code: "rate_limit", message: THROTTLE_WORDS.google };
    expect(throttleAsOutage(limit, routed, () => "throttled")).toMatchObject({ code: "provider-outage", throttle: true });
    for (const [event, context, verdict] of [
        [limit, routed, "spent"],
        // The runtime's call stands where the gateway saw neither.
        [limit, routed, undefined],
        // Held at the door it sent nothing, so no verdict of the gateway's is about it.
        [limit, { ...routed, door: true }, "throttled"],
        [limit, { provider: "claude", model: "opus", turn: { harness: "claude-code" } }, "throttled"],
        [{ ...limit, code: "provider-outage" }, routed, "throttled"],
    ] satisfies [ErrorFrame, Parameters<typeof throttleAsOutage>[1], "spent" | "throttled" | undefined][]) {
        expect(throttleAsOutage(event, context, () => verdict)).toBe(event);
    }
});
