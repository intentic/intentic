import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import { askRefusal, type ProbeOptions, probeRoutedEndpoint, type RoutedEndpoint } from "../../providers/routed-refusal.js";
import { modelUnavailableFrame, refusalBehindFailure } from "./error-frames.js";

// The frame for a refusal a loop kept the vendor's words of to itself: the endpoint is asked for them (routed-refusal.ts)
// and they are read where every failure's are (error-frames.ts).

type ErrorEvent = Extract<AgentEvent, { kind: "error" }>;

/** What the endpoint says of a refusal, coded, or undefined where it names nothing that outlasts the turn's own waits. */
export const askedRefusal = async (endpoint: RoutedEndpoint, options?: ProbeOptions): Promise<ErrorEvent | undefined> => {
    const said = await askRefusal(endpoint, options);
    return said === undefined ? undefined : refusalBehindFailure(said, endpoint.model);
};

/** The same of a refusal the Claude Code CLI is retrying: a 429 it does not quote, or a 5xx that is really the plan. */
export const retriedRefusal = async (endpoint: RoutedEndpoint, rateLimited: boolean): Promise<ErrorEvent | undefined> => {
    if (rateLimited) {
        return askedRefusal(endpoint);
    }
    const refusal = await probeRoutedEndpoint(endpoint);
    return refusal === undefined ? undefined : modelUnavailableFrame(endpoint.model, refusal);
};
