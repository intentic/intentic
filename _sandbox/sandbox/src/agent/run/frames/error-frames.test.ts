import type { AgentErrorCode } from "@intentic/sandbox-contract/events/agent-events";
import { isRateLimited, withStderrTail } from "../../../engines/failure-sentences.js";
import { codedFailure, type FailureRule, refusalBehindFailure, retryLimitFrame } from "./error-frames.js";
import { THROTTLE_WORDS } from "./limits/limit-cause.testing.js";

/* ONE READING OF A FAILURE'S WORDS, FOR EVERY RUNTIME. Each loop used to read its vendor's sentences with its own list,
   and several read none (a thrown frame, Cursor, Muse's, a decorator's), so the same provider sentence was a held spent
   allowance on one loop and a dead turn re-run into the same wall on another. The door every runtime's frames go out by
   reads them all with this. The words below are real ones, taken from this sandbox's transcripts (2026-10-20). */

// What the door codes, whichever loop said it. A rate limit is a spent allowance only where the words show one
// (limit-cause.ts); the rest are throttles, below.
const CODED: readonly (readonly [string, AgentErrorCode])[] = [
    ["Increase limits for faster responses You're out of usage. Switch to Auto or Composer 2.5, or ask your admin to increase your limit to continue.", "rate_limit"],
    ["You’ve hit your usage limit. To get more access now, send a request to your admin or try again at 4:11 PM.", "rate_limit"],
    ["Your team has reached its usage limit Click Continue to enable on-demand usage", "rate_limit"],
    ["Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 65h4m34s.", "rate_limit"],
    ["You've reached your 5-hour usage limit. Your quota will reset when the current 5-hour window ends.", "rate_limit"],
    ["Failed to authenticate. API Error: 403 You've reached your weekly (7-day) usage limit. Your quota will reset when the current 7-day window ends.", "rate_limit"],
    // Z.ai's documented codes, each a 429 as Claude Code words one (docs.z.ai/api-reference/api-code, 2026-12-22): its two
    // pools run out, a model the plan lacks, a plan that expired. Read by the status all but the first were a throttle.
    ["API Error: Request rejected (429) · Usage limit reached for 5 hour. Your limit will reset at 2026-12-23 02:10:11", "rate_limit"],
    ["API Error: Request rejected (429) · Weekly/Monthly Limit Exhausted. Your limit will reset at 2026-12-27 10:00:00", "rate_limit"],
    ["API Error: Request rejected (429) · Your current subscription plan does not yet include access to GLM-5.4", "model-unavailable"],
    ["API Error: Request rejected (429) · Your GLM Coding Plan package has expired and is temporarily unavailable.", "account-not-entitled"],
    ["API error (status 402 Payment Required): Grok Build usage balance exhausted", "rate_limit"],
    // The same on BigModel, its mainland estate, in its own table's words, and what both answer a dead key with (read live).
    ["您已达到每周/每月使用上限，您的限额将在 2026-12-27 10:00:00 重置", "rate_limit"],
    ["当前订阅套餐暂未开放GLM-5.4权限", "model-unavailable"],
    ["您的 GLM Coding Plan 套餐已到期，暂无法使用，前往官方续订后即可恢复", "account-not-entitled"],
    ["您的账户已欠费，请充值后重试", "key-refused"],
    ["身份验证失败。", "key-refused"],
    // Cursor, five turns in eight minutes on one model (2026-12-22), and Muse Code's own words for a model it is refused.
    ["Claude Opus 5.6 is not included in your weekly usage Buy credits or switch to a Grok model to continue.", "model-unavailable"],
    ["model `muse-spark-1.3` does not exist or you lack access. Run `/model` to pick an available model.", "model-unavailable"],
    ["prompt is too long: maximum context length is 200000 tokens", "context-overflow"],
    ["400 invalid_request_error: Unsupported parameter: prompt_cache_retention is not found for this model", "provider-outage"],
    // A key's prepaid credit spent (2026-11-07, two Anthropic keys): the key's wall, which another model gets past.
    ["Credit balance is too low", "key-refused"],
    ["Your credit balance is too low to access the Anthropic API. Please go to Plans & Billing to upgrade or purchase credits.", "key-refused"],
    ["402 Insufficient Balance", "key-refused"],
    // Mistral's, for a prepaid balance spent, a key with no plan behind it, a mistyped key and a cap the owner set.
    ["402 Out of credits. Top up your balance to restore access.", "key-refused"],
    ["402 You need a subscription to access this API.", "key-refused"],
    ['401 {"detail":"Invalid API Key"}', "key-refused"],
    ["402 Organization spending limit of 50.00 EUR reached.", "rate_limit"],
    // A template or a parameter set refusing what the request carried, on any loop: the settings' fault, nothing filed
    // against the model (OpenCode's own rules would read "Model unavailable" in the same body as the model being gone).
    ['Bad Request: {"error":{"message":"Jinja Exception: reasoning_effort must be one of low, medium, high"}}. Model unavailable', "request-refused"],
    ["Unsupported value: 'reasoning_effort' does not support 'xhigh' with this model.", "request-refused"],
    // A kind of input the session holds that the route does not take (pingdotgg/t3code#54834, #42032).
    ['{"error":{"type":"invalid_request_error","code":"audio_input_unavailable","message":"Audio input is not available.","param":"input"}}', "input-refused"],
    ["No endpoints found that support image input", "input-refused"],
    // Google's 403 VALIDATION_REQUIRED as the translator relays it, alone or after Google's reason (the Gemini turns of
    // 2026-11-20 to 11-29 were re-run on the stop ladder into the same wall, their record carrying no code).
    ["Verify your account to continue.", "account-not-verified"],
    ["Your current account is not eligible for Antigravity. Verify your account to continue.", "account-not-verified"],
];

/* A rate limit whose words show nothing spent: a throttle, an outage marked `throttle` with nothing to file (2026-11-19:
   each was `rate_limit` and filed as a spent allowance, holding a healthy account spent until something answered it).
   Where each was met is said beside it (limit-cause.testing.ts). */
const THROTTLED: readonly string[] = Object.values(THROTTLE_WORDS);

// What the door leaves unnamed: the harness or the sandbox itself breaking, or a provider's words only its own loop can
// read by type (a Claude 401, Cursor's role_forbidden, a 500 the CLI categorised). Unnamed is a kind of its own: the chat
// says so and keeps the words behind a press (failureView.ts), and the daemon re-runs it on the stop ladder.
const UNNAMED: readonly string[] = [
    "No capacity available for model claude-opus-4-6-thinking on the server",
    "unexpected status 503 Service Unavailable: auth_unavailable: no auth available (providers=codex, model=gpt-5.6-sol)",
    "Claude Code process exited with code 143. stderr: Ignoring 13 permissions.allow entries from .claude/settings.json",
    "Claude Code process terminated by signal SIGKILL",
    "stdout maxBuffer length exceeded",
    "fetch failed",
    "EEXIST: file already exists, open '/tmp/intentic-browser-mcp-YrSb9o/identity-43815.json'",
    "stream disconnected before completion: error sending request for url (http://127.0.0.1:8789/v1/responses)",
    "Failed to authenticate. API Error: 401 OAuth access token has been revoked.",
    "[role_forbidden] Cloud Agent is not available for non-billable admins.",
    "API Error: 500 Internal server error. This is a server-side issue, usually temporary — try again in a moment.",
];

test("every runtime's words for a spent allowance, a window outgrown or an unsent parameter are coded at the door", () => {
    expect(CODED.map(([message]) => `${message} → ${codedFailure({ kind: "error", message }).code}`)).toEqual(CODED.map(([message, code]) => `${message} → ${code}`));
});

test("a rate limit whose words show nothing spent is a throttle: an outage marked so, its words kept and said why", () => {
    for (const message of THROTTLED) {
        const frame = codedFailure({ kind: "error", message });
        expect(frame, message).toMatchObject({ code: "provider-outage", throttle: true });
        expect(frame.message, message).toContain("The provider is rate-limiting this model for now, not refusing an allowance");
        expect(frame.resetsAt).toBeUndefined();
    }
    // A vendor's JSON body is read down to its message, before the sandbox's clause is said behind it.
    expect(codedFailure({ kind: "error", message: THROTTLE_WORDS.anthropic }).message).toMatch(/^API Error: 429 This request would exceed the rate limit .* \(rate_limit_error\)\. The provider/u);
});

test("words nothing names stay unnamed, rather than guessed into a code they are not", () => {
    expect(UNNAMED.map((message) => codedFailure({ kind: "error", message }).code)).toEqual(UNNAMED.map(() => undefined));
});

test("a frame its loop coded, or the sandbox worded, comes back as it is", () => {
    const typed = { kind: "error" as const, code: "provider-outage" as const, message: "429 Too Many Requests" };
    const worded = { kind: "error" as const, message: "Pi timed out: nothing for 2m. Its usage limit was never reached.", own: true };
    expect(codedFailure(typed)).toBe(typed);
    expect(codedFailure(worded)).toBe(worded);
});

// A crash's own sentence with what its process printed folded in behind it: the Claude runtime's thrown message and up to
// 2000 characters of the CLI's stderr, the SDK's own tail, Pi's and ACP's. What the process printed is its diagnostics,
// never a provider's limit, whatever number or word it happens to hold (2026-10-21: a stack frame's `cli.js:429:17` and
// a debug line's "usage limit 61%" were each coded `rate_limit`, and filed as a refusal against a healthy account).
test("a crash's stderr is never read as a provider's limit, by a number or a word it happens to hold", () => {
    const stack = "TypeError: Cannot read properties of undefined (reading 'content')\n    at Ab1 (file:///opt/claude/cli.js:429:17)";
    const debug = "[DEBUG] statusline: usage limit 61% of 5-hour window";
    const crashes = [
        `Claude Code process exited with code 1: ${stack}`,
        `Claude Code process exited with code 1. stderr: ${debug}`,
        `Claude Code process exited with code 1. stderr: ${stack}`,
    ];
    expect(crashes.map((message) => codedFailure({ kind: "error", message }).code)).toEqual(crashes.map(() => undefined));
    // The failure's own words, ahead of what the process printed, are still read: a 429 that says nothing spent, a throttle.
    expect(codedFailure({ kind: "error", message: `Pi rejected the prompt: 429 Too Many Requests. stderr: ${debug}` })).toMatchObject({ code: "provider-outage", throttle: true });
    // A 429 is a limit where it is the status, never where it is a line number or part of another.
    for (const sentence of ["API Error: 429", "unexpected status 429", 'upstream said {"code": 429}', "HTTP/1.1 429", "Resource exhausted: retry later", "You hit your rate-limit for this model"]) {
        expect(isRateLimited(sentence), sentence).toBe(true);
    }
    for (const sentence of ["at Ab1 (file:///opt/claude/cli.js:429:17)", "4290 tokens were cached"]) {
        expect(isRateLimited(sentence), sentence).toBe(false);
    }
});

// Devin's spent allowance as the ACP loop folds it (2026-10-28): the sentence, then hundreds of characters of its CLI's
// log lines. Coded, the sentence is the whole story; uncoded, the stderr is the one clue to what broke, and stays.
test("a frame its words coded goes out without the stderr behind them; one nothing named keeps it", () => {
    const quota = "Your weekly usage quota has been exhausted. Visit https://app.devin.ai/settings/usage to purchase on-demand usage or turn on auto-reload.";
    const log = "INFO run_acp_server:session_db_call:session_db_job: chisel_agent::session_db: close time.busy=715µs time.idle=46.6µs";
    const folded = withStderrTail(quota, log);
    // The sentence whole, its full stop included, which the fold took off it.
    expect(codedFailure({ kind: "error", message: folded })).toEqual({ kind: "error", code: "rate_limit", message: quota });
    const refused = "400 invalid_request_error: Unsupported parameter: prompt_cache_retention is not found for this model";
    expect(codedFailure({ kind: "error", message: withStderrTail(refused, log) }).message).not.toContain(log);
    const crash = withStderrTail("Session not found", log);
    expect(codedFailure({ kind: "error", message: crash })).toEqual({ kind: "error", message: crash });
});

test("a runtime's own rules are read before the shared ones, and an unsent parameter before both", () => {
    const own: readonly FailureRule[] = [[(message) => message.includes("not found"), "grok-model-invalid"]];
    expect(codedFailure({ kind: "error", message: "model not found (429)" }, own).code).toBe("grok-model-invalid");
    expect(codedFailure({ kind: "error", message: "model not found (429)" })).toMatchObject({ code: "provider-outage", throttle: true });
    const refused = "400 invalid_request_error: Unsupported parameter: prompt_cache_retention is not found for this model";
    expect(codedFailure({ kind: "error", message: refused }, own)).toEqual({
        kind: "error",
        code: "provider-outage",
        message: `${refused} This parameter was not sent by intentic. Usually clears on retry; work so far is kept.`,
    });
});

/* What an endpoint says when it is asked for the words a loop kept back (routed-refusal.ts askRefusal): only a refusal no
   wait inside the turn lifts ends the wait; a throttle, and words nobody foresaw, are left to it. */
test.each([
    ["Weekly/Monthly Limit Exhausted. Your limit will reset at 2026-12-27 10:00:00", "rate_limit"],
    ["Your current subscription plan does not yet include access to GLM-5.4", "model-unavailable"],
    ["Your GLM Coding Plan package has expired and is temporarily unavailable.", "account-not-entitled"],
    ["Insufficient balance or no resource package. Please recharge.", "key-refused"],
    ["Rate limit reached for requests", undefined],
    ["The service may be temporarily overloaded, please try again later", undefined],
] as const)("an endpoint's own words, asked for: %s is %s", (said, code) => {
    expect(refusalBehindFailure(said, "glm-5.4")?.code).toBe(code);
});

/* The CLI's api_retry on a rate limit: on a native turn its delay is the provider's own word for when to ask again; on a
   routed one it is only backoff, so the records decide. Undefined is a throttle the loop rides out. */
describe("a rate-limited retry the Claude CLI means to wait out", () => {
    const NOW = 1_800_000_000_000;
    test("on a native turn is a spent allowance only where the wait runs past a retry's horizon, to that instant", async () => {
        expect(await retryLimitFrame(undefined, 4 * 3_600_000, NOW)).toMatchObject({ code: "rate_limit", resetsAt: NOW / 1000 + 4 * 3_600 });
        expect(await retryLimitFrame(undefined, 30_000, NOW)).toBeUndefined();
    });

    test("on a routed turn ignores the backoff and reads the records", async () => {
        const spent = { vendor: "Gemini", capacity: async () => ({ kind: "spent" as const, accounts: 3 }) };
        const serving = { vendor: "Gemini", capacity: async () => ({ kind: "serving" as const, serving: 2, accounts: 3 }) };
        expect(await retryLimitFrame(spent, 1_000, NOW)).toMatchObject({ code: "rate_limit", own: true });
        expect(await retryLimitFrame(serving, 4 * 3_600_000, NOW)).toBeUndefined();
        // A records read that fails names nothing spent.
        expect(await retryLimitFrame({ vendor: "Gemini", capacity: () => Promise.reject(new Error("translator unreachable")) }, 1_000, NOW)).toBeUndefined();
    });
});
