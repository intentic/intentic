import {
    isAdminGrantedAllowanceText,
    isAuthFailureText,
    isContextOverflowText,
    isDeclinedAnswer,
    isEntitlementRefusalText,
    isFailureSentence,
    isInputRefusalText,
    isModelRefusalText,
    isRateLimited,
    isRequestParameterRefusalText,
    isSelfIdentityAnswer,
    isToolCallStandIn,
    isUnmeteredAllowanceText,
    isUnsentParameterRefusalText,
    mentionsSpentAllowance,
    versionFloorOf,
    withoutStderrTail,
    withStderrTail,
} from "./failure-sentences.js";

// The line between each failure a provider reports as prose, and between those and an ordinary model answer. Read wrong,
// a healthy account is filed as spent, a dead one is waited out, or an error becomes a session's name.

const readings = {
    auth: isAuthFailureText,
    spent: mentionsSpentAllowance,
    limited: isRateLimited,
    adminGranted: isAdminGrantedAllowanceText,
    unmetered: isUnmeteredAllowanceText,
    seatRevoked: isEntitlementRefusalText,
    overflow: isContextOverflowText,
    model: isModelRefusalText,
    parameters: isRequestParameterRefusalText,
    input: isInputRefusalText,
    unsentParameter: isUnsentParameterRefusalText,
} as const;
type Reading = keyof typeof readings;

// Every reading a sentence gets, so each row says what it is not as well as what it is.
test.each<[string, readonly Reading[]]>([
    ["Sure — I've updated the config and the tests pass.", []],
    ["Failed to authenticate. API Error: 401 OAuth access token has been revoked", ["auth"]],
    // Kimi's spent plan is a 403, which the CLI's own prefix also covers; the sentence keeps that from being a reconnect.
    ["Failed to authenticate. API Error: 403 You've reached your usage limit for this billing cycle. Your quota will be refreshed in the next cycle.", ["auth", "spent", "limited"]],
    ["Your organization has disabled Claude subscription access for Claude Code · Use an Anthropic API key instead, or ask your admin to enable access", ["seatRevoked", "adminGranted", "unmetered"]],

    // A quota is spent only when the sentence says so.
    ["429 RESOURCE_EXHAUSTED: You exceeded your current quota for gemini models", ["spent", "limited"]],
    ["Individual quota reached. Please try again later.", ["spent", "limited"]],
    ['{"error":{"code":"insufficient_quota","message":"Check your plan and billing details."}}', ["spent", "limited"]],
    ["The aiplatform.googleapis.com API requires a quota project, which is not set by default.", []],
    ["EDQUOT: Disk quota exceeded, write 'out.log'", []],
    // One that says when it resets says how long it is out; a few seconds is a throttle.
    ["You have exhausted your capacity on this model. Your quota will reset after 3s.", ["limited"]],
    ["Your quota will reset when the current 5-hour window ends.", ["spent", "limited"]],
    ["API Error: 429 rate limit exceeded, retrying in 620ms", ["limited"]],
    // A stack frame's line number is no status.
    ["at run (cli.js:429:17)", []],

    // A workspace's own cap, which none of the windows a Codex reading shows measures; its team window is one.
    ["You hit your spend cap set by the owner of your workspace. Ask an owner to increase your spend cap to continue.", ["adminGranted", "unmetered"]],
    ["Your workspace is out of credits. Add credits to continue.", ["adminGranted", "unmetered"]],
    ["You’ve hit your usage limit. To get more access now, send a request to your admin or try again at 5:46 PM.", ["spent", "limited"]],
    // xAI meters a free Grok account by a daily cap its usage endpoint does not mention.
    ["You've used all the included free usage for model grok-4.7 for now. Usage resets over a rolling 24-hour window", ["spent", "limited", "unmetered"]],
    ["You’ve reached your free Grok Build usage limit for now. Get SuperGrok for much higher limits, or try again later", ["spent", "limited", "unmetered"]],
    // A paid Grok plan's weekly pool is the one its usage endpoint reads.
    ["API error (status 402 Payment Required): Grok Build usage balance exhausted", ["spent", "limited"]],

    // Mistral's caps are set by the organization's owner, over a window the refusal does not name.
    ["API Error: 402 Organization spending limit of 50.00 EUR reached.", ["spent", "limited", "adminGranted", "unmetered"]],
    ["I set the spending limit of the test project.", []],
    ["429 Rate limit exceeded", ["limited"]],

    // Every provider's own sentence for a session past its window: one missed resumes the full session and overflows again.
    ["API Error: 400 prompt is too long: 214535 tokens > 200000 maximum", ["overflow"]],
    ['API Error: 400 {"error":{"type":"invalid_request_error","code":"context_length_exceeded","message":"Input tokens exceed the configured limit"}}', ["overflow"]],
    ["This model's maximum context length is 128000 tokens. However, your messages resulted in 130533 tokens.", ["overflow"]],
    ["Your input exceeds the context window of this model. Please adjust your input and try again.", ["overflow"]],
    ["Codex ran out of room in the model's context window. Start a new thread or clear earlier history before retrying.", ["overflow"]],
    ["This model's maximum prompt length is 131072 but the request contains 145312 tokens.", ["overflow"]],
    ["The input token count (1210004) exceeds the maximum number of tokens allowed (1048576).", ["overflow"]],
    ["Invalid request: Your request exceeded model token limit: 262144", ["overflow"]],
    ["Autocompact is thrashing: the context refilled to the limit within 3 turns of the previous compact, 3 times in a row.", ["overflow"]],
    ["Prompt 131504 > 131072 maximum context length", ["overflow"]],
    // "Too long" alone names plenty that a fresh session would not fix.
    ["ENAMETOOLONG: name too long, open '/work/a/very/long/path'", []],

    // A refused model costs the chat its pinned model, so a clause any tool says counts only in a sentence about a model.
    ["Model not found: grok-9. Did you mean grok-4?", ["model"]],
    ["The model gpt-5.1-mini does not exist or your team does not have access to it.", ["model"]],
    ["no such model: kimi-k9", ["model"]],
    ["Invalid model: mistral-large-2411", ["model"]],
    ["The config names an invalid model, so I fixed it.", []],
    ["ENOENT: src/main.ts does not exist", []],
    ["Unknown command: /reveiw. Did you mean /review?", []],
    ["Model metadata for `gpt-5.6-sol` not found. Defaulting to fallback metadata; this can degrade performance.", []],
    ["The file you asked for does not exist. The model will try another path.", []],

    // The request's own reasoning or template parameters are fixed by the settings, not by another model.
    ["Error rendering chat template: raise_exception('effort must be low')", ["parameters"]],
    ["Unrecognized request argument supplied: chat_template_kwargs", ["parameters"]],
    ["2 validation errors for ChatCompletionRequest", ["parameters"]],
    ["reasoning_effort is not enabled for this model", ["parameters"]],
    ['422 {"detail":[{"type":"extra_forbidden","loc":["body","store"],"msg":"Extra inputs are not permitted"}]}', ["parameters"]],
    ["model_not_found: unsupported value", []],
    ["400 content_policy_violation: Your request was rejected as a result of our safety system.", []],
    ["Sure, I updated the chat template docs.", []],
    // A kind of input the model or its route does not take; a bad file of a kind it does take is not one.
    ['{"error":{"type":"invalid_request_error","code":"audio_input_unavailable","message":"Audio input is not available.","param":"input"}}', ["input"]],
    ["Invalid value: 'input_audio'. Supported values are: 'input_text', 'input_image', and 'input_file'.", ["input"]],
    ["No endpoints found that support input audio", ["input"]],
    ["No endpoints found that support image input", ["input"]],
    ["This model does not support images.", ["input"]],
    ["messages[4]: unknown variant `image_url`, expected `text`", ["input"]],
    ["The audio input is too long. Please remove or replace the affected audio attachment and try again.", []],
    ["Invalid image in your last message. Please remove it and try again.", []],
    ["This model does not support image generation.", []],
    ["The filesystem does not support file locking.", []],
    // A parameter nothing here sends is the provider's own default refused by the provider itself: it clears by itself.
    ["API Error: 400 prompt_cache_retention is not supported on this model", ["unsentParameter"]],
    ["400 invalid_request_error: Unsupported parameter: prompt_cache_retention is not supported", ["unsentParameter"]],
    // Retrying one the turn asked for is a loop, and text discussing caching is no refusal.
    ["API Error: 400 output_config.effort 'max' is not supported when thinking is disabled", []],
    ["I set prompt_cache_retention to 24h in the client config.", []],
])("%s", (sentence, expected) => {
    const read = Object.entries(readings).filter(([, reads]) => reads(sentence));
    expect(read.map(([name]) => name).toSorted()).toEqual([...expected].toSorted());
});

test("a runtime's own vendor sentence for a refused model rides in beside the shared ones", () => {
    expect(isModelRefusalText("Model unavailable: xai/grok-retired", /model unavailable/i)).toBe(true);
});

// An engine too old for the model is the first condition this sandbox can fix itself; the floor alone decides the fix,
// and a false positive would answer a billing problem with a download.
test("the version floor is read out of an engine-too-old refusal, however it is worded around it", () => {
    expect(
        versionFloorOf("API Error: 400 Claude Code 2.1.233 does not support this model; version 2.1.251 or newer is required. Run 'claude update'."),
    ).toEqual({ floor: "2.1.251", running: "2.1.233" });
    expect(versionFloorOf("This model needs a newer client: version 3.0.0 or newer is required.")).toEqual({ floor: "3.0.0" });
    expect(versionFloorOf("You've hit your session limit · resets 1:40pm (UTC)")).toBeUndefined();
});

// WHAT A MODEL ASKED FOR A NAME OR A SUBJECT ANSWERS INSTEAD. A false positive costs one retry and leaves a commit box
// empty, a false negative is a permanent bad name.
const notAnAnswer = { declined: isDeclinedAnswer, identity: isSelfIdentityAnswer, toolCall: isToolCallStandIn, failure: isFailureSentence } as const;

test.each<[string, readonly (keyof typeof notAnAnswer)[]]>([
    ["I need more context to name this session. What feature, surface, file, or system does this touch?", ["declined"]],
    ["Which part of the diff should the subject describe?", ["declined"]],
    ["I'm unable to summarise this change.", ["declined"]],
    ["Not enough information to write a commit message.", ["declined"]],
    ["Please provide the file contents.", ["declined"]],
    ["Claude Haiku", ["identity"]],
    ["claude-haiku-4-5", ["identity"]],
    ["I am Claude", ["identity", "declined"]],
    ["gpt-5.6", ["identity"]],
    ["[tool_call: ls for path '/work']\n[tool_call: read for absolute_path '/work/a.ts']", ["toolCall"]],
    ["[TOOL_CALLS] search(query='titles')", ["toolCall"]],
    // The tail of a stand-in line is the model continuing its imagined transcript.
    ["[tool_call: grep for pattern 'gone quiet offline'] Bluntly search th", ["toolCall"]],
    ["feat: ordered model picker", []],
    ["fix(role-model): refuse a [tool_call: …] reply as an answer", []],
    ["Claude model list · update", []],
    ["Commit message drafting · rethink", []],
    ["   ", []],
])("%j as a name", (reply, expected) => {
    const read = Object.entries(notAnAnswer).filter(([, reads]) => reads(reply));
    expect(read.map(([name]) => name).toSorted()).toEqual([...expected].toSorted());
});

// What a process printed is never what its failure said (2026-10-21: a debug line's "usage limit 61%" filed a crash
// against a healthy account).
test("stderr joins the sentence it explains, trimmed, and comes off it again; an empty tail adds nothing", () => {
    const folded = withStderrTail("Pi exited mid-turn (code 1).", "  boom: missing key\n");
    expect(folded).toBe("Pi exited mid-turn (code 1). stderr: boom: missing key");
    expect(withoutStderrTail(folded)).toBe("Pi exited mid-turn (code 1)");
    expect(withStderrTail("Pi exited mid-turn (code 1)", " \n ")).toBe("Pi exited mid-turn (code 1)");
    // The Claude Agent SDK folds its own the same way.
    expect(withoutStderrTail("Claude Code process exited with code 1. stderr: [DEBUG] statusline: usage limit 61% of 5-hour window")).toBe("Claude Code process exited with code 1");
});
