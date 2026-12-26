import { randomUUID } from "node:crypto";
import { z } from "zod";
import { WebUrlSchema, type BridgeItem } from "./records.js";
import { NostrEventSchema, parseNostr } from "./bridges/nostr.js";
import { politeGap, readBounded, TIMEOUT_MS } from "../net/public.js";

const BODY_LIMIT = 2 * 1024 * 1024;
export interface HttpRead { body: string; status: number; etag: string | null; lastModified: string | null }
export interface Validators { etag: string | null; lastModified: string | null }
export interface Transport {
    http(url: string, validators: Validators, signal: AbortSignal): Promise<HttpRead>;
    nostr(relay: string, author: string, signal: AbortSignal): Promise<BridgeItem[]>;
}
export const relayUrls = (value: string): string[] => {
    const urls = [...new Set(value.split(/[\s,]+/u).filter(Boolean))];
    if (!urls.length || urls.length > 8) {throw new Error("Set one to eight Nostr relays");}
    for (const address of urls) {
        const url = new URL(address);
        if (url.protocol !== "wss:" || url.username || url.password || url.hash) {throw new Error("Nostr relays must be wss:// URLs without credentials");}
    }
    return urls;
};
const requestHeaders = (validators: Validators): Headers => {
    const headers = new Headers({ accept: "application/feed+json, application/json, application/atom+xml, application/rss+xml, application/xml, text/xml", "user-agent": "intentic.network/1.0" });
    if (validators.etag) {headers.set("if-none-match", validators.etag);}
    if (validators.lastModified) {headers.set("if-modified-since", validators.lastModified);}
    return headers;
};

// Where a redirect points, checked like the first address; undefined when the answer is no redirect.
const redirectOf = async (response: Response, from: string): Promise<string | undefined> => {
    if (![301, 302, 303, 307, 308].includes(response.status)) {return undefined;}
    await response.body?.cancel();
    const location = response.headers.get("location");
    if (!location) {throw new Error("Redirect without Location");}
    return WebUrlSchema.parse(new URL(location, from).href);
};

const answerOf = async (response: Response): Promise<HttpRead> => {
    const metadata = { status: response.status, etag: response.headers.get("etag"), lastModified: response.headers.get("last-modified") };
    if (response.status === 304) { await response.body?.cancel(); return { ...metadata, body: "" }; }
    if (!response.ok) { await response.body?.cancel(); throw new Error(`Source returned HTTP ${response.status}`); }
    return { ...metadata, body: await readBounded(response, BODY_LIMIT) };
};

export const createTransport = (): Transport => {
    const polite = politeGap();
    return {
        async http(address, validators, parent) {
            const signal = AbortSignal.any([parent, AbortSignal.timeout(TIMEOUT_MS)]);
            let url = WebUrlSchema.parse(address);
            for (let redirects = 0; redirects <= 3; redirects++) {
                await polite(new URL(url).hostname, signal);
                const response = await fetch(url, { headers: requestHeaders(validators), redirect: "manual", signal });
                const next = await redirectOf(response, url);
                if (next === undefined) {return answerOf(response);}
                url = next;
            }
            throw new Error("Too many redirects");
        },
        async nostr(relay, author, parent) {
            relayUrls(relay);
            const signal = AbortSignal.any([parent, AbortSignal.timeout(TIMEOUT_MS)]);
            await polite(new URL(relay).hostname, signal);
            const events = await queryRelay(relay, { authors: [author], kinds: [1, 30023] }, signal);
            // Only this author's posts, one of each: a relay may answer anything.
            const posts = events.flatMap((event) => NostrEventSchema.safeParse(event).data ?? []).filter((event) => event.pubkey === author);
            return [...new Map(posts.map((event) => [event.id, parseNostr(event, relay)])).values()];
        },
    };
};

const FrameSchema = z.tuple([z.string()]).rest(z.json());
const RELAY_ITEMS_MAX = 100;
const RELAY_MESSAGES_MAX = 250;

// A NIP-01 filter, as far as a one-off read needs one.
export interface RelayFilter { readonly authors?: readonly string[]; readonly kinds?: readonly number[]; readonly ids?: readonly string[]; readonly limit?: number }
// Every event one relay holds for a filter, as its frames carried them (JSON, unparsed and unverified: the caller parses
// what it asked for), until EOSE. Bounded: frames, bytes, events and the deadline.
export const queryRelay = (relay: string, filter: RelayFilter, parent: AbortSignal): Promise<z.core.util.JSONType[]> => new Promise((resolve, reject) => {
    relayUrls(relay);
    const signal = AbortSignal.any([parent, AbortSignal.timeout(TIMEOUT_MS)]);
    signal.throwIfAborted();
    const socket = new WebSocket(relay);
    const subscription = randomUUID();
    const events: z.core.util.JSONType[] = [];
    const most = Math.min(filter.limit ?? RELAY_ITEMS_MAX, RELAY_ITEMS_MAX);
    let bytes = 0;
    let messages = 0;
    let ended = false;
    const finish = (error?: Error): void => {
        if (ended) {return;}
        ended = true;
        signal.removeEventListener("abort", abort);
        if (socket.readyState === WebSocket.OPEN) {socket.send(JSON.stringify(["CLOSE", subscription]));}
        socket.close();
        if (error) {reject(error);} else {resolve(events);}
    };
    const abort = () => finish(new Error("Relay read timed out or stopped"));
    const take = (text: string): void => {
        bytes += Buffer.byteLength(text);
        if (++messages > RELAY_MESSAGES_MAX || bytes > BODY_LIMIT) {throw new Error("Relay exceeded response limit");}
        const frame = FrameSchema.parse(JSON.parse(text));
        if (frame[1] !== subscription) {return;}
        if (frame[0] === "EOSE") { finish(); return; }
        if (frame[0] === "CLOSED") {throw new Error("Relay refused subscription");}
        if (frame[0] === "EVENT" && frame[2] !== undefined) {events.push(frame[2]);}
        if (events.length >= most) {finish();}
    };
    signal.addEventListener("abort", abort, { once: true });
    socket.addEventListener("open", () => socket.send(JSON.stringify(["REQ", subscription, { ...filter, limit: most }])));
    socket.addEventListener("error", () => finish(new Error("Relay connection failed")));
    socket.addEventListener("close", () => finish(new Error("Relay closed before EOSE")));
    socket.addEventListener("message", (message) => {
        try { take(z.string().parse(message.data)); }
        catch (error) { finish(error instanceof Error ? error : new Error("Invalid relay response")); }
    });
});
