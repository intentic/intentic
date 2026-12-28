import type { SDKAssistantMessage } from "@anthropic-ai/claude-agent-sdk";
import { parseJsonOr } from "@intentic/base/json";
import { z } from "zod";
import type { AgentEvent, AgentErrorCode } from "@intentic/sandbox-contract/events/agent-events";
import type { TurnAllowance } from "../../providers/harness-credentials.js";
import type { FleetCapacity } from "@intentic/sandbox-contract/models/plan-pools";
import {
    KEY_MISSING_SENTENCE,
    isAuthFailureText,
    isContextOverflowText,
    isDeadKeyText,
    isEntitlementRefusalText,
    isInputRefusalText,
    isOutOfCreditText,
    isPlanExpiredText,
    isRateLimited,
    isRequestParameterRefusalText,
    isUnsentParameterRefusalText,
    isVerificationAskText,
    mentionsSpentAllowance,
    versionFloorOf,
    withoutStderrTail,
} from "../../../engines/failure-sentences.js";
import { opt } from "../../../opt.js";
import type { RefusalPoint } from "../refusal-fork.js";
import type { TurnRefusal } from "../../providers/adapter.js";
import { planLacksModel } from "../../providers/routed-refusal.js";
import { namedReset } from "../../../usage/reset-sentences.js";
import { limitCause, limitFrame, throttled } from "./limits/limit-cause.js";

type ErrorEvent = Extract<AgentEvent, { kind: "error" }>;

// The SDK's `error` field is a category (SDKAssistantMessageError: `authentication_failed` for a 401/403,
// `oauth_org_not_allowed`, `billing_error`, `invalid_request` for most 400s, `unknown` for the API errors the CLI does
// not sort); the sentence is in the assistant message's text block, when present. Exported for the stream's repeat check
// (harness/sdk-failure-stream.ts): the SDK repeats this sentence on exit, not the frame a case may have reworded.
export const apiErrorMessage = (message: SDKAssistantMessage): string => explainedBy(message) ?? `agent error: ${message.error}`;

// The assistant message's own sentence for its error, where it carries one.
const explainedBy = (message: SDKAssistantMessage): string | undefined => {
    const content = message.message.content as ReadonlyArray<{ type: string; text?: string }>;
    return content.find((block) => block.type === "text" && block.text !== undefined && block.text.trim() !== "")?.text;
};

// Reads `reset_seconds` from CLIProxyAPI's `model_cooldown` JSON body (epoch seconds added to now); requires both
// markers since `reset_seconds` alone could belong to another provider's body.
const proxyCooldownReset = (explained: string, now: number = Date.now()): number | undefined => {
    const seconds = /"reset_seconds"\s*:\s*(\d+)/.exec(explained);
    return seconds === null || !explained.includes(`"model_cooldown"`) ? undefined : Math.ceil(now / 1000) + Number(seconds[1]);
};

// States vendor, pool, and per-account balance for a spent-allowance refusal, since these vary by turn type. Reports
// what the records say as fact rather than guessing a reset: RESOURCE_EXHAUSTED also covers per-request refusals.
const limitSentence = (vendor: string, capacity: FleetCapacity | undefined): string => {
    if (capacity?.kind === "serving") {
        return `${vendor} refused, but ${capacity.serving}/${capacity.accounts} accounts may still serve it. Send again or try another model.`;
    }
    if (capacity?.kind !== "spent") {
        return `${vendor} usage limit reached. Send again once it resets.`;
    }
    const allowance = capacity.pool === undefined ? `allowance` : `${capacity.pool} allowance`;
    const accounts = capacity.accounts === 1 ? `the connected account` : `all ${capacity.accounts} accounts`;
    return `${vendor} usage limit reached: ${allowance} spent on ${accounts}. Send again once it resets.`;
};

// The turn's allowance as its records stand: absent for a route that leaves it to the vendor (a minted key's, a native
// Claude turn, which reports for itself), and for a read that failed, which only costs the sentence its figures.
const capacityOf = async (allowance: TurnAllowance | undefined): Promise<FleetCapacity | undefined> => {
    try {
        return await allowance?.capacity?.();
    } catch {
        // an unreadable allowance names no figures, and the failure is still said and decided.
        return undefined;
    }
};

// One frame for both paths a spent subscription allowance takes: a terminal assistant refusal, and an api_retry frame
// with a long delay. `named` is what the failure itself said about the reset; `read` is the allowance already read by a
// caller that decided on it (limit-cause.ts).
const rateLimitFrame = async (allowance: TurnAllowance | undefined, named: number | undefined, read?: FleetCapacity): Promise<ErrorEvent> => {
    // Absent where the records say nothing; falls back to the no-allowance sentence.
    const capacity = read ?? (await capacityOf(allowance));
    return {
        kind: "error",
        code: "rate_limit",
        message: limitSentence(allowance?.vendor ?? "Claude", capacity),
        own: true,
        ...opt("resetsAt", named ?? (capacity?.kind === "spent" ? capacity.reopensAt : undefined)),
    };
};

/* The Claude CLI's `rate_limit` category, read for what it is. The CLI files every 429 under it, a plan run out and a
   provider slowing requests down alike, so the category alone shows nothing spent (limit-cause.ts): the words show it
   (the CLI's usage-limit prefixes, a reset past a retry, the translator's `reset_seconds`), or the records do, every
   account of the turn's allowance read spent. Anything else is a throttle, an outage the breaker waits out with nothing
   filed. Before 2026-11-19 every one was a spent allowance, so a native Claude account was held spent by an API 429. */
const rateLimitedFrame = async (explained: string | undefined, allowance: TurnAllowance | undefined): Promise<ErrorEvent> => {
    const named = explained === undefined ? undefined : (proxyCooldownReset(explained) ?? namedReset(explained));
    const capacity = await capacityOf(allowance);
    const cause = limitCause({ said: explained, retryAt: named, spent: capacity?.kind === "spent" });
    // With no words of the provider's, the throttle is said in the sandbox's own.
    const frame: ErrorEvent = explained === undefined ? { kind: "error", message: "", own: true } : { kind: "error", message: explained };
    return cause === "spent" ? rateLimitFrame(allowance, named, capacity) : throttled(frame);
};

/* A rate limit the Claude CLI means to wait out (its api_retry), read for what it is (limit-cause.ts). On a native turn the
   CLI's delay is the provider's own word for when to ask again, the rest of a spent window when it is further out than a
   retry. On a routed turn it is only the SDK's backoff, and turned into an instant it invents a false reset, so the
   records decide: every account of the turn's allowance read spent, the gateway having filed each refusal under its
   account as it came. A spent allowance is the terminal frame the resume scheduler books for its reset; undefined is a
   throttle, which the loop rides out as it does any retry. */
export const retryLimitFrame = async (allowance: TurnAllowance | undefined, delayMs: number, now: number = Date.now()): Promise<ErrorEvent | undefined> => {
    if (allowance === undefined) {
        const retryAt = Math.ceil((now + delayMs) / 1000);
        return limitCause({ retryAt, now }) === "spent" ? rateLimitFrame(undefined, retryAt) : undefined;
    }
    const capacity = await capacityOf(allowance);
    return limitCause({ spent: capacity?.kind === "spent", now }) === "spent" ? rateLimitFrame(allowance, undefined, capacity) : undefined;
};

// Reports the provider outage as `provider-outage`; claude-code-stream.ts's api_retry handles the wait from here. A storm
// of rate limits (`throttle`) is the provider slowing requests down, with nothing that said an allowance is spent.
export const retryStormFrame = (attempts: number, status: number | undefined, throttle = false): ErrorEvent =>
    throttle
        ? {
              kind: "error",
              code: "provider-outage",
              throttle: true,
              message:
                  `The provider rate-limited ${attempts} requests in a row${status === undefined ? `` : ` (HTTP ${status})`}, and nothing it said shows an allowance spent. ` +
                  `Work so far is kept, and nothing is held against the account; it is tried again on the provider's backoff.`,
              own: true,
          }
        : {
              kind: "error",
              code: "provider-outage",
              message:
                  `Provider refused ${attempts} requests${status === undefined ? `` : ` (HTTP ${status})`}. ` +
                  `Work so far is kept; send again to resume. If it keeps failing, check the model and endpoint.`,
              own: true,
          };

// A routed 5xx that is really the model not being on this plan (routed-refusal.ts); coded `model-unavailable` so the
// picker drops it instead of retrying as an outage. A spent allowance arrives in the same envelope ("Failed to
// authenticate. API Error: 403 You've reached your 5-hour usage limit"), and filed as the model being off the plan it hid
// that model for a day while the window reopened in two hours, where a sibling refused by the same limit was held for the
// reset (2026-10-17): the allowance's wording is read first, and it goes out as the spent allowance it is.
// A key the vendor refuses outright (isDeadKeyText) is the key's refusal, not the model's: "until the plan covers it" sent
// a reader whose key had been deleted looking at their plan.
export const modelUnavailableFrame = (model: string, refusal: string): ErrorEvent => {
    if (mentionsSpentAllowance(refusal)) {
        return { kind: "error", code: "rate_limit", message: refusal };
    }
    if (isDeadKeyText(refusal)) {
        return deadKeyFrame(refusal);
    }
    if (isOutOfCreditText(refusal)) {
        return keyOutOfCreditFrame(refusal);
    }
    // The translator wraps a template's or a parameter's refusal in the same credential envelope as a plan's: read last,
    // after every refusal that is about the key, so only the request's own fault escapes the model's filing.
    if (isRequestParameterRefusalText(refusal)) {
        return requestRefusedFrame(refusal);
    }
    return {
        kind: "error",
        code: "model-unavailable",
        message: `${sentenceOf(refusal.trim(), "")} Nothing here can retry past that: pick another model for this chat (${model} is off the list until the plan covers it).`,
    };
};

// An upstream's error body as the translator relays it after "last upstream error:", read for the sentence inside it; any
// other text stands as it was said.
const UpstreamBodySchema = z.object({ error: z.object({ message: z.string() }).optional(), message: z.string().optional() });
const causeSentence = (cause: string): string => {
    const body = UpstreamBodySchema.safeParse(parseJsonOr(cause.trim(), undefined)).data;
    return (body?.error?.message ?? body?.message ?? cause).trim().replace(/[.!]+$/u, "");
};

// The provider refused the request's parameters, not the model (isRequestParameterRefusalText): the upstream's own cause
// is said, and nothing is filed against the model, which serves any request it can read. Sent again unchanged it fails
// the same way, so the way on is the settings: the chat's effort, or the endpoint's Reasoning field that declares what
// its models take.
const requestRefusedFrame = (cause: string): ErrorEvent => ({
    kind: "error",
    code: "request-refused",
    message:
        `The model's server refused this request's settings, not the model (${causeSentence(cause)}). ` +
        "Sending it again fails the same way: pick another effort for this chat (/effort default clears one you set), " +
        "or, on a model endpoint, correct what its Reasoning field declares.",
    own: true,
});

/* THE KEY, NOT THE MODEL (`key-refused`). A key out of credit, removed from its endpoint or revoked refuses every model
   behind it alike, so nothing is filed against the model, and none of it is a model "not available to this account":
   coded `model-unavailable` until 2026-12-19, the chat said exactly that while the same model served on the owner's
   Claude sign-ins. Each is the sandbox's own sentence (`own`), with the vendor's words kept in it, and each names the
   sign-in the key is filed under as a way on, which the daemon takes by itself where it has room (key-move.ts). */

// A key with no credit left: no reopen to wait for, no sign-in to renew; a Continue only meets the same refusal.
const keyOutOfCreditFrame = (refusal: string): ErrorEvent => ({
    kind: "error",
    code: "key-refused",
    message: `The API key this chat runs on has no credit left (${refusal.trim().replace(/[.!]+$/u, "")}). Top it up with its vendor, or pick another model for this chat.`,
    own: true,
});

// A key the vendor refuses outright: revoked, deleted or mistyped.
export const deadKeyFrame = (refusal: string): ErrorEvent => ({
    kind: "error",
    code: "key-refused",
    message: `The vendor refused the API key this chat runs on: revoked, deleted or mistyped (${refusal.trim().replace(/[.!]+$/u, "")}). Connect a working key, or pick another model for this chat.`,
    own: true,
});

// A routed turn refused with no key set (removed from its endpoint while the chat waited, or never set): the CLI words it as
// a sign-in to renew, which read as a Claude sign-in to reconnect, though there was no account to reconnect (2026-11-07).
export const keyMissingFrame = (said: string): ErrorEvent => ({
    kind: "error",
    code: "key-refused",
    message: `${KEY_MISSING_SENTENCE} Add the key on its card, or pick another model for this chat. (${said.trim()})`,
    own: true,
});

// A session past the model's window, in the provider's own words; coded so the daemon re-runs the turn in a fresh
// session, since resuming this one only overflows again (classify-failure.ts).
export const contextOverflowFrame = (explained: string): ErrorEvent => ({ kind: "error", code: "context-overflow", message: explained });

// A kind of input the session holds that the provider does not take, in the sentence inside its body; coded so the daemon
// re-runs the turn in a fresh session, since every request of this one carries it again (classify-failure.ts).
const inputRefusedFrame = (explained: string): ErrorEvent => ({ kind: "error", code: "input-refused", message: `${causeSentence(explained)}.` });

// A parameter refusal coded `provider-outage` since the request isn't at fault: the breaker retries the turn from its
// existing session. Reached from the Claude, Codex, and OpenCode adapters.
export const unsentParameterFrame = (explained: string): ErrorEvent => ({
    kind: "error",
    code: "provider-outage",
    message: `${explained} This parameter was not sent by intentic. Usually clears on retry; work so far is kept.`,
});

// The provider's safety classifier stopped the turn, in the CLI's own words: coded so the daemon holds it for a person
// rather than sending it again into the session that still carries the stopped response (classify-failure.ts).
export const safeguardFrame = (message: SDKAssistantMessage, point: RefusalPoint): ErrorEvent => {
    const frame: ErrorEvent = { kind: "error", code: "safeguard-flagged", message: apiErrorMessage(message) };
    return point.category === undefined && point.resumeAt === undefined ? frame : { ...frame, refusal: point };
};

// Reads `rate_limit`, `server_error`, and `overloaded` from the SDK's category, since a resume must be safe regardless
// of wording; everything else is decided in sentenceFrame, the category first where it names the case. `model` is the
// turn's routed model, for a refusal that is really the plan not covering it (sentenceFrame).
export const errorFrame = async (message: SDKAssistantMessage, allowance: TurnAllowance | undefined, model?: string): Promise<ErrorEvent> => {
    // A spent allowance or a throttle, by the evidence; the only path that can read the translator's own reset.
    if (message.error === "rate_limit") {
        const explained = explainedBy(message);
        // The words before the category: a model or a plan the account does not have arrives as a 429 too (Z.ai's).
        return (explained === undefined ? undefined : standingFrame(explained, model)) ?? rateLimitedFrame(explained, allowance);
    }
    if (message.error === "server_error" || message.error === "overloaded") {
        return { kind: "error", code: "provider-outage", message: apiErrorMessage(message) };
    }
    return sentenceFrame(apiErrorMessage(message), message.error, model);
};

// The half that reads the message text, in the order it must be read: each condition below can wear another's clothes,
// so ordering is the correctness. Where the CLI's category names a case (the org-disabled seat, a refused credential),
// it decides that case whatever the sentence says, and the sentence is the fallback for a message without one; the
// conditions the category cannot see (a spent plan behind a 403) are still read first.
const sentenceFrame = (explained: string, category: SDKAssistantMessage["error"], model?: string): ErrorEvent => {
    // The seat, not the credential: read before auth failures, since a re-mint cannot fix a disabled seat.
    if (category === "oauth_org_not_allowed" || isEntitlementRefusalText(explained)) {
        return { kind: "error", code: "claude-not-entitled", message: explained };
    }
    // Read before every branch below: a 400 model-floor refusal would otherwise reach the catch-all as dead text.
    const floor = versionFloorOf(explained);
    if (floor !== undefined) {
        return {
            kind: "error",
            code: "engine-version-floor",
            message: explained,
            engine: { id: "claude", floor: floor.floor, ...opt("running", floor.running) },
        };
    }
    // A spent allowance wearing a credential's clothes; read before the auth branch to avoid coding it as refused.
    if (mentionsSpentAllowance(explained)) {
        return { kind: "error", code: "rate_limit", message: explained };
    }
    // The plan does not cover this model (Kimi's "does not have access … Upgrade to higher-tier", ChatGPT's
    // model_not_found): read before the auth branch, since the refusal arrives in the same 401/403 envelope, and
    // coded as the credential it benched the whole account while the model stayed on the picker (2026-12-18). The
    // refusal is filed for a day (provider-refusals.ts `plan`) and takes the model off that account, or off the picker
    // where every account was refused it; nothing else is held against the account, which serves its other models fine.
    if (planLacksModel(explained)) {
        return model === undefined ? { kind: "error", code: "model-unavailable", message: explained } : modelUnavailableFrame(model, explained);
    }
    // A key with no credit left: no reopen to wait for, and no sign-in to renew.
    if (isOutOfCreditText(explained)) {
        return keyOutOfCreditFrame(explained);
    }
    // A credential the CLI stopped using; coded so the route can re-mint and resume rather than leave a dead tab. The
    // category covers the CLI's other sentences for a 401/403 ("Please run /login · …", a gateway's or a key's).
    if (category === "authentication_failed" || isAuthFailureText(explained)) {
        return { kind: "error", code: "claude-token-refused", message: explained };
    }
    // A routed model's words for a session past its window, or the CLI's; below the refusals, which each outrank it.
    if (isContextOverflowText(explained)) {
        return contextOverflowFrame(explained);
    }
    // The 4xx that isn't the request's fault; last, so an allowance or credential match above still wins.
    if (isUnsentParameterRefusalText(explained)) {
        return unsentParameterFrame(explained);
    }
    // The 4xx that is: a template or a parameter set refusing what the request carried.
    if (isRequestParameterRefusalText(explained)) {
        return requestRefusedFrame(explained);
    }
    return { kind: "error", message: explained };
};

// One way a runtime recognises a failure only its own loop words (a model id its server refuses), and the code it carries.
export type FailureRule = readonly [recognizes: (message: string) => boolean, code: AgentErrorCode];

// Refusals no wait lifts, read before a rate limit, since Z.ai sends both of its as a 429 and read by that status each was
// a throttle, tried again on the provider's backoff for as long as the plan stayed as it was. Only past the words for a
// spent allowance, which outrank them (modelUnavailableFrame).
const STANDING_RULES: readonly FailureRule[] = [
    // The plan not covering the model, in any vendor's words (routed-refusal.ts): the model leaves the picker, and the
    // account is not blamed for one model it cannot serve.
    [planLacksModel, "model-unavailable"],
    [isPlanExpiredText, "account-not-entitled"],
];
const standingRefusal = (said: string): AgentErrorCode | undefined =>
    mentionsSpentAllowance(said) ? undefined : STANDING_RULES.find(([recognizes]) => recognizes(said))?.[1];

/** A standing refusal as its frame, whatever status or type it came under; undefined for any other words. */
export const standingFrame = (said: string, model: string | undefined): ErrorEvent | undefined => {
    const code = standingRefusal(said);
    if (code === undefined) {
        return undefined;
    }
    return code === "model-unavailable" && model !== undefined ? modelUnavailableFrame(model, said) : { kind: "error", code, message: said };
};

/**
 * A failed request's refusal as the endpoint words it (routed-refusal.ts askRefusal), where the words show no wait inside
 * the turn lifts it: a spent allowance, a model or a plan the account does not have, a key turned away. Undefined for a
 * throttle and for anything the words do not name, which stands as the loop reported it.
 */
export const refusalBehindFailure = (said: string, model: string | undefined): ErrorEvent | undefined => {
    const coded = standingFrame(said, model) ?? codedFailure({ kind: "error", message: said });
    return coded.code !== undefined && ENDS_THE_WAIT.has(coded.code) ? coded : undefined;
};
const ENDS_THE_WAIT: ReadonlySet<AgentErrorCode> = new Set(["rate_limit", "key-refused", "model-unavailable", "account-not-entitled"]);

// What every runtime's words are read for, after its own rules and a rate limit (below): a session past its window, and
// a routed account the provider will not serve until its owner verifies it. A provider's wording does not depend on the
// loop in front of it, so neither does this list.
const SHARED_RULES: readonly FailureRule[] = [
    [isContextOverflowText, "context-overflow"],
    [isVerificationAskText, "account-not-verified"],
];

/**
 * A provider's or a harness's failure coded by its words where nothing typed it: a parameter this sandbox never sent
 * first (`400 ... not supported on this model` would otherwise read as a bad model pick), then the runtime's own rules in
 * its order, then a rate limit, a spent allowance or a throttle by its words (limit-cause.ts), then the rules every
 * runtime shares. A coded frame, or one the sandbox worded itself (whose author coded it,
 * or left it uncoded on purpose), comes back as it is. Every runtime's frames pass through this at the one door they all
 * go out by (stream-agent's run loop), so a sentence read on one loop is read on all of them. What is read is what the
 * failure said, never the stderr its process printed behind it (withStderrTail): a crash is not a provider's limit. A
 * frame its words coded goes out in those words alone: the stderr is kept only where nothing named the failure, as the
 * one clue to it, and behind a coded sentence it was log noise in what the reader opens (Devin's "weekly usage quota
 * has been exhausted. … stderr: INFO run_acp_server…", 2026-10-28).
 */
export const codedFailure = (frame: ErrorEvent, rules: readonly FailureRule[] = []): ErrorEvent => {
    if (frame.code !== undefined || frame.own === true) {
        return frame;
    }
    const said = withoutStderrTail(frame.message);
    if (isUnsentParameterRefusalText(said)) {
        return unsentParameterFrame(sentenceOf(said, frame.message));
    }
    // A key with no credit left, whichever loop ran it: worded as the key, never a rate limit's wait for a reopen.
    if (isOutOfCreditText(said)) {
        return keyOutOfCreditFrame(sentenceOf(said, frame.message));
    }
    // A key the vendor refused, whichever loop ran it: the key, never the model a rule below would read it as.
    if (isDeadKeyText(said)) {
        return deadKeyFrame(sentenceOf(said, frame.message));
    }
    // A kind of input refused, whichever loop sent it: before the rules below, which read the sentence naming the model as
    // the model being gone.
    if (isInputRefusalText(said)) {
        return inputRefusedFrame(said);
    }
    // A template or a parameter set refusing what the request carried, whichever loop sent it: before the runtime's own
    // rules, which read a sentence naming the model (OpenCode's "Model unavailable") as the model being gone.
    if (isRequestParameterRefusalText(said)) {
        return requestRefusedFrame(sentenceOf(said, frame.message));
    }
    const own = rules.find(([recognizes]) => recognizes(said));
    if (own !== undefined) {
        return { ...frame, code: own[1], message: sentenceOf(said, frame.message) };
    }
    const standing = standingRefusal(said);
    if (standing !== undefined) {
        return { ...frame, code: standing, message: sentenceOf(said, frame.message) };
    }
    // A rate limit in any vendor's words: a spent allowance where the words show one, else the throttle it is (limit-cause.ts).
    if (isRateLimited(said)) {
        return limitFrame({ ...frame, message: sentenceOf(said, frame.message) });
    }
    const rule = SHARED_RULES.find(([recognizes]) => recognizes(said));
    return rule === undefined ? frame : { ...frame, code: rule[1], message: sentenceOf(said, frame.message) };
};

// The words without their stderr, given back the full stop the fold took off them (withStderrTail joins on ". stderr: ").
const sentenceOf = (said: string, whole: string): string => (said === whole || /[.!?]$/u.test(said) ? said : `${said}.`);

// A refusal that ran nothing, as the frame the chat draws, in the sandbox's own words (`own`). `unattended` rides with it
// because the row it becomes offers to send the message again (failure-rows.ts), which is only true where somebody typed
// one: an automation, a loop or a watch wake has no composer holding anything. `memory` lets that row offer the raise.
export const refusalFrame = (refusal: Omit<TurnRefusal, "ok">, unattended: boolean): ErrorEvent => ({
    kind: "error",
    message: refusal.message,
    own: true,
    ...opt("code", refusal.code),
    ...opt("unattended", unattended ? true : undefined),
    ...opt("memory", refusal.memory),
    ...opt("account", refusal.account),
    ...opt("privacyRoute", refusal.privacyRoute),
});
