import type { JsonValue } from "@intentic/base/json";
import { parseJsonOr } from "@intentic/base/json";
import type { AnswerWatch } from "./drift/answer-vocabulary.js";
import { opt } from "../opt.js";
import { readFailure } from "./payload.js";

// One upstream call made with a routed credential, through the translator's Management API `api-call`: a
// credential-scoped HTTP proxy that substitutes the auth file's access token server-side (`$TOKEN$` in a header), so
// the token never leaves the translator. Every reader of a routed account's standing asks through it.

interface ApiCallResult {
    readonly status_code?: number;
    readonly body?: string;
}

// A proxied call's answer, or why there is none: the upstream's own refusal where it gave one. Kept rather than folded
// into `undefined`, since a read that fails the same way on every sweep is a number that silently stops moving.
export type ApiAnswer = { readonly payload: JsonValue } | { readonly failure: string };
const NOT_JSON = Symbol("not JSON");

export const apiCall = async (params: {
    readonly fetchFn: typeof fetch;
    readonly managementUrl: string;
    readonly managementToken: string;
    readonly authIndex: string;
    readonly url: string;
    readonly method: "GET" | "POST";
    readonly header: Record<string, string>;
    readonly data?: string;
    readonly signal: AbortSignal;
    // What this answer is filed under for the answer watch (drift/answer-vocabulary.ts), e.g. `kimi:usages`.
    readonly endpoint: string;
    readonly watch?: AnswerWatch | undefined;
}): Promise<ApiAnswer> => {
    const response = await params.fetchFn(`${params.managementUrl}/requests/api-call`, {
        method: "POST",
        headers: { authorization: `Bearer ${params.managementToken}`, "content-type": "application/json" },
        body: JSON.stringify({
            auth_index: params.authIndex,
            method: params.method,
            url: params.url,
            header: params.header,
            ...opt("data", params.data),
        }),
        signal: params.signal,
    });
    if (!response.ok) {
        return { failure: `the translator refused the call (HTTP ${String(response.status)})` };
    }
    // SAFETY: the translator's `api-call` answers this envelope; every field is optional and read defensively below.
    const result = (await response.json()) as ApiCallResult;
    const status = result.status_code ?? 0;
    if (status < 200 || status >= 300 || result.body === undefined) {
        return { failure: readFailure(status, result.body) };
    }
    const payload = parseJsonOr(result.body, NOT_JSON);
    if (payload === NOT_JSON) {
        return { failure: "the provider answered something that is not JSON" };
    }
    params.watch?.observe(params.endpoint, payload);
    return { payload };
};
