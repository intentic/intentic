/* The static fetch path — where every page starts, and where most docs pages end. */
import { gunzipSync } from "node:zlib";
import { readCappedBytes } from "@intentic/base/capped-read";

export interface HttpPage {
    /** Where redirects landed — the base every relative link resolves against. */
    readonly finalUrl: string;
    readonly status: number;
    readonly contentType: string;
    readonly body: string;
    /** True when the byte cap cut the body short — the capsule must say so. */
    readonly truncated: boolean;
}

// A current-Chrome UA with webq named at the end: enough for the CDNs that 403 anything without a browser
// token, honest to anyone who reads their logs. The browser fallback presents real Chromium anyway.
const USER_AGENT = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 webq";

const MAX_BYTES = 10 * 1024 * 1024;
// What a compressed sitemap may unpack to: the sitemap format's own ceiling per file.
const MAX_UNZIPPED_BYTES = 50 * 1024 * 1024;

const get = async (url: string, timeoutMs: number) => {
    const response = await fetch(url, {
        redirect: "follow",
        signal: AbortSignal.timeout(timeoutMs),
        headers: {
            "user-agent": USER_AGENT,
            accept: "text/html,application/xhtml+xml,application/xml;q=0.9,text/plain;q=0.8,*/*;q=0.5",
            "accept-language": "en-US,en;q=0.9",
        },
    });
    const { bytes, truncated } = await readCappedBytes(response, MAX_BYTES, { timeoutMs });
    return { response, contentType: response.headers.get("content-type") ?? "", bytes, truncated };
};

export const httpFetch = async (url: string, timeoutMs: number): Promise<HttpPage> => {
    const { response, contentType, bytes, truncated } = await get(url, timeoutMs);
    return { finalUrl: response.url === "" ? url : response.url, status: response.status, contentType, body: decode(bytes, contentType), truncated };
};

// The text of a file a site may publish about itself (robots.txt, a sitemap), unpacked where what arrived is still gzip
// (`sitemap.xml.gz`); undefined for any answer but a 2xx, a missing one being an answer.
export const httpText = async (url: string, timeoutMs: number): Promise<string | undefined> => {
    try {
        const { response, contentType, bytes } = await get(url, timeoutMs);
        if (!response.ok) {
            return undefined;
        }
        const zipped = bytes[0] === 0x1f && bytes[1] === 0x8b;
        return decode(zipped ? gunzipSync(bytes, { maxOutputLength: MAX_UNZIPPED_BYTES }) : bytes, contentType);
    } catch {
        return undefined;
    }
};

const decode = (bytes: Uint8Array, contentType: string): string => {
    const headerCharset = /charset=["']?([\w-]+)/i.exec(contentType)?.[1];
    const sniffed = headerCharset ?? sniffMetaCharset(bytes);
    try {
        return new TextDecoder(sniffed ?? "utf8", { fatal: false }).decode(bytes);
    } catch {
        return new TextDecoder("utf-8", { fatal: false }).decode(bytes);
    }
};

// The <meta charset> lives in the first kilobytes by spec; sniff it from an ASCII-safe decode of the head.
const sniffMetaCharset = (bytes: Uint8Array): string | undefined => {
    const head = new TextDecoder("latin1").decode(bytes.slice(0, 4096));
    return (/<meta[^>]+charset=["']?([\w-]+)/i.exec(head) ?? /<\?xml[^>]+encoding=["']([\w-]+)/i.exec(head))?.[1];
};
