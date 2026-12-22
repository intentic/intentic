import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import { isContextOverflowText, isModelRefusalText, isRateLimited, isUnsentParameterRefusalText } from "../../engines/failure-sentences.js";
import { codedFailure, type FailureRule, modelUnavailableFrame, standingFrame, unsentParameterFrame } from "../../agent/run/frames/error-frames.js";
import { type LimitEvidence, limitCause, throttled } from "../../agent/run/frames/limits/limit-cause.js";
import { opt } from "../../opt.js";
import { latestOf, namedReset } from "../../usage/reset-sentences.js";
import { RATE_LIMIT_PATIENCE_MS } from "../decorators/vendor-errors.js";
import { OPENCODE_XAI_PROVIDER } from "./xai-models.js";

// How an OpenCode turn's failures are coded. OpenCode 2 types every provider failure it ends an execution or schedules a
// retry over (`SessionStructuredError.type`, its own classification of the provider's answer, checked against 2.0.26):
// the codes the daemon's hold and auto-resume key off are read from that type first, and from the sentence only where
// the type says nothing more than `unknown`.

type ErrorFrame = Extract<AgentEvent, { kind: "error" }>;

// One provider failure as OpenCode reports it; `response.body` is the provider's own answer, where it gave one.
export interface StructuredError {
    readonly type: string;
    readonly message: string;
    readonly status?: number;
    readonly response?: { readonly body: string };
}

// A structured error's whole text: its sentence and, where the provider answered, the body it answered with, which is
// where xAI names its valid models.
export const errorDetail = (error: StructuredError): string => (error.response === undefined ? error.message : `${error.message} ${error.response.body}`);

// xAI surfaces an unknown/retired model id as a "model not found" error naming valid alternatives (read with every
// vendor's, isModelRefusalText); OpenCode itself says "Model unavailable" for one it cannot route at all. Tagged so the
// client reloads the catalog and drops the bad pinned model.
// allow(dependency-text): OpenCode's own sentence; an unmatched wording stays an uncoded failure, the pin kept.
const OPENCODE_MODEL_UNAVAILABLE = /\bmodel unavailable\b/i;

export const isModelInvalid = (message: string): boolean => isModelRefusalText(message, OPENCODE_MODEL_UNAVAILABLE);

// What a failure is, for the daemon: a rate limit waits for its reset where an allowance is spent and on backoff where
// it is a throttle (limit-cause.ts), a provider having a bad time is re-run on backoff, a session past its window is
// re-run fresh, a model the route cannot reach is taken off the picker, and a response the provider's own filter blocked
// is held for a person.
type FailureKind = "rate-limit" | "outage" | "no-route" | "content-filter" | undefined;

// OpenCode's own type for a plan's quota run out, as against `provider.rate-limit`, the provider slowing requests down.
const QUOTA_TYPE = "provider.quota";

// What a rate limit OpenCode reports shows about an allowance: its type, the provider's words and the body behind them.
const limitEvidence = (error: StructuredError, retryAt?: number): LimitEvidence => ({ said: errorDetail(error), spent: error.type === QUOTA_TYPE, retryAt });

// OpenCode's types (2.0.26 `SessionExecution` → `provider.*`), each read as what the daemon can do about it.
const KIND_OF_TYPE = new Map<string, FailureKind>([
    ["provider.rate-limit", "rate-limit"],
    [QUOTA_TYPE, "rate-limit"],
    ["provider.transport", "outage"],
    ["provider.internal", "outage"],
    ["provider.timeout", "outage"],
    ["provider.no-route", "no-route"],
    // A provider's safety or content filter: OpenCode's own type for a step finishing `content-filter` ("Provider blocked
    // the response"; Gemini's SAFETY, PROHIBITED_CONTENT, BLOCKLIST, RECITATION… finish reasons or a prompt's
    // blockReason) and for a ContentPolicy refusal ("… withheld its output (SAFETY)"), checked against 2.2.2.
    ["provider.content-filter", "content-filter"],
]);

// A 5xx is the provider's own trouble whatever OpenCode called it; a 429 is a limit.
const kindOf = (error: StructuredError): FailureKind => {
    const typed = KIND_OF_TYPE.get(error.type);
    if (typed !== undefined) {
        return typed;
    }
    if (error.status === 429) {
        return "rate-limit";
    }
    return error.status !== undefined && error.status >= 500 ? "outage" : undefined;
};

// What a turn's failure is coded against: the backend it ran on and the model it asked for.
export interface FailureTarget {
    readonly provider: string;
    readonly model: string | undefined;
}

// OpenCode's own words for a model xAI rejected, read only where the type said nothing the daemon can act on, ahead of
// the sentences every runtime shares (codedFailure).
const SENTENCE_RULES: readonly FailureRule[] = [[isModelInvalid, "grok-model-invalid"]];

const typedFrame = (error: StructuredError, kind: FailureKind, target: FailureTarget): ErrorFrame | undefined => {
    switch (kind) {
        case "rate-limit":
            // A spent allowance where its type or words show one, else the throttle it is.
            return limitCause(limitEvidence(error)) === "spent" ? { kind: "error", code: "rate_limit", message: error.message } : throttled({ kind: "error", message: error.message });
        case "outage":
            return { kind: "error", code: "provider-outage", message: error.message };
        case "content-filter":
            // The same words sent again meet the same filter: held for a person to send again or pick another model,
            // never re-run by a clock (classify-failure.ts).
            return { kind: "error", code: "safeguard-flagged", message: error.message };
        case "no-route":
            // xAI's own rejection of a retired id keeps its catalog-reloading code; any other model the server cannot
            // route is off the picker until it can.
            if (target.provider === OPENCODE_XAI_PROVIDER || target.model === undefined || target.model === "") {
                return { kind: "error", code: "grok-model-invalid", message: error.message };
            }
            return modelUnavailableFrame(target.model, `OpenCode could not reach ${target.model} ("${error.message}").`);
        case undefined:
            return undefined;
    }
};

/**
 * An execution's failure as its frame. A parameter this sandbox never sent is read first, then a session past its window,
 * whatever type it came under (an overflow is an invalid request to most providers), then a plan that lacks the model or
 * expired, which Z.ai sends as a 429 and OpenCode types `provider.quota`, then OpenCode's own type, and the sentence last
 * (codedFailure).
 */
export const executionErrorFrame = (error: StructuredError, target: FailureTarget): ErrorFrame => {
    const plain: ErrorFrame = { kind: "error", message: error.message };
    if (isUnsentParameterRefusalText(error.message)) {
        return unsentParameterFrame(error.message);
    }
    if (isContextOverflowText(error.message)) {
        return { ...plain, code: "context-overflow" };
    }
    return standingFrame(error.message, target.model) ?? typedFrame(error, kindOf(error), target) ?? codedFailure(plain, SENTENCE_RULES);
};

// How long a rate limit OpenCode means to wait out in-turn is left to it is the one figure every loop shares
// (vendor-errors.ts); OpenCode honours a provider's retry-after of up to 15 minutes, so it is what cuts the wait short.
export { RATE_LIMIT_PATIENCE_MS };

// How many attempts OpenCode makes at a provider having a bad time before the turn hands it to the daemon's backoff;
// its own first attempt is 1, its first retry 2. OpenCode alone would try ten times, the last ones minutes apart.
export const OUTAGE_ATTEMPTS = 4;

export interface ScheduledRetry {
    readonly attempt: number;
    // When OpenCode means to try again, epoch ms.
    readonly at: number;
    readonly error: StructuredError;
}

/**
 * Whether a retry OpenCode scheduled should be left to it, or handed to the daemon as the coded failure the hold and
 * auto-resume read: undefined lets it run. A retry falling past what is left of the turn's cap is handed over whatever
 * it is, since the turn would end before it came; a spent allowance at once, since waiting in-turn cannot refill it
 * (its type, its words, or a retry the provider put past a retry's horizon, limit-cause.ts); a throttle whose wait
 * outlasts RATE_LIMIT_PATIENCE_MS, as the throttle it is; an outage once OUTAGE_ATTEMPTS have failed.
 */
export const retryHandover = (retry: ScheduledRetry, capRemainingMs: number, now = Date.now()): ErrorFrame | undefined => {
    const kind = kindOf(retry.error) ?? (isRateLimited(retry.error.message) ? "rate-limit" : "outage");
    const wait = retry.at - now;
    const pastCap = wait >= capRemainingMs;
    if (kind === "rate-limit") {
        const standing = standingFrame(retry.error.message, undefined);
        if (standing !== undefined) {
            return standing;
        }
        // OpenCode's own retry is capped at fifteen minutes, so it is a floor: the vendor's countdown in the error or its
        // body ("Resets in 166h40m39s") is when the quota reopens (usage/reset-sentences.ts).
        const retryAt = Math.ceil(retry.at / 1_000);
        if (limitCause({ ...limitEvidence(retry.error, retryAt), now }) === "spent") {
            const resetsAt = latestOf(retryAt, namedReset(errorDetail(retry.error), now));
            return { kind: "error", code: "rate_limit", message: retry.error.message, ...opt("resetsAt", resetsAt) };
        }
        return pastCap || wait > RATE_LIMIT_PATIENCE_MS ? throttled({ kind: "error", message: retry.error.message }) : undefined;
    }
    // A filter's block: OpenCode's own retries may still get past one (a recitation is not always repeated), so they run,
    // but never past the turn's cap, where the wait would end the turn as its own ceiling (`turn-cap`, a Continue) rather
    // than the block it is, held for a person (safeguard-flagged).
    if (kind === "content-filter") {
        return pastCap ? { kind: "error", code: "safeguard-flagged", message: retry.error.message } : undefined;
    }
    if (kind === "no-route") {
        return undefined;
    }
    return pastCap || retry.attempt >= OUTAGE_ATTEMPTS ? { kind: "error", code: "provider-outage", message: retry.error.message } : undefined;
};

// An in-turn provider retry, so the chat shows a wait rather than an apparent hang; `status: 429` lets the UI say it is
// rate-limiting rather than a dead turn. No maxAttempts: OpenCode names none, so none is invented.
const limited = (error: StructuredError): boolean => error.status === 429 || kindOf(error) === "rate-limit" || isRateLimited(error.message);

export const retryFrame = (retry: ScheduledRetry): AgentEvent => ({
    kind: "provider_retry",
    attempt: retry.attempt,
    nextAttemptAt: retry.at,
    ...opt("status", limited(retry.error) ? 429 : undefined),
});
