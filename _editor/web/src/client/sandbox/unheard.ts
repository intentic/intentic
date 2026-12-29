import { lastEdgeVerdict } from "./edgeVerdict";
import { SandboxTimeoutError } from "./sandboxAuthFetch";
import { SandboxHttpError } from "./sandboxHttpError";

// What the path to the daemon answers when the daemon never saw the request.
const GATEWAY_STATUSES: ReadonlySet<number> = new Set([502, 503]);

/** A refusal written on the way to the daemon, never by it, which the same call made again can get past: the edge's 502
 *  when it holds no tunnel for the sandbox or lost the request on one (`no-tunnel`, `dropped`), and netd's 502 when the
 *  daemon did not answer and 503 while the daemon restarts. Both write a plain-text sentence, so the refusal carries none
 *  of the words a daemon refusal always does (an oRPC handler's `message`, a route's `error`). Not the edge's
 *  `unknown-sandbox`, which no wait changes, and not a daemon's own 502: that is its answer. The verdict is the edge's
 *  last word on this sandbox (edgeVerdict.ts), noted as this very answer passed through. */
export const unheard = (answer: unknown, sandboxId: string | undefined): answer is SandboxHttpError =>
    answer instanceof SandboxHttpError &&
    GATEWAY_STATUSES.has(answer.status) &&
    answer.said.message === undefined &&
    answer.said.error === undefined &&
    lastEdgeVerdict(sandboxId) !== `unknown-sandbox`;

/** The same, and what a call fails with where nothing came back at all. The sandbox may have heard that one, so only what is
 *  as well asked twice is asked again on it. */
export const unanswered = (error: unknown, sandboxId: string | undefined): boolean =>
    unheard(error, sandboxId) || error instanceof TypeError || error instanceof SandboxTimeoutError;
