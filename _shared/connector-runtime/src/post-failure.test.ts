import { GatewayRefusal, type PostFailure, postFailureOf } from "./post-failure.js";

// What a failed post says about the message: whether it can have arrived decides whether it may be sent again.

const coded = (code: string, over: object = {}): Error => Object.assign(new Error(code), { code, ...over });
// How Node's fetch reports a failure: the reason is the cause.
const fetchFailed = (cause: Error): Error => new TypeError("fetch failed", { cause });

test.each<[string, unknown, PostFailure | undefined]>([
    ["a refused connection", fetchFailed(coded("ECONNREFUSED")), "unsent"],
    ["a name that does not resolve", fetchFailed(coded("ENOTFOUND")), "unsent"],
    ["a connect that timed out", fetchFailed(coded("UND_ERR_CONNECT_TIMEOUT")), "unsent"],
    ["a network that is gone", fetchFailed(coded("ENETUNREACH", { syscall: "connect" })), "unsent"],
    ["every address of a host timing out", fetchFailed(Object.assign(new AggregateError([coded("ETIMEDOUT", { syscall: "connect" })]), { code: "ETIMEDOUT" })), "unsent"],
    ["Slack's client wrapping one", coded("slack_webapi_request_error", { original: coded("ECONNREFUSED") }), "unsent"],
    ["a rate limit", Object.assign(new Error("later"), { code: 429 }), "unsent"],
    ["a service that takes nothing now", Object.assign(new Error("later"), { status: 503 }), "unsent"],
    ["a connection cut after the request went", fetchFailed(coded("ECONNRESET")), "unconfirmed"],
    ["an answer that never came", fetchFailed(coded("UND_ERR_HEADERS_TIMEOUT")), "unconfirmed"],
    ["a deadline", new DOMException("timed out", "TimeoutError"), "unconfirmed"],
    ["a proxy that waited in vain", Object.assign(new Error("gateway timeout"), { status: 504 }), "unconfirmed"],
    ["a server's own failure", Object.assign(new Error("oops"), { status: 500 }), "failed"],
    ["a refusal", Object.assign(new Error("forbidden"), { status: 403, code: 50013 }), "refused"],
    ["a connector that knows", new GatewayRefusal("not connected", "unsent"), "unsent"],
    ["a connector's refusal that does not say", new GatewayRefusal("no such chat"), undefined],
    ["anything else", new Error("no idea"), undefined],
    ["a thrown string", "no idea", undefined],
])("%s", (_what, error, failure) => {
    expect(postFailureOf(error)).toBe(failure);
});
