import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { Readable } from "node:stream";

// A fetch that waits as long as its signal does. Node's own gives up on an answer whose headers have not come in five
// minutes, and on a body silent as long (undici's headersTimeout and bodyTimeout), and takes no other limit without a copy
// of undici to configure. For a request that may rightly take longer and carries a deadline of its own
// (capabilities/mcp-oauth/mcp-remote.ts). Unlike nodeRequest (system/tls/node-request.ts) the body streams.

// These carry no body, and Response refuses one.
const BODILESS: ReadonlySet<number> = new Set([204, 205, 304]);

const headersOf = (raw: readonly string[]): Headers => {
    const headers = new Headers();
    for (let at = 0; at + 1 < raw.length; at += 2) {
        headers.append(raw[at] ?? "", raw[at + 1] ?? "");
    }
    return headers;
};

/** One request, its answer's body streamed. Follows no redirect, and asks for the body unencoded, since it decodes none. */
export const patientFetch = (
    url: string,
    {
        method,
        headers,
        body,
        signal,
    }: { readonly method: string; readonly headers: Headers; readonly body: Uint8Array | null; readonly signal: AbortSignal },
): Promise<Response> =>
    new Promise((resolve, reject) => {
        const target = new URL(url);
        const send = target.protocol === "http:" ? httpRequest : httpsRequest;
        const asked = send(target, { method, headers: { ...Object.fromEntries(headers), "accept-encoding": "identity" }, signal }, (answer) => {
            const status = answer.statusCode ?? 502;
            const bodiless = BODILESS.has(status);
            if (bodiless) {
                answer.resume();
            }
            // SAFETY: node:stream/web's ReadableStream is the global one at run time; only their declarations differ.
            const stream = bodiless ? null : (Readable.toWeb(answer) as unknown as ReadableStream<Uint8Array>);
            resolve(new Response(stream, { status, headers: headersOf(answer.rawHeaders) }));
        });
        asked.on("error", reject);
        asked.end(body ?? undefined);
    });
