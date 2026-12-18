import type { SDKAssistantMessage } from "@anthropic-ai/claude-agent-sdk";
import { routedRefusal } from "../../providers/routed-refusal.js";
import { errorFrame, modelUnavailableFrame } from "./error-frames.js";

/* A routed refusal that is really a spent allowance must not be filed as the model being off the plan: that hides the
   model for a day, where a sibling refused by the same limit was held for its reset and re-run (2026-10-17). */

test("a spent allowance in a refusal envelope goes out as the spent allowance it is, in the vendor's words", () => {
    const kimi =
        "Failed to authenticate. API Error: 403 You've reached your 5-hour usage limit. Your quota will reset when the current 5-hour window ends.";
    expect(modelUnavailableFrame("kimi-k3-256k", kimi)).toEqual({ kind: "error", code: "rate_limit", message: kimi });
});

test("a plan that lacks the model is still the model being unavailable", () => {
    expect(modelUnavailableFrame("opus", "Your plan does not have access to this model.")).toMatchObject({ code: "model-unavailable" });
});

// A key the vendor refuses is no plan's doing: worded as the key (a reader whose key was deleted was sent to look at a
// plan, 2026-11-06), and still another model's to get past.
test("a refused API key is said as the key, not as the model being off the plan", () => {
    const frame = modelUnavailableFrame("claude-opus-5-5", "invalid x-api-key");
    expect(frame).toMatchObject({ code: "model-unavailable" });
    expect(frame.message).toContain("refused the API key");
    expect(frame.message).not.toContain("until the plan covers it");
});

/* A chat template refusing what the request carried (an old pin's effort, a template argument) reaches the retry probe
   inside the translator's credential envelope, the same one a plan refusal wears: filed as the model being off the plan,
   it hid a working model for a day. It is said with the upstream's own cause, and nothing is filed against the model. */

// The translator's envelope once it benched the endpoint's credential over the template's 500, as the probe reads it.
const TEMPLATE_IN_ENVELOPE = JSON.stringify({
    type: "error",
    error: {
        type: "api_error",
        message:
            "auth_unavailable: no auth available (providers=lab, model=lab/gpt-oss:20b; last upstream error: " +
            '{"error":{"code":500,"message":"Error rendering chat template: raise_exception(\'reasoning_effort must be low, medium or high, got 27b\')","type":"server_error"}})',
    },
});

test("a template's refusal inside the credential envelope shows the upstream cause and benches nothing", () => {
    const refusal = routedRefusal(TEMPLATE_IN_ENVELOPE);
    expect(refusal).toEqual(expect.any(String));
    const frame = modelUnavailableFrame("lab/gpt-oss:20b", refusal ?? "");
    expect(frame).toMatchObject({ kind: "error", code: "request-refused", own: true });
    expect(frame.message).toContain("Error rendering chat template: raise_exception('reasoning_effort must be low, medium or high, got 27b')");
    expect(frame.message).toContain("/effort default");
    expect(frame.message).not.toContain("off the list");
});

test.each([
    ["vLLM's validation of the effort", "1 validation error for ChatCompletionRequest\nreasoning_effort\n  Input should be 'low', 'medium' or 'high' [type=literal_error, input_value='max']"],
    ["OpenAI's unsupported value", "Unsupported value: 'reasoning_effort' does not support 'max' with this model. Supported values are: 'low', 'medium', and 'high'."],
    ["Ollama's reasoning value", 'invalid reasoning value: "max" (must be "high", "medium", "low", true or false)'],
    ["llama.cpp's template exception", "Jinja Exception: Unknown argument enable_thinking for this template"],
])("%s is the request's fault, not the model's", (_case, refusal) => {
    expect(modelUnavailableFrame("lab/m", refusal)).toMatchObject({ code: "request-refused" });
});

// The genuine refusals keep their own reading, whatever template or parameter words ride beside them.
test.each([
    ["a plan without the model", "Your plan does not have access to this model.", "model-unavailable"],
    ["a model the server does not have", "model_not_found: the model `qwen3:32b` does not exist, unsupported value", "model-unavailable"],
    ["a dead key", "invalid x-api-key", "model-unavailable"],
    ["a spent key", "Your credit balance is too low to access the Anthropic API.", "model-unavailable"],
    ["a spent allowance", "Failed to authenticate. API Error: 403 You've reached your 5-hour usage limit.", "rate_limit"],
])("%s keeps its classification", (_case, refusal, code) => {
    expect(modelUnavailableFrame("lab/m", refusal)).toMatchObject({ code });
});

/* Kimi's plan refusal for a model the subscription lacks arrives in the CLI's authentication_failed envelope, verbatim
   from the daemon log (2026-12-18): coded claude-token-refused it benched the whole account and left the model on the
   picker, where every later turn failed the same way. It is the model being off the plan. */
const KIMI_OFF_PLAN =
    "API Error: 403 Your current subscription does not have access to k3.1-pro-highspeed. Upgrade to higher-tier Kimi Code plans. Upgrade: https://www.kimi.com/code?from=server_k31-pro-highspeed_error#pricing";
// SAFETY: Partial SDKAssistantMessage; errorFrame reads only the category and the text block.
const offPlanMessage = { error: "authentication_failed", message: { content: [{ type: "text", text: KIMI_OFF_PLAN }] } } as SDKAssistantMessage;

test("a plan refusal in the credential envelope is the model being unavailable, said with the turn's model", async () => {
    const frame = await errorFrame(offPlanMessage, undefined, false, "kimi-k3.1-pro-highspeed");
    expect(frame).toMatchObject({ kind: "error", code: "model-unavailable" });
    expect(frame.message).toContain("does not have access");
    expect(frame.message).toContain("kimi-k3.1-pro-highspeed is off the list until the plan covers it");
});

test("the same refusal with no model to name keeps the code on the vendor's sentence alone", async () => {
    expect(await errorFrame(offPlanMessage, undefined)).toEqual({ kind: "error", code: "model-unavailable", message: KIMI_OFF_PLAN });
});
