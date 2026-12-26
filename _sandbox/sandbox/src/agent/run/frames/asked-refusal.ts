import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import { askRefusal, planLacksModel, type ProbeOptions, probeRoutedEndpoint, type RoutedEndpoint } from "../../providers/routed-refusal.js";
import { keyMissingFrame, modelUnavailableFrame, refusalBehindFailure } from "./error-frames.js";

// The frame for a refusal a loop kept the vendor's words of to itself: the endpoint is asked for them (routed-refusal.ts)
// and they are read where every failure's are (error-frames.ts).

type ErrorEvent = Extract<AgentEvent, { kind: "error" }>;

/** What the endpoint says of a refusal, coded, or undefined where it names nothing that outlasts the turn's own waits. */
export const askedRefusal = async (endpoint: RoutedEndpoint, options?: ProbeOptions): Promise<ErrorEvent | undefined> => {
    const said = await askRefusal(endpoint, options);
    return said === undefined ? undefined : refusalBehindFailure(said, endpoint.model);
};

export interface RetriedRequest {
    readonly status: number | undefined;
    readonly rateLimited: boolean;
}

/**
 * The same of a refusal the Claude Code CLI is retrying: a 429 it does not quote, a 5xx that is really the plan, or a 401
 * from a server that wants a key its card has none of. That last read as the model being off the plan, which sent its
 * owner to another model and hid theirs for a day (lab, 2026-12-26).
 */
export const retriedRefusal = async (endpoint: RoutedEndpoint, { status, rateLimited }: RetriedRequest, options?: ProbeOptions): Promise<ErrorEvent | undefined> => {
    if (rateLimited) {
        return askedRefusal(endpoint, options);
    }
    const refusal = await probeRoutedEndpoint(endpoint, options);
    if (refusal === undefined) {
        return undefined;
    }
    const unkeyed = endpoint.authToken.trim() === "" && (status === 401 || status === 403) && !planLacksModel(refusal);
    return unkeyed ? keyMissingFrame(refusal) : modelUnavailableFrame(endpoint.model, refusal);
};
