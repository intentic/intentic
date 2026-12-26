import type { LookupAddress } from "node:dns";
import { lookup, Resolver } from "node:dns/promises";
import { request as httpRequest, type IncomingMessage, type RequestOptions } from "node:http";
import { request as httpsRequest } from "node:https";
import { BlockList, isIP, type LookupFunction } from "node:net";
import { setTimeout as delay } from "node:timers/promises";
import { TXT_MISSING_CODES, type TxtAnswer } from "@intentic/sandbox-contract/s2s";

/* ONLY PUBLIC HOSTS. Every address this extension reads that came out of network data (another sandbox's address, a
   witness or guide answer, a PDS endpoint in a DID document, a `did:web` host, a handle's or a NIP-05 domain's
   `.well-known`) is checked here: nothing fetches a loopback, private, link-local, carrier-grade NAT or other
   special-purpose address, a name without a dot, or one under a local suffix. The name is checked first, by every address
   it resolves to; then the connection itself is made only to an address its own lookup found public (`createPublicFetch`,
   as the daemon's OAuth fetch does), so a name that answers public to the first lookup and private to the connect (DNS
   rebinding) is refused at the connect. So a stranger's document cannot point this sandbox at its own network. The dev
   switch the s2s suites run with (`S2S_PRIVATE_HOSTS=1`) lifts it, and lets plain http through, for local tests. */

// The longest one read of another host may take.
export const TIMEOUT_MS = 15_000;

const LOCAL_SUFFIXES = [`.local`, `.internal`, `.lan`, `.home.arpa`, `.localhost`];
// The gap between two reads of one host.
const POLITE_GAP_MS = 1000;
// The longest a name lookup (an address, a TXT record) is waited for.
const DNS_TIMEOUT_MS = 5000;

const privateHostsAllowed = (): boolean => process.env[`S2S_PRIVATE_HOSTS`] === `1`;

// IANA special-purpose ranges (RFC 6890 and its updates) no public service answers from, as the daemon's OAuth fetch keeps
// them (_sandbox/sandbox/src/capabilities/mcp-oauth/oauth-fetch.ts; mirrored, since an extension imports nothing of the
// daemon's), with the IPv6 forms that carry an IPv4 address inside (NAT64, IPv4-compatible, 6to4, Teredo) refused whole.
const NOT_PUBLIC = new BlockList();
for (const [network, prefix] of [
    [`0.0.0.0`, 8],
    [`10.0.0.0`, 8],
    [`100.64.0.0`, 10],
    [`127.0.0.0`, 8],
    [`169.254.0.0`, 16],
    [`172.16.0.0`, 12],
    [`192.0.0.0`, 24],
    [`192.0.2.0`, 24],
    [`192.168.0.0`, 16],
    [`198.18.0.0`, 15],
    [`198.51.100.0`, 24],
    [`203.0.113.0`, 24],
    [`224.0.0.0`, 4],
    [`240.0.0.0`, 4],
] as const) {
    NOT_PUBLIC.addSubnet(network, prefix, `ipv4`);
}
for (const [network, prefix] of [
    [`::`, 96],
    [`64:ff9b::`, 96],
    [`64:ff9b:1::`, 48],
    [`100::`, 64],
    [`2001::`, 32],
    [`2001:db8::`, 32],
    [`2002::`, 16],
    [`fc00::`, 7],
    [`fe80::`, 10],
    [`fec0::`, 10],
    [`ff00::`, 8],
] as const) {
    NOT_PUBLIC.addSubnet(network, prefix, `ipv6`);
}

// An IPv4 address carried inside IPv6 as `::ffff:a.b.c.d` (or its hex form), as its IPv4 form.
const mappedIpv4 = (address: string): string | undefined => {
    const match = /^::ffff:(?:(\d+\.\d+\.\d+\.\d+)|([0-9a-f]{1,4}):([0-9a-f]{1,4}))$/iu.exec(address);
    if (match === null) {
        return undefined;
    }
    if (match[1] !== undefined) {
        return match[1];
    }
    const high = Number.parseInt(match[2] ?? `0`, 16);
    const low = Number.parseInt(match[3] ?? `0`, 16);
    return [high >> 8, high & 0xff, low >> 8, low & 0xff].join(`.`);
};

// Whether `address` is a public IP address; anything that is not an IP address is not.
const isPublicAddress = (address: string): boolean => {
    const bare = address.replace(/^\[(.*)\]$/u, `$1`).split(`%`)[0] ?? ``;
    const version = isIP(bare);
    if (version === 0) {
        return false;
    }
    const v4 = version === 6 ? mappedIpv4(bare.toLowerCase()) : bare;
    if (v4 !== undefined && isIP(v4) === 4) {
        return !NOT_PUBLIC.check(v4, `ipv4`);
    }
    return !NOT_PUBLIC.check(bare, `ipv6`);
};

// `work`, or a rejection once `signal` ends: a lookup the resolver cannot cancel is no longer waited for.
const within = <T>(work: () => Promise<T>, signal: AbortSignal): Promise<T> => {
    signal.throwIfAborted();
    return new Promise<T>((resolve, reject) => {
        const stop = (): void => reject(signal.reason instanceof Error ? signal.reason : new Error(`the lookup was stopped`));
        signal.addEventListener(`abort`, stop, { once: true });
        void work()
            .then(resolve, reject)
            .finally(() => signal.removeEventListener(`abort`, stop));
    });
};

const boundedBy = (signal: AbortSignal | undefined): AbortSignal => AbortSignal.any([...(signal === undefined ? [] : [signal]), AbortSignal.timeout(DNS_TIMEOUT_MS)]);

// Why a host may not be fetched, or undefined when it may: by its name, then by every address it resolves to.
export const hostProblem = async (host: string, signal?: AbortSignal): Promise<string | undefined> => {
    if (privateHostsAllowed()) {
        return undefined;
    }
    const name = host.replace(/:\d+$/u, ``).toLowerCase();
    if (isIP(name) !== 0) {
        return isPublicAddress(name) ? undefined : `${host} is a private address`;
    }
    if (!name.includes(`.`) || name === `localhost` || LOCAL_SUFFIXES.some((suffix) => name.endsWith(suffix))) {
        return `${host} is not a public host`;
    }
    const addresses = await within(() => lookup(name, { all: true, verbatim: true }), boundedBy(signal));
    return addresses.every((entry) => isPublicAddress(entry.address)) ? undefined : `${host} resolves to a private address`;
};

// A name's TXT records, told apart from a name that has none and a lookup that failed (or ran past its time).
export const txtOf = async (name: string, signal?: AbortSignal): Promise<TxtAnswer> => {
    if (signal?.aborted === true) {
        return { kind: `failed`, error: `the lookup was stopped` };
    }
    const resolver = new Resolver({ timeout: DNS_TIMEOUT_MS, tries: 2 });
    const cancel = (): void => resolver.cancel();
    signal?.addEventListener(`abort`, cancel, { once: true });
    try {
        return { kind: `records`, records: await resolver.resolveTxt(name) };
    } catch (error) {
        const code = error instanceof Error && `code` in error ? String(error.code) : ``;
        return TXT_MISSING_CODES.includes(code) ? { kind: `missing` } : { kind: `failed`, error: error instanceof Error ? error.message : `lookup failed` };
    } finally {
        signal?.removeEventListener(`abort`, cancel);
    }
};

// Every address a name resolves to; a suite hands in its own.
export type AddressResolver = (hostname: string) => Promise<readonly LookupAddress[]>;
const systemResolver: AddressResolver = (hostname) => lookup(hostname, { all: true, verbatim: true });

// A socket's own name lookup, refusing a name any of whose addresses is not public: what the connection is made to is
// what was checked, whatever the name answered a moment before.
export const publicLookup =
    (resolve: AddressResolver): LookupFunction =>
    (hostname, options, callback) => {
        resolve(hostname).then(
            (found) => {
                const addresses = found.filter((entry) => options.family === undefined || options.family === 0 || entry.family === options.family);
                if (addresses.length === 0 || (!privateHostsAllowed() && !addresses.every((entry) => isPublicAddress(entry.address)))) {
                    callback(Object.assign(new Error(`${hostname} resolves to an address that is not public`), { code: `EADDRNOTPUBLIC` }), ``, 4);
                    return;
                }
                if (options.all === true) {
                    callback(null, [...addresses]);
                    return;
                }
                const [first] = addresses;
                callback(null, first?.address ?? ``, first?.family ?? 4);
            },
            (error: NodeJS.ErrnoException) => callback(error, ``, 4),
        );
    };

const NO_BODY = new Set([204, 205, 304]);

const headersOf = (message: IncomingMessage): Headers => {
    const headers = new Headers();
    for (const [name, value] of Object.entries(message.headers)) {
        for (const one of [value ?? []].flat()) {
            headers.append(name, one);
        }
    }
    return headers;
};

// The answer's body as a web stream, paused while nobody reads it, and torn down when the reader stops.
const streamOf = (message: IncomingMessage): ReadableStream<Uint8Array> =>
    new ReadableStream<Uint8Array>({
        start(controller) {
            message.on(`data`, (chunk: Buffer) => {
                controller.enqueue(new Uint8Array(chunk));
                if ((controller.desiredSize ?? 0) <= 0) {
                    message.pause();
                }
            });
            message.on(`end`, () => controller.close());
            message.on(`error`, (error) => controller.error(error));
        },
        pull() {
            message.resume();
        },
        cancel() {
            message.destroy();
        },
    });

// What reads the network: the public-only transport below, or a test's fake.
export type Fetcher = (url: string, init: RequestInit) => Promise<Response>;

// Node's own http client, connecting only to public addresses: an IP literal is checked here, a name in the socket's
// lookup. Redirects are not followed (the caller sees the 3xx); the body is asked for unencoded, so the bytes counted are
// the bytes read.
export const createPublicFetch =
    (resolve: AddressResolver = systemResolver): Fetcher =>
    async (address, init) => {
        const url = new URL(address);
        const literal = url.hostname.replace(/^\[(.*)\]$/u, `$1`);
        if (isIP(literal) !== 0 && !privateHostsAllowed() && !isPublicAddress(literal)) {
            throw new Error(`${url.host} is a private address`);
        }
        const body = init.body === undefined || init.body === null ? undefined : Buffer.from(await new Response(init.body).arrayBuffer());
        const headers = new Headers(init.headers);
        headers.set(`accept-encoding`, `identity`);
        const options: RequestOptions = { method: init.method ?? `GET`, headers: Object.fromEntries(headers), lookup: publicLookup(resolve) };
        if (init.signal !== undefined && init.signal !== null) {
            options.signal = init.signal;
        }
        return await new Promise<Response>((resolveResponse, reject) => {
            const request = (url.protocol === `https:` ? httpsRequest : httpRequest)(url, options, (message) => {
                const status = message.statusCode ?? 502;
                if (NO_BODY.has(status)) {
                    message.resume();
                }
                resolveResponse(new Response(NO_BODY.has(status) ? null : streamOf(message), { status, statusText: message.statusMessage ?? ``, headers: headersOf(message) }));
            });
            request.on(`error`, reject);
            request.end(body);
        });
    };

// A body past the reader's limit: told apart from a network failure, since a server that sends too much has answered.
export class ResponseTooLarge extends Error {
    constructor() {
        super(`Response exceeds size limit`);
    }
}

// A response body as bytes, refused past `limit` whether or not the server announced its length.
const readBoundedBytes = async (response: Response, limit: number): Promise<Uint8Array> => {
    if (Number(response.headers.get(`content-length`)) > limit) {
        await response.body?.cancel();
        throw new ResponseTooLarge();
    }
    const reader = response.body?.getReader();
    if (!reader) {
        return new Uint8Array();
    }
    const chunks: Uint8Array[] = [];
    let size = 0;
    try {
        for (;;) {
            const { done, value } = await reader.read();
            if (done) {
                break;
            }
            size += value.byteLength;
            if (size > limit) {
                throw new ResponseTooLarge();
            }
            chunks.push(value);
        }
    } finally {
        await reader.cancel();
        reader.releaseLock();
    }
    return new Uint8Array(Buffer.concat(chunks));
};

// The same as text.
export const readBounded = async (response: Response, limit: number): Promise<string> => Buffer.from(await readBoundedBytes(response, limit)).toString(`utf8`);

// Holds each read of a host until the gap since the last one has passed, or the read is stopped.
export const politeGap = (gapMs = POLITE_GAP_MS) => {
    const nextHost = new Map<string, number>();
    return async (host: string, signal: AbortSignal): Promise<void> => {
        const now = Date.now();
        const next = Math.max(now, nextHost.get(host) ?? 0);
        nextHost.set(host, next + gapMs);
        if (nextHost.size > 1024) {
            for (const [key, time] of nextHost) {
                if (time < now) {
                    nextHost.delete(key);
                }
            }
        }
        if (next > now) {
            await delay(next - now, undefined, { signal });
        }
        signal.throwIfAborted();
    };
};

export interface GuardedRequest {
    // The media types asked for (`application/json`, `application/vnd.ipld.car`).
    readonly accept: string;
    // The most bytes read before the answer is refused.
    readonly limit: number;
    readonly signal?: AbortSignal | undefined;
}
export interface GuardedAnswer {
    // Any status is an answer (a 404 says the name has none); the caller reads it.
    readonly status: number;
    readonly contentType: string;
    readonly bytes: Uint8Array;
}
// GET one URL derived from network data: https to a public host, no redirect followed, bounded in time and size.
export type GuardedGet = (url: string, request: GuardedRequest) => Promise<GuardedAnswer>;

export interface GuardOptions {
    readonly fetcher?: Fetcher;
    // Why a host may not be read (hostProblem); a test hands in its own so no name is looked up.
    readonly hostCheck?: (host: string, signal?: AbortSignal) => Promise<string | undefined>;
    readonly gapMs?: number;
}

export const createGuardedGet = ({ fetcher = createPublicFetch(), hostCheck = hostProblem, gapMs }: GuardOptions = {}): GuardedGet => {
    const polite = politeGap(gapMs);
    return async (address, { accept, limit, signal }) => {
        const url = new URL(address);
        if (url.protocol !== `https:` && !(privateHostsAllowed() && url.protocol === `http:`)) {
            throw new Error(`${url.protocol} addresses are not read; only https`);
        }
        if (url.username !== `` || url.password !== ``) {
            throw new Error(`addresses with credentials are not read`);
        }
        const bounded = AbortSignal.any([...(signal === undefined ? [] : [signal]), AbortSignal.timeout(TIMEOUT_MS)]);
        const problem = await hostCheck(url.host, bounded);
        if (problem !== undefined) {
            throw new Error(problem);
        }
        await polite(url.hostname, bounded);
        // NIP-05 forbids following a redirect, and a redirect is where a public name would hand the read to a private one;
        // the public transport follows none, and a fake is told the same.
        const response = await fetcher(url.href, { headers: { accept, "user-agent": `intentic.network/1.0` }, redirect: `error`, signal: bounded });
        const bytes = await readBoundedBytes(response, limit);
        return { status: response.status, contentType: response.headers.get(`content-type`) ?? ``, bytes };
    };
};
