import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import type { AgentRequest, CodexCredential } from "../../../agent/providers/agent-request.js";
import { askedRefusal } from "../../../agent/run/frames/asked-refusal.js";
import { codedFailure, type FailureRule } from "../../../agent/run/frames/error-frames.js";
import { opt } from "../../../opt.js";
import { isCodexModelInvalid, isCodexSafetyFlag } from "../codex-models.js";

// How a Codex turn's failures are coded once the turn ends on one: by what Codex typed, by its own words and every
// runtime's, and where it kept the reason to itself, by asking the endpoint that refused.

type ErrorFrame = Extract<AgentEvent, { kind: "error" }>;

// Codex's own words for a model it cannot use, read before the sentences every runtime shares (codedFailure), so the
// client reloads the catalog and drops the bad pin; and OpenAI's safety flag, held for a person rather than retried.
const CODEX_FAILURES: readonly FailureRule[] = [
    [isCodexModelInvalid, "codex-model-invalid"],
    [isCodexSafetyFlag, "safeguard-flagged"],
];

/** A failure Codex typed is already coded; only an untyped one is read by its sentence. */
export const codexFailure = (event: ErrorFrame): ErrorFrame => codedFailure(event, CODEX_FAILURES);

/**
 * A failure on another provider's endpoint that Codex gave no reason for, asked about where the route leaves its allowance
 * to the vendor (TurnAllowance): Codex drops the body, where Z.ai says the week is spent or the plan lacks the model. What
 * it says stands in for the failure only where it names a refusal no wait in the turn lifts.
 */
export const explainedFailure = async (event: ErrorFrame, request: Pick<AgentRequest<CodexCredential>, "credential" | "spec" | "signal">): Promise<ErrorFrame> => {
    const coded = codexFailure(event);
    const { credential, spec } = request;
    const reasoned = coded.code !== undefined && coded.code !== "provider-outage";
    if (reasoned || credential.kind !== "codex-endpoint" || credential.hosted === undefined || credential.allowance?.capacity !== undefined || spec.model === undefined) {
        return coded;
    }
    const endpoint = { baseUrl: `${credential.baseUrl}${credential.hosted.path}`, authToken: credential.authToken, model: spec.model };
    return (await askedRefusal(endpoint, { wire: "openai-responses", ...opt("signal", request.signal) })) ?? coded;
};
