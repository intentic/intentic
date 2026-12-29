import { createHash, createPublicKey, generateKeyPairSync, verify, type webcrypto } from "node:crypto";
import { obtainCertificate } from "./acme.js";
import type { TxtLookup } from "./authoritative-dns.js";

// In-process fake CA exercising ACME's real failure modes: nonce rotation, jwk-then-kid, POST-as-GET vs `{}`, and the
// digest. Verifies signatures with the account's public key, proving real ES256/P1363, not node's DER default.

const PEM = "-----BEGIN CERTIFICATE-----\nleaf\n-----END CERTIFICATE-----\n-----BEGIN CERTIFICATE-----\nissuer\n-----END CERTIFICATE-----\n";
const TOKEN = "challenge-token";
const HOST = "0f310c3c4db4.local.intentic.dev";

interface Seen {
    readonly url: string;
    readonly header: Record<string, unknown>;
    readonly payload: string;
}

// Walks an order from new-account to certificate; `authzStatus` drives the validation outcome, `nonceFailures` makes
// the first N posts answer badNonce (or `refusal`, a 400 problem document of another type).
const fakeCa = (opts: { authzStatus?: () => string; nonceFailures?: number; refusal?: { readonly type: string; readonly detail: string } } = {}) => {
    const seen: Seen[] = [];
    const issuedNonces = new Set<string>();
    const spent = new Set<string>();
    let counter = 0;
    let challengeAnswered = false;
    let remainingNonceFailures = opts.nonceFailures ?? 0;

    const mintNonce = (): string => {
        const value = `nonce-${(counter += 1)}`;
        issuedNonces.add(value);
        return value;
    };
    const respond = (body: unknown, init: { status?: number; location?: string } = {}): Response =>
        new Response(typeof body === "string" ? body : JSON.stringify(body), {
            status: init.status ?? 200,
            headers: {
                "replay-nonce": mintNonce(),
                ...(init.location === undefined ? {} : { location: init.location }),
                "content-type": typeof body === "string" ? "application/pem-certificate-chain" : "application/json",
            },
        });

    const fetchImpl = (async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
        const url = String(input);
        if (url.endsWith("/directory")) {
            return respond({ newNonce: "https://ca.test/nonce", newAccount: "https://ca.test/new-account", newOrder: "https://ca.test/new-order" });
        }
        if (init?.method === "HEAD") {
            return respond({});
        }
        // Every POST is a JWS: verified the way a real CA would, and recorded.
        const jws = JSON.parse(String(init?.body)) as { protected: string; payload: string; signature: string };
        const header = JSON.parse(Buffer.from(jws.protected, "base64url").toString()) as Record<string, unknown>;
        const key = createPublicKey({ key: (header["jwk"] ?? accountPublicJwk) as webcrypto.JsonWebKey, format: "jwk" });
        const signed = Buffer.from(`${jws.protected}.${jws.payload}`, "ascii");
        expect(verify("sha256", signed, { key, dsaEncoding: "ieee-p1363" }, Buffer.from(jws.signature, "base64url")), `bad signature on ${url}`).toBe(true);
        // A nonce is single-use, and the URL is bound into the header so a request can't be replayed elsewhere.
        expect(issuedNonces.has(header["nonce"] as string), `unknown nonce on ${url}`).toBe(true);
        expect(spent.has(header["nonce"] as string), `replayed nonce on ${url}`).toBe(false);
        spent.add(header["nonce"] as string);
        expect(header["url"]).toBe(url);
        seen.push({ url, header, payload: Buffer.from(jws.payload, "base64url").toString() });

        if (remainingNonceFailures > 0) {
            remainingNonceFailures -= 1;
            return respond(opts.refusal ?? { type: "urn:ietf:params:acme:error:badNonce", detail: "stale" }, { status: 400 });
        }
        if (url.endsWith("/new-account")) {
            return respond({ status: "valid" }, { status: 201, location: "https://ca.test/account/1" });
        }
        if (url.endsWith("/new-order")) {
            return respond(
                { status: "pending", authorizations: ["https://ca.test/authz/1"], finalize: "https://ca.test/finalize" },
                { status: 201, location: "https://ca.test/order/1" },
            );
        }
        if (url.endsWith("/authz/1")) {
            const status = challengeAnswered ? (opts.authzStatus?.() ?? "valid") : "pending";
            return respond({
                status,
                identifier: { type: "dns", value: HOST },
                challenges: [
                    { type: "http-01", url: "https://ca.test/challenge/http", token: "ignored" },
                    {
                        type: "dns-01",
                        url: "https://ca.test/challenge/dns",
                        token: TOKEN,
                        ...(status === "invalid" ? { error: { detail: "no TXT record found" } } : {}),
                    },
                ],
            });
        }
        if (url.endsWith("/challenge/dns")) {
            challengeAnswered = true;
            return respond({ status: "processing" });
        }
        if (url.endsWith("/finalize")) {
            return respond({ status: "valid", certificate: "https://ca.test/cert/1" });
        }
        if (url.endsWith("/cert/1")) {
            return respond(PEM);
        }
        return respond({ detail: `unexpected ${url}` }, { status: 404 });
    }) as unknown as typeof fetch;

    return { fetchImpl, seen };
};

const accountKey = generateKeyPairSync("ec", { namedCurve: "P-256" }).privateKey;
const certificateKey = generateKeyPairSync("ec", { namedCurve: "P-256" }).privateKey;
// Public half: what a CA has, and the only thing that can verify a signature.
const accountPublicJwk = createPublicKey(accountKey).export({ format: "jwk" });

// Stands in for the zone: a record is visible the moment it's written unless a test overrides `resolveTxt`. The clock
// is virtual, so a poll can reach its deadline without the test spending real time.
const run = async (
    ca: ReturnType<typeof fakeCa>,
    hooks: {
        publish?: (recordName: string, value: string) => Promise<void>;
        remove?: (recordName: string) => Promise<void>;
        resolveTxt?: (recordName: string) => Promise<TxtLookup>;
        confirmChallenge?: (recordName: string, value: string) => Promise<boolean>;
        warn?: (message: string) => void;
        // Every wait the order asked for, in order.
        waits?: number[];
    } = {},
) => {
    const zone = new Map<string, string>();
    let clock = 0;
    const options: Parameters<typeof obtainCertificate>[0] = {
        directoryUrl: "https://ca.test/directory",
        accountKey,
        certificateKey,
        hostnames: [HOST],
        publishChallenge: async (recordName, value) => {
            zone.set(recordName, value);
            await hooks.publish?.(recordName, value);
        },
        removeChallenge: hooks.remove ?? (async () => undefined),
        resolveTxt: hooks.resolveTxt ?? (async (recordName) => ({ values: zone.has(recordName) ? [zone.get(recordName)!] : [], reached: "all" })),
        warn: hooks.warn ?? (() => undefined),
        fetchImpl: ca.fetchImpl,
        wait: async (ms) => {
            hooks.waits?.push(ms);
            clock += ms;
        },
        now: () => clock,
    };
    // Left out rather than stubbed when a test gives none: the order must behave exactly as it did before the option.
    return obtainCertificate(hooks.confirmChallenge === undefined ? options : { ...options, confirmChallenge: hooks.confirmChallenge });
};

const challengeAnswered = (ca: ReturnType<typeof fakeCa>): boolean => ca.seen.some((request) => request.url.endsWith("/challenge/dns"));
const unreachable = async (): Promise<TxtLookup> => ({ values: [], reached: "none" });
const UNPUBLISHED = `timed out waiting for publication of _acme-challenge.${HOST}`;

it("walks an order to a certificate: jwk until the account exists, then kid, reads as POST-as-GET, {} when ready", async () => {
    const publish = jest.fn(async () => undefined);
    const ca = fakeCa();
    expect(await run(ca, { publish })).toEqual({ certificate: PEM });

    // TXT value is sha256 of `<token>.<thumbprint>`, base64url, not the key authorization itself. The thumbprint is
    // RFC 7638's, spelled out: the required members in lexicographic order, no whitespace.
    const { crv, kty, x, y } = accountPublicJwk;
    const thumbprint = createHash("sha256").update(`{"crv":"${crv}","kty":"${kty}","x":"${x}","y":"${y}"}`).digest("base64url");
    const expected = createHash("sha256").update(`${TOKEN}.${thumbprint}`).digest("base64url");
    expect(publish).toHaveBeenCalledWith(`_acme-challenge.${HOST}`, expected);

    const [first, ...rest] = ca.seen;
    // A jwk header carrying `d` would hand the CA our private key.
    expect(first?.header).toMatchObject({ jwk: { crv, kty, x, y } });
    expect(first?.header["jwk"]).not.toHaveProperty("d");
    expect(first?.header).not.toHaveProperty("kid");
    expect(rest.every(({ header }) => header["kid"] === "https://ca.test/account/1" && header["jwk"] === undefined)).toBe(true);

    // An empty payload is a read; posting `{}` to an authorization instead gets a real CA's 400.
    const payloadOf = (path: string): string | undefined => ca.seen.find((request) => request.url.endsWith(path))?.payload;
    expect([payloadOf("/authz/1"), payloadOf("/challenge/dns"), payloadOf("/cert/1")]).toEqual(["", "{}", ""]);
    expect(JSON.parse(payloadOf("/finalize") ?? "").csr).toMatch(/^[A-Za-z0-9_-]+$/);
});

it("retries a stale nonce with the fresh one, but not for ever, and no other refusal at all", async () => {
    const once = fakeCa({ nonceFailures: 1 });
    expect(await run(once)).toEqual({ certificate: PEM });

    const always = fakeCa({ nonceFailures: Infinity });
    await expect(run(always)).rejects.toThrow("ACME account registration failed: stale");
    expect(always.seen).toHaveLength(5);

    const other = fakeCa({ nonceFailures: 1, refusal: { type: "urn:ietf:params:acme:error:malformed", detail: "so no badNonce check was made" } });
    await expect(run(other)).rejects.toThrow("ACME account registration failed: so no badNonce check was made");
    expect(other.seen).toHaveLength(1);
});

it("fails with the CA's own reason when validation is refused, and still removes the record", async () => {
    const remove = jest.fn(async () => undefined);
    await expect(run(fakeCa({ authzStatus: () => "invalid" }), { remove })).rejects.toThrow(/no TXT record found/);
    expect(remove).toHaveBeenCalledWith(`_acme-challenge.${HOST}`);
});

it("never lets a failed cleanup spoil an issued certificate", async () => {
    const remove = (): Promise<void> => Promise.reject(new Error("zone unreachable"));
    expect(await run(fakeCa(), { remove })).toEqual({ certificate: PEM });
});

it("waits out the gap between the zone accepting the record and serving it, asking nobody else", async () => {
    let value: string | undefined;
    let lookups = 0;
    const resolveTxt = async (): Promise<TxtLookup> => ({ values: ++lookups > 2 && value !== undefined ? [value] : [], reached: "all" });
    const confirmChallenge = jest.fn(async () => true);
    const publish = async (_recordName: string, published: string): Promise<void> => void (value = published);
    expect(await run(fakeCa(), { publish, resolveTxt, confirmChallenge })).toEqual({ certificate: PEM });
    expect(lookups).toBe(3);
    expect(confirmChallenge).not.toHaveBeenCalled();
});

// A host whose network blocks direct DNS never sees the zone's nameservers; the provider's read-back stands in for them.
it("takes the provider's word for a zone this host cannot see, but tells the CA only after a settle delay", async () => {
    const ca = fakeCa();
    const waits: number[] = [];
    const warn = jest.fn();
    let published: string | undefined;
    let waitedBeforeTheCaLooked: number | undefined;
    // SAFETY: a fetch that only ever takes a URL and init, the two the order passes; the fake CA reads nothing else.
    const watched = (async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
        if (String(input).endsWith("/challenge/dns")) {
            waitedBeforeTheCaLooked = waits.at(-1);
        }
        return ca.fetchImpl(input, init);
    }) as typeof fetch;
    const result = await run(
        { ...ca, fetchImpl: watched },
        {
            publish: async (_recordName, value) => void (published = value),
            resolveTxt: unreachable,
            confirmChallenge: async (_recordName, value) => value === published,
            warn,
            waits,
        },
    );
    expect(result).toEqual({ certificate: PEM });
    expect(waitedBeforeTheCaLooked).toBe(30_000);
    // The warning names which way DNS failed, so an operator can tell a blocked network from a slow zone.
    expect(warn).toHaveBeenCalledWith(expect.stringMatching(/none of the zone's nameservers answered this host/));
});

it.each([
    ["has nobody to ask", undefined],
    ["is told no", async () => false],
    ["cannot ask the provider", () => Promise.reject(new Error("zone API unreachable"))],
])("never tells the CA to look at a record the zone does not serve when it %s", async (_why, confirmChallenge) => {
    const ca = fakeCa();
    await expect(run(ca, { resolveTxt: unreachable, ...(confirmChallenge === undefined ? {} : { confirmChallenge }) })).rejects.toThrow(UNPUBLISHED);
    expect(challengeAnswered(ca)).toBe(false);
});

it("re-sends a request that never reached the CA, and gives up on a transport that never comes back", async () => {
    const refused = new TypeError("fetch failed");
    const failing = (failures: number) => {
        const ca = fakeCa();
        // SAFETY: as above
        const fetchImpl = (async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
            if (failures > 0) {
                failures -= 1;
                throw refused;
            }
            return ca.fetchImpl(input, init);
        }) as typeof fetch;
        return run({ ...ca, fetchImpl });
    };
    expect(await failing(2)).toEqual({ certificate: PEM });
    await expect(failing(3)).rejects.toBe(refused);
});
