import { cursorLimitFrame, cursorRunErrorFrame, refusesAccount } from "./cursor-failures.js";

/* Cursor reports a spent plan as a run that ENDED in error, not as a thrown RateLimitError — the SDK keeps that class
   for an HTTP 429. The frame went out uncoded, so classify-failure.ts filed no refusal and no observed limit, the child
   took no hold and no re-run, and `agents providers` still read "not metered" two days later. Seven subagent turns were
   refused for a spent Cursor plan with not one line written down (2026-10-13). */

// Cursor's own sentence, verbatim from the daemon log of the turns that were lost.
const OUT_OF_USAGE =
    `Increase limits for faster responses You're out of usage. Switch to Auto or Composer 2.5, or ask your admin to increase your limit to continue.`;
const FORBIDDEN = `[role_forbidden] Cloud Agent is not available for non-billable admins.`;
const SPENT = { code: "rate_limit" };
// Requests turned away with nothing shown spent: waited out, with nothing filed against the account (2026-11-19: each was
// `rate_limit`, which on a plan with nothing to poll stood until a turn answered).
const THROTTLED = { code: "provider-outage", throttle: true };

test.each([
    ["Cursor's own out-of-usage sentence", { message: OUT_OF_USAGE }, SPENT],
    ["a quota's code, whatever the sentence", { message: "The agent stopped.", code: "quota_exceeded" }, SPENT],
    ["a usage limit's code", { message: "The agent stopped.", code: "usage_limit" }, SPENT],
    ["a code that shows no plan run out", { message: "The agent stopped.", code: "resource_exhausted" }, THROTTLED],
    ["the same code beside words that do", { message: OUT_OF_USAGE, code: "resource_exhausted" }, SPENT],
    // 2026-10-17: a 403 the SDK files under its catch-all class, with the server's code in brackets and on the error.
    ["an account refused outright, by the bracket", { message: FORBIDDEN }, { message: FORBIDDEN, code: "account-not-entitled" }],
    ["an account refused outright, by the code", { message: "Forbidden.", code: "role_forbidden" }, { code: "account-not-entitled" }],
])("a run that ended on %s is coded for what it is", (_what, error, frame) => {
    expect(cursorRunErrorFrame(error)).toMatchObject({ kind: "error", ...frame });
});

// An unknown vendor code must not become a daemon code: nothing books a re-run past a wall it has not recognised.
test("any other ending goes out uncoded, and one that says nothing says something", () => {
    const message = "The repository could not be cloned.";
    expect(cursorRunErrorFrame({ message, code: "internal" })).toEqual({ kind: "error", message });
    expect(cursorRunErrorFrame({ message: "" })).toEqual({ kind: "error", message: "The Cursor turn failed." });
    expect(refusesAccount(undefined, `[repository_access] The repository is not covered.`)).toBe(false);
});

// The SDK's RateLimitError is an HTTP 429 (cursor-agent.ts codedError), read by the same rule as a run's ending.
test("a 429 the SDK throws is a throttle unless its code or words show the plan spent", () => {
    expect(cursorLimitFrame("Too many requests, slow down.", undefined)).toMatchObject(THROTTLED);
    expect(cursorLimitFrame("Too many requests, slow down.", "usage_limit")).toMatchObject(SPENT);
});
