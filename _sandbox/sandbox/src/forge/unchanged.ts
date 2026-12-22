import { BoundedMap } from "@intentic/base/held";
import type { FetchFn } from "./http.js";

// A FORGE'S LIST READ ONLY WHEN IT MOVED (2026-12-22). The board's sweep and the poller ask for a repository's runs
// again about every minute, and nearly always get the list they had. GitHub names an answer with an ETag and says 304,
// with no body, to a reader who sends it back: fifteen runs are 495 KB of JSON (52 KB on the wire) in 0.7 s against
// nothing in 0.1 s, measured on a public repository, and a 304 to a signed request is not counted against the token's
// limit. What is kept is what the caller made of the answer, not the answer. Kept per transport, as the job lists are
// (job-lists.ts), and still asked every time, so no reader gets anything older than it did.

// One entry a repository and page size: more repositories than a workspace maps.
const LISTS_KEPT = 200;

interface Kept<T> {
    readonly etag: string;
    readonly value: T;
}

export interface UnchangedReads<T> {
    /** `url` as the forge has it now. `key` names whose reading `read` makes of the answer: the token, and what it is for. */
    readonly get: (
        fetchFn: FetchFn,
        ask: { readonly key: string; readonly url: string; readonly headers: Record<string, string> },
        read: (response: Response) => Promise<T>,
    ) => Promise<T>;
}

export const unchangedReads = <T>(): UnchangedReads<T> => {
    const byTransport = new WeakMap<FetchFn, BoundedMap<string, Kept<T>>>();
    return {
        get: async (fetchFn, { key, url, headers }, read) => {
            const kept = byTransport.get(fetchFn) ?? new BoundedMap<string, Kept<T>>(LISTS_KEPT);
            byTransport.set(fetchFn, kept);
            const name = `${key}\n${url}`;
            const held = kept.get(name);
            const response = await fetchFn(url, { headers: held === undefined ? headers : { ...headers, "If-None-Match": held.etag } });
            if (held !== undefined && response.status === 304) {
                // Written again so the bound drops the list nobody asks for any more, not this one.
                kept.set(name, held);
                return held.value;
            }
            const value = await read(response);
            const etag = response.headers.get("etag");
            if (etag === null) {
                kept.delete(name);
            } else {
                kept.set(name, { etag, value });
            }
            return value;
        },
    };
};
