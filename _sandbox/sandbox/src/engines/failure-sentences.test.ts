import {
    isAdminGrantedAllowanceText,
    isAuthFailureText,
    isContextOverflowText,
    isDeclinedAnswer,
    isEntitlementRefusalText,
    isFailureSentence,
    isModelRefusalText,
    isRateLimited,
    isSelfIdentityAnswer,
    isToolCallStandIn,
    isRequestParameterRefusalText,
    isUnmeteredAllowanceText,
    isUnsentParameterRefusalText,
    isUsageLimitText,
    mentionsSpentAllowance,
    versionFloorOf,
    withoutStderrTail,
    withoutToolCallStandIns,
    withStderrTail,
} from "./failure-sentences.js";

// Pins the line between each failure condition a routed provider reports as prose and an ordinary model answer;
// isFailureSentence guards the naming paths, where confusing them renames a session after an error or misfires a commit
// subject.

const KIMI_403 =
    "Failed to authenticate. API Error: 403 You've reached your usage limit for this billing cycle. Your quota will be refreshed in the next cycle.";

test("keeps a refused credential and a spent allowance apart by the prefix each is written with", () => {
    expect(isAuthFailureText("Failed to authenticate. API Error: 401 OAuth access token has been revoked")).toBe(true);
    expect(isUsageLimitText("Failed to authenticate. API Error: 401 OAuth access token has been revoked")).toBe(false);
    expect(isFailureSentence("Sure — I've updated the config and the tests pass.")).toBe(false);
});

// Kimi reports a spent plan as a 403, which the CLI's own "Failed to authenticate" prefix also covers; reading the
// sentence is what keeps that from telling someone to reconnect a healthy account.
test("reads a spent plan in a routed provider's own words, whichever prefix the CLI wrote over it", () => {
    expect(isAuthFailureText(KIMI_403)).toBe(true);
    expect(mentionsSpentAllowance(KIMI_403)).toBe(true);
    expect(mentionsSpentAllowance("API Error: 429 quota exceeded for this project")).toBe(true);
});

// A quota is spent only when the sentence says so: Google's sign-in error asks for a "quota project", and a full disk
// is "Disk quota exceeded"; read as a spent plan, either filed a refusal against an account that was fine.
test("reads a spent quota in its vendors' shapes, and no other mention of a quota", () => {
    for (const spent of [
        "429 RESOURCE_EXHAUSTED: You exceeded your current quota for gemini models",
        "Individual quota reached. Please try again later.",
        "Monthly quota exceeded",
        '{"error":{"code":"insufficient_quota","message":"Check your plan and billing details."}}',
    ]) {
        expect(mentionsSpentAllowance(spent), spent).toBe(true);
    }
    for (const fine of [
        "Your application is authenticating by using local Application Default Credentials. The aiplatform.googleapis.com API requires a quota project, which is not set by default.",
        "EDQUOT: Disk quota exceeded, write 'out.log'",
        "set the quota project with gcloud auth application-default set-quota-project",
    ]) {
        expect(mentionsSpentAllowance(fine), fine).toBe(false);
    }
});

// A quota that says when it resets says how long it is out, and a few seconds is a throttle's retry, not a spent plan
// (limit-cause.ts reads the instant): Google's countdown to its next request read as spent by the word "quota" alone.
test("leaves a quota's countdown to its instant, still a rate limit, and reads a quota's reset with none as spent", () => {
    const countdown = "You have exhausted your capacity on this model. Your quota will reset after 3s.";
    expect(mentionsSpentAllowance(countdown)).toBe(false);
    expect(mentionsSpentAllowance("Your quota resets in 30s.")).toBe(false);
    expect(isRateLimited(countdown)).toBe(true);
    expect(mentionsSpentAllowance("Your quota will reset when the current 5-hour window ends.")).toBe(true);
});

// A dead credential says nothing about an allowance; it must still read as a reconnect.
test("does not read a revoked token as a spent allowance", () => {
    expect(mentionsSpentAllowance("Failed to authenticate. API Error: 401 OAuth access token has been revoked")).toBe(false);
});

// "rate limit" is deliberately excluded: the harness says it mid-retry, and a throttle it clears on its own is not a
// spent plan. Adding it back would report healthy accounts as spent.
test("ignores the transient throttling the harness retries through by itself", () => {
    expect(mentionsSpentAllowance("API Error: 429 rate limit exceeded, retrying in 620ms")).toBe(false);
});

// A seat with Claude Code disabled fits neither predicate above (no usage-limit prefix, doesn't start with "Failed to
// authenticate"); the account otherwise authenticates fine, so without this the picker kept drawing it as healthy.
const SEAT_REVOKED =
    "Your organization has disabled Claude subscription access for Claude Code · Use an Anthropic API key instead, or ask your admin to enable access";

test("reads a revoked seat as its own condition, not as a spent plan or a dead credential", () => {
    expect(isEntitlementRefusalText(SEAT_REVOKED)).toBe(true);
    // Must not read as either: re-minting a credential or waiting out an allowance would both fail to fix this.
    expect(isAuthFailureText(SEAT_REVOKED)).toBe(false);
    expect(mentionsSpentAllowance(SEAT_REVOKED)).toBe(false);
});

// The reverse matters more: misreading a fixable problem as needing an administrator is the worse mistake.
test("does not read a spent plan or a revoked token as a revoked seat", () => {
    expect(isEntitlementRefusalText(KIMI_403)).toBe(false);
    expect(isEntitlementRefusalText("Failed to authenticate. API Error: 401 OAuth access token has been revoked")).toBe(false);
    expect(isEntitlementRefusalText("Sure — I've updated the config and the tests pass.")).toBe(false);
});

// The Codex CLI's words for a workspace's own cap (0.172, the RateLimitReachedType copy of protocol/src/error.rs): a
// spend cap or credits only the workspace's owner raises, which none of the windows a Codex reading shows measures.
// Read as a window, the next reading with room answered the refusal and the account was handed the next turn.
test("reads a Codex workspace's spend cap and credits as an allowance an admin grants, and its team window as none", () => {
    for (const capped of [
        "You hit your spend cap set by the owner of your workspace. Ask an owner to increase your spend cap to continue.",
        "You hit your spend cap set in your workspace. Increase your spend cap to continue.",
        "Your workspace is out of credits. Add credits to continue.",
        "Your workspace is out of credits. Ask your workspace owner to refill in order to continue.",
    ]) {
        expect(isAdminGrantedAllowanceText(capped), capped).toBe(true);
    }
    expect(isAdminGrantedAllowanceText("You’ve hit your usage limit. To get more access now, send a request to your admin or try again at 5:46 PM.")).toBe(false);
});

// xAI meters a free Grok account by a daily token cap its usage endpoint does not mention.
test("reads a free Grok account's cap as a spent allowance no reading measures", () => {
    for (const capped of [
        "You've used all the included free usage for model grok-4.7 for now. Usage resets over a rolling 24-hour window",
        "API error (status 429 Too Many Requests): subscription:free-usage-exhausted: You have used all your free usage.",
        "You’ve reached your free Grok Build usage limit for now. Get SuperGrok for much higher limits, or try again later: https://grok.com/supergrok?referrer=grok-build",
    ]) {
        expect(mentionsSpentAllowance(capped), capped).toBe(true);
        expect(isUnmeteredAllowanceText(capped), capped).toBe(true);
        expect(isAdminGrantedAllowanceText(capped), capped).toBe(false);
    }
    // A paid plan's own limit is what the reading measures.
    expect(isUnmeteredAllowanceText("You’ve hit your weekly usage limit.")).toBe(false);
    expect(isUnmeteredAllowanceText("Ask an owner to increase your spend cap to continue.")).toBe(true);
});

// A healthy model asking for more context passed every predicate above, so it got written down as the session's name
// and then as a commit subject prefixed `feat:`.
const DECLINED_NAMING = "I need more context to name this session. What feature, surface, file, or system does this touch?";

test("reads a model asking for context as no answer at all: the reply that became a commit subject", () => {
    expect(isDeclinedAnswer(DECLINED_NAMING)).toBe(true);
    // Not a provider fault: this should never send the user to an account screen or a reset wait.
    expect(isFailureSentence(DECLINED_NAMING)).toBe(false);
    expect(isEntitlementRefusalText(DECLINED_NAMING)).toBe(false);
});

test("catches the shapes a decline arrives in, not one provider's wording", () => {
    // A question back, whatever it opens with.
    expect(isDeclinedAnswer("Which part of the diff should the subject describe?")).toBe(true);
    // The first person, which a noun-phrase answer never uses.
    expect(isDeclinedAnswer("I'm unable to summarise this change.")).toBe(true);
    expect(isDeclinedAnswer("Sorry, there is not enough here to name.")).toBe(true);
    // And a flat declarative decline, which neither of the two tests above would catch.
    expect(isDeclinedAnswer("Not enough information to write a commit message.")).toBe(true);
    expect(isDeclinedAnswer("Please provide the file contents.")).toBe(true);
});

// A 400 for a parameter nothing in this sandbox sets (the provider's own default, refused by the provider itself) is
// the provider's fault, not the turn's; uncoded it was a dead tab over something that cleared itself minutes later.
const UNSENT_PARAMETER_400 =
    '{"error":{"type":"invalid_request_error","code":"invalid_parameter","message":"prompt_cache_retention is not supported on this model","param":"prompt_cache_retention"}}';

test("reads a refused parameter nothing here sends as the provider's fault, not the turn's", () => {
    expect(isUnsentParameterRefusalText(UNSENT_PARAMETER_400)).toBe(true);
    // Plain prose carries it too: the same refusal reaches the Claude harness as the API error's sentence alone.
    expect(isUnsentParameterRefusalText("API Error: 400 prompt_cache_retention is not supported on this model")).toBe(true);
    // The conditions it must not be confused with: no credential to re-mint, no allowance to wait out.
    expect(isAuthFailureText(UNSENT_PARAMETER_400)).toBe(false);
    expect(mentionsSpentAllowance(UNSENT_PARAMETER_400)).toBe(false);
});

// Both halves required, or this swallows ordinary 4xx: a parameter the turn actually asked for stays uncoded (retrying
// it is a loop), and text merely discussing caching is not a refusal.
test("refuses to read a request's own bad parameter, or a mention of caching, as an outage", () => {
    expect(isUnsentParameterRefusalText("API Error: 400 output_config.effort 'max' is not supported when thinking is disabled")).toBe(false);
    expect(isUnsentParameterRefusalText("Preserve prompt_cache_key when the application already uses it.")).toBe(false);
    expect(isUnsentParameterRefusalText("I set prompt_cache_retention to 24h in the client config.")).toBe(false);
    expect(isUnsentParameterRefusalText("Sure — I've updated the config and the tests pass.")).toBe(false);
});

// The damaging direction: refusing a good answer leaves a session and a commit box empty.
test("passes the names and subjects these seams actually exist to collect", () => {
    expect(isDeclinedAnswer("feat: ordered model picker")).toBe(false);
    expect(isDeclinedAnswer("fix: stop the picker reordering on refresh")).toBe(false);
    expect(isDeclinedAnswer("Sandbox freezes · fix")).toBe(false);
    expect(isDeclinedAnswer("Commit message drafting · rethink")).toBe(false);
    expect(isDeclinedAnswer("refactor: drop the title-derived commit subject")).toBe(false);
    // Empty is nothing, not a decline: every caller already treats it as nothing.
    expect(isDeclinedAnswer("")).toBe(false);
    expect(isDeclinedAnswer("   ")).toBe(false);
});

// A model writing out the tool call it would have made, since OpenCode (every Gemini rung) prepends a coding-agent
// prompt whose worked examples demonstrate exactly that.

test("reads a written-out tool call as the non-answer it is", () => {
    expect(isToolCallStandIn("[tool_call: glob for pattern '**']")).toBe(true);
    expect(isToolCallStandIn("[tool_call: ls for path '/work']\n[tool_call: read for absolute_path '/work/a.ts']")).toBe(true);
    expect(isToolCallStandIn('<tool_call>{"name":"Glob"}</tool_call>')).toBe(true);
    expect(isToolCallStandIn("[TOOL_CALLS] search(query='titles')")).toBe(true);
    // The tail of a stand-in line is the model continuing its imagined transcript, so the whole line goes.
    expect(isToolCallStandIn("[tool_call: grep for pattern 'gone quiet|offline'] Bluntly search th")).toBe(true);
});

test("reads a model self-identity reply as a non-answer", () => {
    expect(isSelfIdentityAnswer("Claude Haiku")).toBe(true);
    expect(isSelfIdentityAnswer("claude-haiku-4-5")).toBe(true);
    expect(isSelfIdentityAnswer("I am Claude")).toBe(true);
    expect(isSelfIdentityAnswer("I'm Claude Haiku")).toBe(true);
    expect(isSelfIdentityAnswer("Gemini Flash")).toBe(true);
    expect(isSelfIdentityAnswer("gpt-5.6")).toBe(true);
    expect(isSelfIdentityAnswer("ChatGPT")).toBe(true);
    // Functional names or titles that touch on models must remain valid
    expect(isSelfIdentityAnswer("Model identity · inquire")).toBe(false);
    expect(isSelfIdentityAnswer("Claude model list · update")).toBe(false);
    expect(isSelfIdentityAnswer("Sandbox freezes · fix")).toBe(false);
    expect(isSelfIdentityAnswer("")).toBe(false);
});

// Anchored at line start, where every runtime writes these, so it doesn't swallow an answer merely mentioning one —
// even this predicate's own commit subject must stay writable. Empty is nothing, same rule as a decline.
test("leaves an answer that merely talks about a tool call alone", () => {
    expect(isToolCallStandIn("fix(role-model): refuse a [tool_call: …] reply as an answer")).toBe(false);
    expect(isToolCallStandIn("Tool-call stand-ins · refuse")).toBe(false);
    expect(isToolCallStandIn("")).toBe(false);
    expect(isToolCallStandIn("   ")).toBe(false);
});

// Narrating a tool call then doing the job still counts: only the stand-in lines come off.
test("strips the stand-in lines and keeps whatever the model actually wrote", () => {
    expect(withoutToolCallStandIns("[tool_call: glob for pattern '**']\nSandbox freezes · fix")).toBe("Sandbox freezes · fix");
    expect(withoutToolCallStandIns("Sandbox freezes · fix")).toBe("Sandbox freezes · fix");
    expect(withoutToolCallStandIns("[tool_call: glob for pattern '**']")).toBe("");
});

// An engine-too-old refusal, the first condition this sandbox can fix itself. Both versions are read out since the card
// turns them into an install (engines/engines.ts); the running one is optional, since only the floor decides the fix.
const TOO_OLD =
    "API Error: 400 Claude Code 2.1.233 does not support this model; version 2.1.251 or newer is required. Run 'claude update', or update the Claude desktop app, then try again.";

test("reads both versions out of an engine-too-old refusal", () => {
    expect(versionFloorOf(TOO_OLD)).toEqual({ floor: "2.1.251", running: "2.1.233" });
});

// Matches the floor clause, not the product name, which is Anthropic's to reword freely.
test("reads the floor even when the sentence is reworded around it", () => {
    expect(versionFloorOf("This model needs a newer client: version 3.0.0 or newer is required.")).toEqual({ floor: "3.0.0" });
});

// A spent allowance or a refused credential both mention numbers but neither is fixed by installing anything; a false
// positive here would answer a billing problem with a download.
test("does not read other refusals as a version floor", () => {
    expect(versionFloorOf(KIMI_403)).toBeUndefined();
    expect(versionFloorOf("You've hit your session limit · resets 1:40pm (UTC)")).toBeUndefined();
});

// Every provider's own sentence for a session past its window, one per marker: a turn read this way is re-run fresh,
// so a sentence missed here resumes the full session and overflows again.
test.each([
    ["Anthropic", "API Error: 400 prompt is too long: 214535 tokens > 200000 maximum"],
    ["the Claude CLI", "Prompt is too long"],
    [
        "OpenAI's code",
        'API Error: 400 {"error":{"type":"invalid_request_error","code":"context_length_exceeded","message":"Input tokens exceed the configured limit"}}',
    ],
    ["OpenAI chat completions", "This model's maximum context length is 128000 tokens. However, your messages resulted in 130533 tokens."],
    ["OpenAI Responses", "Your input exceeds the context window of this model. Please adjust your input and try again."],
    ["the Codex CLI", "Codex ran out of room in the model's context window. Start a new thread or clear earlier history before retrying."],
    ["xAI", "This model's maximum prompt length is 131072 but the request contains 145312 tokens."],
    ["Gemini", "The input token count (1210004) exceeds the maximum number of tokens allowed (1048576)."],
    ["Kimi", "Invalid request: Your request exceeded model token limit: 262144"],
    [
        "the Claude CLI's compaction breaker",
        "Autocompact is thrashing: the context refilled to the limit within 3 turns of the previous compact, 3 times in a row.",
    ],
])("reads %s's overflow sentence as a session past its window", (_provider, sentence) => {
    expect(isContextOverflowText(sentence)).toBe(true);
});

// "Too long" alone names plenty that a fresh session would not fix: a path, an argument, one tool's output.
test("does not read other length refusals as a session past its window", () => {
    expect(isContextOverflowText("ENAMETOOLONG: name too long, open '/work/a/very/long/path'")).toBe(false);
    expect(isContextOverflowText("API Error: 400 tool_use.input.command: String should have at most 100000 characters, the value is too long")).toBe(
        false,
    );
    expect(isContextOverflowText(KIMI_403)).toBe(false);
});

// A refused model costs the chat its pinned model, so a clause any tool says ("does not exist", "did you mean") counts
// only in a sentence about a model.
test("reads a vendor refusing the model, and not a tool saying the same clause about something else", () => {
    for (const refused of [
        "Model not found: grok-9. Did you mean grok-4?",
        "The model gpt-5.1-mini does not exist or your team does not have access to it.",
        "The model `gpt-5-foo` does not exist or you do not have access to it.",
        "no such model: kimi-k9",
    ]) {
        expect(isModelRefusalText(refused), refused).toBe(true);
    }
    for (const other of [
        "ENOENT: src/main.ts does not exist",
        "Unknown command: /reveiw. Did you mean /review?",
        "You do not have access to this repository.",
        "Model metadata for `gpt-5.6-sol` not found. Defaulting to fallback metadata; this can degrade performance.",
        "The file you asked for does not exist. The model will try another path.",
    ]) {
        expect(isModelRefusalText(other), other).toBe(false);
    }
    // A runtime's own vendor sentence rides in beside the shared ones.
    expect(isModelRefusalText("Model unavailable: xai/grok-retired", /model unavailable/i)).toBe(true);
});

// A process's stderr folded into the sentence it explains, and read back without it: what the failure said is what a
// failure's code is read from, never what its process printed (error-frames.ts codedFailure).
test("stderr joins the sentence it explains, trimmed, and comes off it again; an empty tail adds nothing", () => {
    const folded = withStderrTail("Pi exited mid-turn (code 1)", "  boom: missing key\n");
    expect(folded).toBe("Pi exited mid-turn (code 1). stderr: boom: missing key");
    expect(withoutStderrTail(folded)).toBe("Pi exited mid-turn (code 1)");
    expect(withStderrTail("Pi did not answer the prompt within 15s. It was stopped; send again to retry.", "x")).toBe(
        "Pi did not answer the prompt within 15s. It was stopped; send again to retry. stderr: x",
    );
    expect(withStderrTail("Pi exited mid-turn (code 1)", " \n ")).toBe("Pi exited mid-turn (code 1)");
    // The Claude Agent SDK folds its own the same way.
    expect(withoutStderrTail("Claude Code process exited with code 1. stderr: [DEBUG] statusline: usage limit 61% of 5-hour window")).toBe(
        "Claude Code process exited with code 1",
    );
    expect(withoutStderrTail("You've hit your usage limit.")).toBe("You've hit your usage limit.");
});

// A server refusing the request's own reasoning or template parameters, as against the model: the one is fixed by the
// settings, the other by another model, and reading the first as the second hid working models.
test("reads a template's or a parameter set's refusal as the request's, and a model's refusal as the model's", () => {
    expect(isRequestParameterRefusalText("Error rendering chat template: raise_exception('effort must be low')")).toBe(true);
    expect(isRequestParameterRefusalText("TemplateError: Conversation roles must alternate")).toBe(true);
    expect(isRequestParameterRefusalText("Unrecognized request argument supplied: chat_template_kwargs")).toBe(true);
    expect(isRequestParameterRefusalText("2 validation errors for ChatCompletionRequest")).toBe(true);
    expect(isRequestParameterRefusalText("The model `qwen3:32b` does not exist")).toBe(false);
    expect(isRequestParameterRefusalText("model_not_found: unsupported value")).toBe(false);
    expect(isRequestParameterRefusalText("400 invalid_request_error: Unsupported parameter: prompt_cache_retention is not supported")).toBe(false);
    expect(isRequestParameterRefusalText("API Error: 400 output_config.effort 'max' is not supported when thinking is disabled")).toBe(false);
    expect(isRequestParameterRefusalText("Sure, I updated the chat template docs.")).toBe(false);
    // A content policy's refusal is the provider's verdict on the words, not on the request's settings.
    expect(isRequestParameterRefusalText("400 content_policy_violation: Your request was rejected as a result of our safety system.")).toBe(false);
    expect(isRequestParameterRefusalText("The chat template failed to render: unknown argument enable_thinking")).toBe(true);
});
