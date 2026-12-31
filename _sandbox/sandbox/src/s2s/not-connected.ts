import { EDGE_VERDICT_HEADER, edgeVerdictOf } from "@intentic/sandbox-contract/protocol/edge-verdict";

/**
 * What to say of an answer that is the relay's own, saying the sandbox asked for holds no connection to it: it is off or
 * asleep, and may come back. Undefined for every other answer, a bare 502 included, which only its status tells apart.
 */
export const notConnected = (response: Pick<Response, "headers">): string | undefined =>
    edgeVerdictOf(response.headers.get(EDGE_VERDICT_HEADER)) === "no-tunnel" ? "it is not connected right now" : undefined;
