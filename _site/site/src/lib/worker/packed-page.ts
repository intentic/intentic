// Pages as the build packed them (@intentic/astro-integrations `packPages`): Brotli at its hardest beside each page, about a
// quarter smaller than what Cloudflare compresses in passing, which on a phone's connection is a round trip off the first
// paint. Only a page that goes out exactly as built can be sent this way; one the live document changes is rewritten, and
// so is every page to a client that does not read Brotli.
import type { LiveContent } from "../live";

/** Where the packed copy of the page at `pathname` stands. */
const packedPath = (pathname: string): string => `${pathname}index.html.br`;

// The edge rewrites `accept-encoding` on its way in; what the client itself sent is on `cf`.
const readsBrotli = (request: Request): boolean =>
    (request.cf?.clientAcceptEncoding ?? request.headers.get("accept-encoding") ?? "")
        .split(",")
        .some((entry) => /^\s*br\s*(?:;\s*q=(?!0(?:\.0*)?\s*$).+)?$/iu.test(entry));

const quiet = ({ notice, switches }: LiveContent): boolean => !notice.active && switches.download.enabled && switches.workspace.enabled;

/** Whether the live document would leave a page as it was built. An unread one never changes a page. */
export const standsAsBuilt = (live: LiveContent | undefined, built: LiveContent | undefined): boolean =>
    live === undefined || (quiet(live) && (built === undefined || quiet(built)));

/** Asks for the packed copy while the page itself is being looked up; undefined where none could be sent, or none is there. */
export async function packedPage(request: Request, url: URL, assets: { fetch: typeof fetch }): Promise<ReadableStream | undefined> {
    if (request.method !== "GET" || !url.pathname.endsWith("/") || url.pathname.startsWith("/demo/") || !readsBrotli(request)) {
        return undefined;
    }
    try {
        const packed = await assets.fetch(new Request(new URL(packedPath(url.pathname), url)));
        // A miss is the site's 404 page, which is a document and not a packed one.
        const found = packed.status === 200 && packed.headers.get("content-type")?.includes("text/html") !== true;
        return found ? (packed.body ?? undefined) : undefined;
    } catch (error) {
        console.warn(`packed page: ${url.pathname} could not be read (${String(error)}); the page goes out as the edge compresses it`);
        return undefined;
    }
}

/** The page's own headers for its packed bytes: neither its length nor its validator speaks for them, and with no validator
 *  a browser asks for the page itself every time, so a notice put up later is never hidden behind a "not modified". */
export function packedHeaders(page: Headers): Headers {
    const headers = new Headers(page);
    headers.delete("content-length");
    headers.delete("etag");
    headers.set("cache-control", "public, max-age=0, must-revalidate");
    headers.set("content-encoding", "br");
    headers.append("vary", "accept-encoding");
    return headers;
}
