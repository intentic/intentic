import { errorMessage } from "@intentic/base/errors";

// What a post into a chat that failed says about the message. Whether it can have arrived decides what happens to it: the
// text of a live answer (post-or-keep.ts) and a delivery the daemon's outbox asked for (gateway.ts) are tried again only
// when it certainly did not.
// - `unsent`: it never went and may go later (no connection, a rate limit, a service that takes nothing now);
// - `unconfirmed`: it went and nothing said it arrived (a timeout, a connection cut mid-answer), so it may have been posted;
// - `failed`: the service answered that it failed the post, which may pass;
// - `refused`: the service will never take it.
export type PostFailure = "unsent" | "unconfirmed" | "failed" | "refused";

// Expose owner-facing refusal text while retaining other errors in logs. `failure` is what the connector itself knows of
// the message, where the error it caught could not say.
export class GatewayRefusal extends Error {
    readonly response: string;
    readonly failure: PostFailure | undefined;

    constructor(response: string, failure?: PostFailure, options?: ErrorOptions) {
        super(response, options);
        this.name = "GatewayRefusal";
        this.response = response;
        this.failure = failure;
    }
}

// A long text that failed after its first message landed (reply.ts's deliverChunked): trying the whole again posts the
// start twice, so it never counts as unsent. The cause is the failure itself.
export class PartlyPosted extends Error {
    constructor(cause: unknown) {
        super(errorMessage(cause), { cause });
        this.name = "PartlyPosted";
    }
}

// What an error a chat client throws may carry: a socket's code (Node's fetch puts that error under `cause`, Slack's
// client under `original`), or the service's HTTP status (Telegram's own error calls it `code`).
interface ClientError {
    readonly code?: unknown;
    readonly syscall?: unknown;
    readonly status?: unknown;
    readonly statusCode?: unknown;
    readonly original?: unknown;
}

const NEVER_WENT = new Set<unknown>(["ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN", "UND_ERR_CONNECT_TIMEOUT"]);
const CUT_SHORT = new Set<unknown>(["ECONNRESET", "EPIPE", "ETIMEDOUT", "UND_ERR_SOCKET", "UND_ERR_HEADERS_TIMEOUT", "UND_ERR_BODY_TIMEOUT"]);
const DEADLINES = new Set(["TimeoutError", "AbortError"]);

const failureOfStatus = (status: number): PostFailure | undefined => {
    if (status === 429 || status === 503) {
        return "unsent";
    }
    if (status === 408 || status === 504) {
        return "unconfirmed";
    }
    if (status >= 500) {
        return "failed";
    }
    return status >= 400 ? "refused" : undefined;
};

// What a failed post says of its message; undefined when nothing in the error does.
export const postFailureOf = (error: unknown): PostFailure | undefined => {
    if (!(error instanceof Error)) {
        return undefined;
    }
    if (error instanceof PartlyPosted) {
        return "failed";
    }
    if (error instanceof GatewayRefusal && error.failure !== undefined) {
        return error.failure;
    }
    // Every address of a host tried and none connected: the attempts say how, their sum only repeats a code.
    if (error instanceof AggregateError) {
        return postFailureOf(error.errors[0]);
    }
    const { code, syscall, status, statusCode, original } = error as Error & ClientError;
    if (NEVER_WENT.has(code) || syscall === "connect") {
        return "unsent";
    }
    if (CUT_SHORT.has(code) || DEADLINES.has(error.name)) {
        return "unconfirmed";
    }
    const answered = [status, statusCode, code].find((each) => typeof each === "number");
    return (answered === undefined ? undefined : failureOfStatus(answered)) ?? postFailureOf(error.cause ?? original);
};
