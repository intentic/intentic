import { sdk } from "./claude-sdk.js";

// Two conditions the CLI reports only as prose, never a thrown error: a spent subscription allowance and a credential
// it has stopped trying. Matched on the CLI's own prefixes, not text-sniffed. They differ for recovery (wait vs
// re-mint, turn-resume.ts) but share what every other caller needs: isFailureSentence guards the whole family, not just
// one member.

// A spent Claude allowance ("You've hit your session limit · resets …"), matched on the SDK's own prefixes, not guessed
// wording. Read separately by agent.ts (the `rate_limit` error code) and turn-resume.ts, since a limit carries an
// instant to wait for.
// Read through the loaded SDK, not imported statically: a static import would pin these to the image's copy while the
// sentence being matched came from whatever CLI version actually ran.
const isUsageLimitText = (text: string): boolean => sdk().USAGE_LIMIT_ERROR_PREFIXES.some((prefix) => text.startsWith(prefix));

// A credential the CLI has given up on: it holds one token for the whole turn and has no refresh branch to reach, so a
// refusal the gateway could not cure (privacy/gateway/current-credential.ts) prints this terminal prefix. Matched on the CLI's own prefix, not "401" or "revoked", since that's exactly when it has
// stopped retrying, not merely failed once. The SDK's `authentication_failed` category is read first (error-frames.ts);
// this prefix is the fallback for a message that carries no category.
const AUTH_FAILURE_PREFIX = "Failed to authenticate";

export const isAuthFailureText = (text: string): boolean => text.startsWith(AUTH_FAILURE_PREFIX);

// A vendor refusing the API key itself, in the words the vendors' APIs use for a key that is wrong, revoked or deleted
// (Anthropic's `invalid x-api-key`, OpenAI's `Incorrect API key provided`, `invalid_api_key`). Every model behind that
// key is refused alike, so it says nothing about the model a turn named: it must not be filed as that model being off
// the plan, which hid the model for a day, and worded the dead key as "until the plan covers it" (2026-11-06).
// "身份验证失败。" (authentication failed) is what both of Z.ai's estates answer a dead key with, whatever language is asked for.
const DEAD_KEY = /invalid[ _-]?x-api-key|invalid[ _-]api[ _-]key|incorrect api key|api key (?:is )?(?:invalid|expired|revoked|not valid)|身份验证失败/i;

export const isDeadKeyText = (text: string): boolean => DEAD_KEY.test(text);

// A key whose prepaid credit is spent, in the vendors' own words (Anthropic's "Your credit balance is too low", DeepSeek's
// "Insufficient Balance", OpenRouter's "Insufficient credits"). Not an allowance that reopens on a clock: it stays spent
// until somebody tops the key up, so it reached the chat uncoded and every Continue ran into it again (2026-11-07, four
// chats on two Anthropic keys).
// each vendor's out-of-credit prose; an unmatched wording stays an uncoded failure.
// "您的账户已欠费" (your account is in arrears) is BigModel's, for the code Z.ai words as "Insufficient balance".
// "Out of credits. Top up your balance to restore access." is Mistral's, and "You need a subscription to access this API."
// its word for a key with nothing to pay from yet. Read with the sentence after it: Codex's "Your workspace is out of
// credits" is an admin's to lift (ADMIN_GRANTED).
const OUT_OF_CREDIT =
    /credit balance is too low|insufficient (?:account )?balance|insufficient credits?\b|账户已欠费|\bout of credits\. top up\b|\bneed a subscription to access this api\b/i;

export const isOutOfCreditText = (text: string): boolean => OUT_OF_CREDIT.test(text);

// The sandbox's own words for a turn an endpoint refused that has no key set (error-frames.ts keyMissingFrame): removed since,
// or never needed until its server asked.
export const KEY_MISSING_SENTENCE = "No API key is set for the model endpoint this chat runs on, and its server asks for one.";

/** Whether a refusal is about the key a turn ran on, which every model behind it shares, rather than the model it named. */
export const isKeyRefusalText = (text: string): boolean => isDeadKeyText(text) || isOutOfCreditText(text) || text.includes(KEY_MISSING_SENTENCE);

// Engine too old for the model: the 400 carries both version numbers, but the CLI's "run claude update" advice is for a
// human at a terminal — engines/engines.ts performs the install instead. Matched on the floor clause, not the product
// name, which Anthropic is free to reword; the running version is useful for the card but never load-bearing.
const VERSION_FLOOR_CLAUSE = "or newer is required";
const VERSION_FLOOR = new RegExp(String.raw`version\s+(\d+\.\d+\.\d+)\s+${VERSION_FLOOR_CLAUSE.replaceAll(" ", String.raw`\s+`)}`, "i");
const RUNNING_VERSION = /Claude Code\s+(\d+\.\d+\.\d+)\s+does not support/i;

export interface VersionFloor {
    readonly floor: string;
    readonly running?: string;
}

export const versionFloorOf = (text: string): VersionFloor | undefined => {
    const floor = VERSION_FLOOR.exec(text)?.[1];
    if (floor === undefined) {
        return undefined;
    }
    const running = RUNNING_VERSION.exec(text)?.[1];
    return running === undefined ? { floor } : { floor, running };
};

// Neither condition is ever a name, subject, or anything a caller asked a model to produce; a helper's answer contract
// (role-answer.ts) and both naming guards read this, never a single member.
export const isFailureSentence = (text: string): boolean => isUsageLimitText(text) || isAuthFailureText(text);

// A model that answered the asker instead of the ask, nobody's failure. Everything asked through these seams is a noun
// phrase, so a question, a first-person reply, or an apology is about the request, not an answer; the phrase list
// catches a flat declarative the shape rules miss. Deliberately eager: a false positive costs one retry, a false
// negative is a permanent bad name or commit.
const DECLINE_OPENERS =
    /^(?:i|i'm|i am|i'd|i would|i've|my|we|sorry|apolog|unfortunately|please|could you|can you|to name|there(?:'s| is) (?:not|no)|without)\b/i;
const DECLINE_PHRASES = [
    "more context",
    "more information",
    "more detail",
    "not enough",
    "no context",
    "unable to",
    "cannot determine",
    "can't determine",
    "need to know",
    "clarify",
    "please provide",
    "please specify",
];

export const isDeclinedAnswer = (text: string): boolean => {
    const clean = text.trim();
    // Empty is not a decline, it is nothing, and every caller already treats it as nothing.
    if (clean === "") {
        return false;
    }
    return clean.includes("?") || DECLINE_OPENERS.test(clean) || DECLINE_PHRASES.some((phrase) => clean.toLowerCase().includes(phrase));
};

// A model answering about itself instead of writing the requested prose: a small model asked to name a session whose
// opening message is an identity question often answers with its own name instead. Catches bare model/vendor names
// without an action tag or context.
const SELF_IDENTITY_NAMES =
    /^(?:(?:i(?:'m| am)|this is)\s+)?(?:claude|anthropic|haiku|sonnet|opus|gpt|chatgpt|openai|gemini|google|grok|xai|kimi|moonshot|cursor|qwen|deepseek|mistral)(?:[\s-][\w.-]*)?$/i;

export const isSelfIdentityAnswer = (text: string): boolean => {
    const clean = text.trim();
    return clean !== "" && SELF_IDENTITY_NAMES.test(clean);
};

// A model that reached for a tool it doesn't have and wrote the reach down as prose, since OpenCode's Gemini rung
// prepends its own coding-agent prompt whose worked examples teach exactly that. Matched at the line start, and the
// whole line goes with it (the tail is the model continuing its imagined transcript); this also lets a real answer
// merely mention a tool call and still land.
const TOOL_NAMES = "tool_call|tool_calls|tool_code|tool_use|function_call|invoke";

// One line that is a stand-in: the bracketed idiom Gemini-family prompts demonstrate, or a tag with its whole payload
// on one line.
const STAND_IN_LINE = new RegExp(String.raw`^\s*(?:\[{1,2}\s*(?:${TOOL_NAMES})\b|<\/?(?:${TOOL_NAMES})\b)`, "iu");

// Block forms need the lines under them dropped too — why this is a loop, not a filter. Dropping just the opener would
// leave `glob('**')` standing as if the model had answered.
const CODE_FENCE = "```";
const BLOCK_OPEN = new RegExp(String.raw`^\s*(?:${CODE_FENCE}(?:tool_code|tool_call|tool_use)\b|<(?:${TOOL_NAMES})\b[^>]*>\s*$)`, "iu");
const BLOCK_CLOSE = new RegExp(String.raw`^\s*(?:${CODE_FENCE}|</(?:${TOOL_NAMES})>)\s*$`, "iu");

// The reply with every stand-in taken out: what remains is what the model wrote for the caller, if anything.
export const withoutToolCallStandIns = (text: string): string => {
    const kept: string[] = [];
    let inBlock = false;
    for (const line of text.split("\n")) {
        if (inBlock) {
            // The terminator goes with its block; an unterminated block swallows the rest, which is the safe direction.
            inBlock = !BLOCK_CLOSE.test(line);
            continue;
        }
        if (BLOCK_OPEN.test(line)) {
            inBlock = true;
            continue;
        }
        if (!STAND_IN_LINE.test(line)) {
            kept.push(line);
        }
    }
    return kept.join("\n").trim();
};

// Whether a reply is nothing but stand-ins. Also lets a title already stolen by one forfeit its rank (agents-registry
// promoteTitle) and be re-asked next turn (title-namer), the same self-heal a failure sentence gets.
export const isToolCallStandIn = (text: string): boolean => text.trim() !== "" && withoutToolCallStandIns(text) === "";

// Same condition as isUsageLimitText, for providers with no SDK prefix list (Kimi's 403 otherwise reaches us coded as a
// refused credential). Read wherever a refusal is described: the frame's code (error-frames.ts) and the durable refusal
// filed against the account (agent.routes.ts). "rate limit" stays excluded, since it also covers transient retries the
// CLI is still working through.
// "out of usage" is Cursor's own wording ("You're out of usage. Switch to Auto or Composer 2.5…"), which matched none of
// the others and so reached the daemon uncoded: seven subagent turns were refused for a spent Cursor plan without one
// line being written down (2026-10-13).
// A quota counts only spent ("quota exceeded", "exceeded your current quota", "Individual quota reached", OpenAI's
// `insufficient_quota`): a bare "quota" read Google's "requires a quota project" sign-in error and EDQUOT's "Disk quota
// exceeded" as a spent plan, and so as a refusal filed against a healthy account.
// A quota's reset counts only where it names no countdown ("Your quota will reset when the current 5-hour window ends").
// One that does is as spent as its countdown is long, which limit-cause.ts reads against a retry's horizon: counted
// here, Google's "Your quota will reset after 3s", the endpoint slowing requests down, was a spent allowance whatever
// the seconds, each account that gave it filed spent and re-read, as a throttle was before 2026-11-14.
// each vendor's spent-allowance prose; an unmatched wording stays an uncoded failure.
// "Weekly/Monthly Limit Exhausted. Your limit will reset at 2026-12-27 10:00:00" is Z.ai's code 1310, its GLM Coding Plan's
// long pool run out; its five-hour one (1308) says "Usage limit reached". BigModel, its mainland estate, says "使用上限"
// (usage cap) for both.
// "API error (status 402 Payment Required): Grok Build usage balance exhausted" is xAI's word for a paid plan's weekly
// pool run out, which its usage endpoint reads.
// "Organization spending limit of 50 EUR reached." is Mistral's, for a cap its owner set on the organization, a workspace, a
// user or the key, over a window the refusal does not name (docs.mistral.ai/admin/billing-usage/limits).
const SPENDING_LIMIT = /\bspending limit of\b[^\n]{1,40}\breached\b/i;
const SPENT_ALLOWANCE_PHRASES = ["usage limit", "billing cycle", "out of usage", "weekly/monthly limit exhausted", "usage balance exhausted", "使用上限"];

// xAI's cap on a free Grok account, which it meters apart from the pool its usage endpoint reads (usage/grok/grok-usage.ts):
// "You've used all the included free usage for model grok-4.7 for now. Usage resets over a rolling 24-hour window", the
// code beside it, and Grok Build's own words for the same refusal.
// xAI's CLI proxy and Grok Build 1.0.116; an unseen wording is a plain rate limit, as before.
const GROK_FREE_USAGE = /\bincluded free usage\b|\bfree-usage-exhausted\b|\bfree Grok Build usage limit\b/i;
const SPENT_QUOTA =
    /(?<!disk )\bquota\b[^.\n]{0,40}?\b(?:exceeded|exhausted|reached|spent|used up|refreshed|resets?\b(?!\s+(?:in|after)\s+\d))\b|\b(?:exceeded|exhausted|reached|out of)\b[^.\n]{0,40}?(?<!disk )\bquota\b|\binsufficient_quota\b/i;

export const mentionsSpentAllowance = (text: string): boolean =>
    isUsageLimitText(text) || SPENT_ALLOWANCE_PHRASES.some((phrase) => text.toLowerCase().includes(phrase)) || SPENT_QUOTA.test(text) || GROK_FREE_USAGE.test(text) || SPENDING_LIMIT.test(text);

// Wider than mentionsSpentAllowance, since by the time a vendor's own retries surface a sentence they are already spent.
// The translator's own word for a model every credential of which it benched on a 429 counts too ("All credentials for
// model … are cooling down"): the Claude loop read it as the rate limit it is, every other loop as a dead turn.
// A 429 counts where it is the status: opening the words, after "status", "HTTP", "code" or "error", or bracketed on its
// own. Anywhere, it read a stack frame's line number (`cli.js:429:17`) as a spent plan (2026-10-21).
// A quota counting down to its reset is one too, spent or a throttle by how long the countdown is (SPENT_QUOTA).
const RATE_LIMITED =
    /rate.?limit|resource.?(?:has been )?exhausted|too many requests|(?:^|\n)\s*429\b|\b(?:status(?:[ _]?code)?|http(?:\/[\d.]+)?|code|error)\W{0,3}429\b|[([]429[)\]]|\bcredentials for model .+ are cooling down\b|\bquota\b[^.\n]{0,40}?\bresets?\s+(?:in|after)\s+\d/i;

// A refusal driven by a rate limit, not a real failure: a spent allowance or a provider slowing requests down, which the
// words alone rarely tell apart. Which one it is, is decided in one place, on evidence (agent/run/frames/limits/limit-cause.ts):
// these words name the family, never the spent half.
export const isRateLimited = (message: string): boolean => mentionsSpentAllowance(message) || RATE_LIMITED.test(message);

// A failure with its process's stderr folded in behind it, so a bare exit code becomes the actual reason. Folded behind
// the Claude Agent SDK's own marker ("Claude Code process exited with code 1. stderr: …"), so whichever loop folded it,
// what the failure said is told from what its process printed (withoutStderrTail).
const STDERR_FOLD = ". stderr: ";

export const withStderrTail = (message: string, stderrTail: string): string => {
    const detail = stderrTail.trim();
    return detail === "" ? message : `${message.replace(/\.$/u, "")}${STDERR_FOLD}${detail}`;
};

// What a failure said, without the stderr folded in behind it. What a process printed is its diagnostics, never a
// provider's sentence: read with them, a stack frame's `cli.js:429:17` and a debug line's "usage limit 61% of 5-hour
// window" each coded a crash as a spent plan, filed against a healthy account (2026-10-21).
export const withoutStderrTail = (message: string): string => {
    const at = message.indexOf(STDERR_FOLD);
    return at === -1 ? message : message.slice(0, at);
};

/* An allowance an organisation's admin grants, which no usage endpoint reads, so a refusal in these words stands against
   every reading: Cursor's "ask your admin to increase your limit", a team's spend limit.
   NOT Codex's "To get more access now, send a request to your admin or try again at 5:46 PM", which is only how a
   ChatGPT team plan words its ordinary windows running out. Each time it was read as an admin's credit, the window it
   named was one the reading measured, full: its 5-hour pool, reopening at 00:54:50, 17:46:56 and 13:53:35, the very
   minutes it said (2026-10-15, -17, -19). Read as one no reading answers, the last of them, booked a day out, held
   every Codex account spent for that day, the two free ones reading 0% used included.
   Codex's words for a workspace's own cap ARE one: its spend cap ("Ask an owner to increase your spend cap", or to its
   owner "Increase your spend cap to continue") and its credits ("Your workspace is out of credits"). Its usage reading
   shows the 5-hour and weekly windows only, so read as a window, the first reading with room answered the refusal and
   the account was handed the next turn, refused the same way. */
// Cursor's "ask your admin to increase your limit", the Codex CLI's workspace caps (0.172);
// an unseen wording is a plain spent allowance, as before.
const ADMIN_GRANTED = /\bask (?:your|an) (?:admin|administrator|owner|workspace owner)\b|\bspend cap\b|\bworkspace is out of credits\b/i;

export const isAdminGrantedAllowanceText = (text: string): boolean => ADMIN_GRANTED.test(text) || SPENDING_LIMIT.test(text);

/** Whether a spent allowance is one no usage endpoint reads (ProviderRefusal.unmetered): an admin's, or a free Grok account's daily cap. */
export const isUnmeteredAllowanceText = (text: string): boolean => isAdminGrantedAllowanceText(text) || GROK_FREE_USAGE.test(text);

// A connected, authenticating account whose organization disabled Claude Code for it — invisible before this, since it
// matched neither prefix above. The SDK's `oauth_org_not_allowed` category is read first (error-frames.ts); these are
// the fallback, the first the CLI's own sentence for it, the second the API's prose reaching us through the CLI.
// Claude Code 2.1.352 no longer prints that sentence (the category still names the refusal), so it is kept for older
// installs and the transcripts they wrote, and is not among the CLAUDE_CLI_PHRASES the installed CLI must still hold.
// the Claude CLI and Anthropic's API; an unseen wording falls through to a plain uncoded failure.
const ORG_DISABLED = "disabled Claude subscription access";
const NOT_ENTITLED_PHRASES = [ORG_DISABLED, "claude code is not available"].map((phrase) => phrase.toLowerCase());

export const isEntitlementRefusalText = (text: string): boolean => NOT_ENTITLED_PHRASES.some((phrase) => text.toLowerCase().includes(phrase));

/* Anthropic's API refusing a sign-in its organisation no longer lets through. Answering a Messages request, it is the
   seat refused: the CLI reads exactly these words on a 401 or 403 (and before 2.1.352 printed ORG_DISABLED). Answering the
   usage endpoint it proves nothing: account d8561075… read it there at 2026-10-27 19:54 and served turns from 21:17, so
   that read never files a refusal (claude-usage.ts). Only a refused turn does, through the CLI's category.
   allow(dependency-text): Anthropic's API, as the Claude CLI matches it; an unseen wording leaves an account's own model
   list asked for again (claude-models.ts) and nothing else. */
const ORG_OAUTH_DISALLOWED = "oauth authentication is currently not allowed for this organization";

// A plan that ran out as a whole, not its allowance: Z.ai's codes 1309 ("Your GLM Coding Plan package has expired and is
// temporarily unavailable. You can resume using it after renewing the subscription…") and 1314 ("Your enterprise package has
// expired."), both sent as a 429, and BigModel's Chinese for the same two. No wait lifts it and no model of the account is
// served.
// Z.ai's documented error codes; an unseen wording is read as the rate limit its status says.
const PLAN_EXPIRED = /\b(?:plan|enterprise) package has expired\b|套餐已(?:到期|失效)/i;

export const isPlanExpiredText = (text: string): boolean => PLAN_EXPIRED.test(text);

// Words that say the organisation switched the seat off, in the CLI's or the API's own; how far to believe them depends
// on which request they answered (above).
export const isOrgDisabledText = (text: string): boolean => isEntitlementRefusalText(text) || text.toLowerCase().includes(ORG_OAUTH_DISALLOWED);

// A parameter nothing in this sandbox ever sends, refused as if the turn had asked for it: the provider's own default,
// rejected by the provider itself. Coded as an outage, unlike other 4xx (which stay uncoded, since re-sending a
// malformed request is a loop) — there's no request here to fix. Requires both a listed parameter and the shape of a
// refusal, so a mention of caching in ordinary prose isn't misread.
const UNSENT_PARAMETERS = ["prompt_cache_retention", "prompt_cache_options"];
const PARAMETER_REFUSAL_SHAPE = /invalid_parameter|invalid_request_error|unsupported parameter|unknown parameter|is not supported/i;

export const isUnsentParameterRefusalText = (text: string): boolean =>
    UNSENT_PARAMETERS.some((parameter) => text.toLowerCase().includes(parameter)) && PARAMETER_REFUSAL_SHAPE.test(text);

// A server refusing the request's own parameters rather than the model: a chat template that rejects what it was handed
// (Jinja's `raise_exception`, vLLM's TemplateError, llama.cpp's "Jinja Exception"), or a value outside a parameter's set
// (OpenAI's "Unsupported value", Ollama's "invalid reasoning value", vLLM's pydantic "validation error", Mistral's
// "reasoning_effort is not enabled for this model"). An old pin's
// effort reaching a template that takes none arrives so, through the translator's credential envelope: read as the model
// being off the plan, it hid a working model for a day. The request is at fault, so it is never filed against the
// model, and the words naming the model itself (isModelRefusalText) keep their own reading.
// servers' template and validation prose; an unmatched wording keeps its old classification.
const TEMPLATE_REFUSAL =
    /\bjinja2?(?:\.exceptions|\s+exception)|\btemplate ?error\b|\braise_exception\b|error (?:while )?rendering (?:the )?(?:chat )?(?:prompt|template)|\b(?:error|exception|failed|invalid|unsupported)\b[^.\n]{0,40}\bchat[ _-]?template\b|\bchat[ _-]?template\b[^.\n]{0,40}\b(?:error|exception|failed|invalid|unsupported)\b/i;
const PARAMETER_REFUSAL =
    /\bunsupported (?:value|parameter)\b|\bunrecognized request argument\b|\bunknown parameter\b|\binvalid reasoning value\b|\bvalidation errors? for \w*request\b|\binvalid value for\b|\bextra inputs are not permitted\b|\breasoning_effort is not enabled\b/i;
// The plan or the catalogue refusing the model, in the words that also wear a 400 (routed-refusal.ts's markers).
const MODEL_IS_REFUSED = /\bmodel_not_found\b|does not have access|not have access to|unknown provider for model/i;

export const isRequestParameterRefusalText = (text: string): boolean =>
    (TEMPLATE_REFUSAL.test(text) || PARAMETER_REFUSAL.test(text)) && !isUnsentParameterRefusalText(text) && !MODEL_IS_REFUSED.test(text) && !isModelRefusalText(text);

// Each provider's own words for a request larger than the model's window, matched whole: a looser match ("too long")
// would read an oversized tool argument as a session to abandon.
const PROMPT_TOO_LONG = "Prompt is too long";
const CODEX_OUT_OF_ROOM = "ran out of room in the model's context window";
const AUTOCOMPACT_THRASHING = "Autocompact is thrashing";
const CONTEXT_OVERFLOW_MARKERS = [
    // Anthropic's 400, and the Claude CLI's own sentence for it.
    PROMPT_TOO_LONG,
    // OpenAI's error code, as it rides a routed error body.
    "context_length_exceeded",
    // OpenAI chat completions, DeepSeek, vLLM.
    "maximum context length",
    // OpenAI Responses.
    "exceeds the context window",
    // The Codex CLI's own.
    CODEX_OUT_OF_ROOM,
    // xAI.
    "maximum prompt length",
    // Gemini.
    "exceeds the maximum number of tokens allowed",
    // Kimi.
    "exceeded model token limit",
    // The Claude CLI's compaction breaker: the window refilled to its limit right after each compaction.
    AUTOCOMPACT_THRASHING,
].map((marker) => marker.toLowerCase());

// A session that outgrew the model's context window, in whichever provider's words; every runtime's failure rules read
// this one list, since resuming such a session only overflows again.
export const isContextOverflowText = (text: string): boolean => CONTEXT_OVERFLOW_MARKERS.some((marker) => text.toLowerCase().includes(marker));

/* A KIND OF INPUT THE PROVIDER DOES NOT TAKE, refused in the request that carries it: a recording or a picture a tool
   returned, sent to a model or a route without that input. The session keeps it and sends it with every request, so each
   later turn is refused too, one that says "continue" included (pingdotgg/t3code#54834). Matched on a named kind of input
   beside its refusal, never on a bad file of a kind the model does take ("Invalid image", "the audio input is too long"),
   which Codex drops from the thread by itself. */
const MEDIA = "(?:audio|image|video|file|document|pdf)";
const INPUT_REFUSED = new RegExp(
    [
        // OpenAI's code and sentence for a model without audio ("Audio input is not available.").
        `\\b${MEDIA}_input_(?:unavailable|unsupported|not_supported)\\b`,
        `\\b${MEDIA} (?:input|content)s? (?:is|are) not (?:available|supported|enabled|allowed)\\b`,
        // OpenAI's Responses API for a content part it does not know on this route.
        "\\binvalid value: '(?:input_(?:audio|image|video|file)|image_url|audio_url|video_url)'",
        // OpenRouter ("No endpoints found that support image input"), and the plain sentence many servers use.
        `\\b(?:no endpoints found that support|(?:does not|doesn't|do not) support) (?:input )?(?:${MEDIA} (?:input|content|url)s?|images?|audio|videos?)\\b(?! (?:generation|output|editing|edits))`,
        // DeepSeek and other servers that parse the body into a closed set of parts.
        "\\bunknown variant `(?:input_(?:audio|image|video|file)|image_url|audio_url|video_url|image|audio)`",
    ].join("|"),
    "i",
);

export const isInputRefusalText = (text: string): boolean => INPUT_REFUSED.test(text);

/* Google's sentence for an account it stopped serving until its owner confirms it on Google's page (403
   VALIDATION_REQUIRED), as the translator relays it to the loop: alone, or after Google's reason ("Your current account
   is not eligible for Antigravity. Verify your account to continue."). Uncoded, it read as a turn that stopped short:
   the stop ladder re-ran it into the same wall, a child never moved to its fallback, and the record kept no code
   (Gemini turns of 2026-11-20 to 11-29). */
// Google's own sentence as the translator relays it; an unmatched wording stays an uncoded failure.
const ASKS_VERIFICATION = /(?:^|[.!?]\s+)verify your account to continue\.?$/iu;

export const isVerificationAskText = (text: string): boolean => ASKS_VERIFICATION.test(text.trim());

// The Claude CLI's sentence for a response its provider's safety classifier stopped ("Opus 5.5's safeguards flagged this
// message", "… flagged this session", "… stopped the response above"). The structured `stop_reason: "refusal"` is read
// first (error-frames.ts); this is the fallback for a CLI that says it only in prose.
const SAFEGUARDS_FLAGGED = "safeguards flagged this";
const SAFEGUARD_FLAG = new RegExp(`${SAFEGUARDS_FLAGGED} (?:message|session)|safeguards stopped the response`, "i");

export const isSafeguardFlagText = (text: string): boolean => SAFEGUARD_FLAG.test(text);

// A provider refusing the model a turn named: retired, misspelled, or off this plan. The client reloads its catalog and
// drops the pinned model on it, so a clause that needs no model to be said ("does not exist", "did you mean", "does
// not have access to") counts only in a sentence that says "model": "file does not exist" and "Unknown command: /x.
// Did you mean /y?" are a tool's failures, and read loosely they unpinned a model that was serving fine. A runtime adds
// its own vendor's sentences (opencode-failures.ts, codex-models.ts); every known refusal names the model.
// each vendor's model-refusal prose; an unmatched wording stays an uncoded failure, the pin kept.
// "Invalid model: mistral-large-2411" is Mistral's, for one it retired.
const MODEL_REFUSALS = /\bmodel not found\b|\bno such model\b|\binvalid model: \S/i;
const MODEL_REFUSAL_CLAUSES = /does not exist|does not have access to|did you mean/i;
// Sentence breaks a model id cannot fake: `gpt-5.1` has a dot but no space after it.
const SENTENCE_BREAK = /(?<=[.!?])\s+|\n/;
const MODEL_WORD = /\bmodel\b/i;

export const isModelRefusalText = (text: string, extra?: RegExp): boolean =>
    MODEL_REFUSALS.test(text) ||
    extra?.test(text) === true ||
    text.split(SENTENCE_BREAK).some((sentence) => MODEL_WORD.test(sentence) && MODEL_REFUSAL_CLAUSES.test(sentence));

// The phrases above each CLI prints in its own words, as against an upstream API's text it relays. A release that
// rewords one fails tests/vendor-phrases.integration.test.ts against the installed binary instead of a turn reading it
// as nothing (each list's matcher then falls back as its own comment says).
export const CLAUDE_CLI_PHRASES: readonly string[] = [
    AUTH_FAILURE_PREFIX,
    VERSION_FLOOR_CLAUSE,
    PROMPT_TOO_LONG,
    AUTOCOMPACT_THRASHING,
    SAFEGUARDS_FLAGGED,
];
export const CODEX_CLI_PHRASES: readonly string[] = [CODEX_OUT_OF_ROOM];
