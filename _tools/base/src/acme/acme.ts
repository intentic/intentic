import { createHash, type KeyObject, sign } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { pollUntil } from "../async.js";
import { parseJsonOr } from "../json.js";
import { resolveTxtAuthoritatively, type TxtLookup } from "./authoritative-dns.js";
import { base64Url, buildCsr } from "./csr.js";

export { lookUpName, type NameLookup, resolveTxtAuthoritatively, zoneOf } from "./authoritative-dns.js";

// ACME client (RFC 8555), DNS-01 only, which is what a wildcard or a name resolving to 127.0.0.1 leaves: the challenge
// is published via a caller-supplied hook. JWS signatures are ES256 in P1363 form (r||s), which node's default DER
// encoding is not. All network access is injected for in-process testing (acme.test.ts).

// How long to keep polling the CA for validation before giving up, and how often.
const VALIDATION_TIMEOUT_MS = 120_000;
const POLL_INTERVAL_MS = 3_000;

// Generous: an early look invalidates the authorization for good and negative-caches the miss.
const PUBLICATION_TIMEOUT_MS = 90_000;
const PUBLICATION_INTERVAL_MS = 2_000;

// When DNS never showed the record but the provider confirms it holds the value, how long to let the provider's own
// nameservers catch up before the CA looks. Cloudflare serves a new record within about 10 s; this is generous.
export const PROVIDER_SETTLE_MS = 30_000;

// Retries for a request that never reached the CA; a slow connection is reliably followed by a fast one.
const TRANSPORT_ATTEMPTS = 3;
const TRANSPORT_RETRY_MS = 2_000;

// Production directory; staging has the same shape but untrusted certs, for testing against real rate limits.
export const LETS_ENCRYPT_DIRECTORY = "https://acme-v02.api.letsencrypt.org/directory";

interface Directory {
    readonly newNonce: string;
    readonly newAccount: string;
    readonly newOrder: string;
}

export interface AcmeOptions {
    readonly directoryUrl: string;
    // Identifies the account to the CA; the CA rejects a CSR signed by it instead of the certificate key (§11.1).
    readonly accountKey: KeyObject;
    // Key the certificate attests; never leaves this process, only its public half travels, inside the CSR.
    readonly certificateKey: KeyObject;
    readonly hostnames: readonly string[];
    // Publish/remove `_acme-challenge.<host>` TXT; removal is best-effort and must never fail an issued cert.
    readonly publishChallenge: (recordName: string, value: string) => Promise<void>;
    readonly removeChallenge: (recordName: string) => Promise<void>;
    // Confirms the challenge is live before the CA looks; authoritative by default, injected for tests.
    readonly resolveTxt?: (recordName: string) => Promise<TxtLookup>;
    // The DNS provider's own word that `recordName` holds `value` (a read back through its API), for a host whose
    // network cannot see the zone's nameservers. Asked only once DNS has shown nothing by the deadline; without it,
    // or when it says no, that deadline fails the order as before.
    readonly confirmChallenge?: (recordName: string, value: string) => Promise<boolean>;
    // Where a degraded path (the provider's word standing in for DNS) is reported; silent when absent.
    readonly warn?: (message: string) => void;
    readonly fetchImpl?: typeof fetch;
    readonly wait?: (ms: number) => Promise<void>;
    // Epoch ms, injected so the validation deadline is testable without a real clock.
    readonly now?: () => number;
}

// Parses a JSON body, or {} when the response carries none (finalize's 200 with just a certificate URL).
const parsedJson = (text: string): Record<string, unknown> => {
    if (text === "") {
        return {};
    }
    // A body that is not JSON has no fields to read; the response's status decides.
    // SAFETY: an ACME body is a JSON object (RFC 8555); what each field holds is the caller's to read.
    return parseJsonOr(text, {}) as Record<string, unknown>;
};

const jsonOf = async (response: Response): Promise<Record<string, unknown>> => parsedJson(await response.text());

// RFC 8555 §6.7's problem type for a stale nonce: the one refusal a client retries at once, with the fresh nonce it carried.
const BAD_NONCE = "urn:ietf:params:acme:error:badNonce";

const isBadNonce = async (response: Response): Promise<boolean> => {
    const text = await response.text();
    const type = parsedJson(text)["type"];
    // allow(dependency-text): an ACME CA's 400 body that is no RFC 7807 problem document; without the word it is returned as the CA's refusal.
    return typeof type === "string" ? type === BAD_NONCE : text.includes("badNonce");
};

// The CA's own error text: ACME problem documents are RFC 7807, `detail` the human sentence and `type` the machine tag.
const problemOf = async (response: Response): Promise<string> => {
    const body = await jsonOf(response);
    const detail = typeof body["detail"] === "string" ? body["detail"] : undefined;
    const type = typeof body["type"] === "string" ? body["type"] : undefined;
    return detail ?? type ?? `HTTP ${response.status}`;
};

export const obtainCertificate = async (options: AcmeOptions): Promise<{ certificate: string }> => {
    const resolveTxt = options.resolveTxt ?? resolveTxtAuthoritatively;
    const wait = options.wait ?? ((ms: number) => sleep(ms));
    const now = options.now ?? (() => Date.now());
    const transport = options.fetchImpl ?? fetch;
    // Retries only a connection that never happened (a rejected fetch); an HTTP error status is the CA answering and
    // must pass through untouched, not be retried into a rate limit.
    const doFetch = async (input: string, init?: RequestInit): Promise<Response> => {
        for (let attempt = 1; ; attempt += 1) {
            try {
                // retries are sequential by definition
                return await transport(input, init);
            } catch (error) {
                if (attempt >= TRANSPORT_ATTEMPTS) {
                    throw error;
                }
                // ditto
                await wait(TRANSPORT_RETRY_MS);
            }
        }
    };
    const { crv, kty, x, y } = options.accountKey.export({ format: "jwk" });
    if (kty !== "EC" || crv !== "P-256" || x === undefined || y === undefined) {
        throw new Error("the ACME account key must be a P-256 key");
    }
    // Public members only, in RFC 7638's order: a `jwk` header carrying `d` would hand the CA our private key, and the
    // thumbprint hashes exactly these members, lexicographically, with no whitespace.
    const publicJwk = { crv, kty, x, y };
    const thumbprint = base64Url(new Uint8Array(createHash("sha256").update(JSON.stringify(publicJwk)).digest()));

    const directory = (await jsonOf(await doFetch(options.directoryUrl))) as unknown as Directory;
    if (directory.newNonce === undefined || directory.newAccount === undefined || directory.newOrder === undefined) {
        throw new Error(`${options.directoryUrl} is not an ACME directory`);
    }

    // Nonce is a single value handed forward: seeded from newNonce, refilled by each response's Replay-Nonce.
    let nonce = (await doFetch(directory.newNonce, { method: "HEAD" })).headers.get("replay-nonce") ?? "";
    // oxlint-disable-next-line prefer-const -- read by the signing closure above before the account response assigns it.
    let kid: string | undefined;

    // Flattened JWS with the URL bound into the protected header, and either `jwk` (no account yet) or `kid`, never
    // both. `payload: undefined` is POST-as-GET (an empty body); `{}` is a real answer, e.g. to a challenge.
    const signedPost = async (url: string, payload: unknown): Promise<Response> => {
        const encode = (text: string): string => Buffer.from(text, "utf8").toString("base64url");
        const header = encode(JSON.stringify({ alg: "ES256", nonce, url, ...(kid === undefined ? { jwk: publicJwk } : { kid }) }));
        const body = payload === undefined ? "" : encode(JSON.stringify(payload));
        const signature = sign("sha256", Buffer.from(`${header}.${body}`, "ascii"), { key: options.accountKey, dsaEncoding: "ieee-p1363" }); // allow(crypto-primitives): ACME (RFC 8555) JWS is ES256, which the CA fixes
        const jws = { protected: header, payload: body, signature: signature.toString("base64url") };
        const response = await doFetch(url, {
            method: "POST",
            headers: { "content-type": "application/jose+json" },
            body: JSON.stringify(jws),
        });
        nonce = response.headers.get("replay-nonce") ?? nonce;
        // A stale nonce is the one failure the CA expects a client to simply retry with the fresh nonce returned.
        if (response.status === 400 && (await isBadNonce(response.clone()))) {
            return signedPost(url, payload);
        }
        return response;
    };

    // `onlyReturnExisting` is deliberately unset, so a known key's registration is idempotent across restarts.
    const account = await signedPost(directory.newAccount, { termsOfServiceAgreed: true });
    if (!account.ok) {
        throw new Error(`ACME account registration failed: ${await problemOf(account)}`);
    }
    kid = account.headers.get("location") ?? undefined;
    if (kid === undefined) {
        throw new Error("ACME account registration returned no account URL");
    }

    const orderResponse = await signedPost(directory.newOrder, {
        identifiers: options.hostnames.map((value) => ({ type: "dns", value })),
    });
    if (!orderResponse.ok) {
        throw new Error(`ACME order failed: ${await problemOf(orderResponse)}`);
    }
    const orderUrl = orderResponse.headers.get("location") ?? "";
    const order = await jsonOf(orderResponse);
    const authorizations = Array.isArray(order["authorizations"]) ? (order["authorizations"] as string[]) : [];
    const finalizeUrl = typeof order["finalize"] === "string" ? order["finalize"] : undefined;
    if (finalizeUrl === undefined) {
        throw new Error("ACME order carried no finalize URL");
    }

    // Records published so far, so cleanup runs even when validation fails partway through.
    const published: string[] = [];
    try {
        for (const authzUrl of authorizations) {
            // Authorizations are published and validated in order.
            const authz = await jsonOf(await signedPost(authzUrl, undefined));
            const identifier = (authz["identifier"] as { value?: string } | undefined)?.value ?? "";
            const challenges = Array.isArray(authz["challenges"]) ? (authz["challenges"] as Record<string, unknown>[]) : [];
            const dns01 = challenges.find((challenge) => challenge["type"] === "dns-01");
            if (dns01 === undefined || typeof dns01["token"] !== "string" || typeof dns01["url"] !== "string") {
                throw new Error(`the CA offered no dns-01 challenge for ${identifier}`);
            }
            // Key authorization is `<token>.<thumbprint>`; DNS-01 publishes its digest, not the value itself (§8.4).
            const keyAuthorization = `${dns01["token"]}.${thumbprint}`;
            const recordName = `_acme-challenge.${identifier}`;
            const digest = base64Url(new Uint8Array(createHash("sha256").update(keyAuthorization).digest()));
            // ditto
            await options.publishChallenge(recordName, digest);
            published.push(recordName);
            // ditto
            await awaitPublication(recordName, digest, { ...options, resolveTxt, wait, now });
            // `{}`, not POST-as-GET, means "ready to be checked" on a challenge.
            // ditto
            const accepted = await signedPost(dns01["url"], {});
            if (!accepted.ok) {
                throw new Error(`the CA refused the dns-01 challenge for ${identifier}: ${await problemOf(accepted)}`);
            }
            // ditto
            await awaitOrThrow(
                async () => {
                    const state = await jsonOf(await signedPost(authzUrl, undefined));
                    if (state["status"] === "invalid") {
                        const reason = (state["challenges"] as { error?: { detail?: string } }[] | undefined)?.find((c) => c.error)?.error?.detail;
                        throw new Error(`the CA could not validate ${identifier}${reason === undefined ? "" : `: ${reason}`}`);
                    }
                    return state["status"] === "valid";
                },
                { wait, now, what: `validation of ${identifier}`, timeoutMs: VALIDATION_TIMEOUT_MS, intervalMs: POLL_INTERVAL_MS },
            );
        }

        const finalized = await signedPost(finalizeUrl, { csr: base64Url(buildCsr(options.certificateKey, options.hostnames)) });
        if (!finalized.ok) {
            throw new Error(`ACME finalize failed: ${await problemOf(finalized)}`);
        }
        // Issuance is asynchronous: the order stays `processing` until the certificate URL appears.
        let certificateUrl =
            typeof (await jsonOf(finalized.clone()))["certificate"] === "string" ? String((await jsonOf(finalized))["certificate"]) : undefined;
        if (certificateUrl === undefined) {
            await awaitOrThrow(
                async () => {
                    const state = await jsonOf(await signedPost(orderUrl, undefined));
                    if (state["status"] === "invalid") {
                        throw new Error("the CA marked the order invalid after finalize");
                    }
                    certificateUrl = typeof state["certificate"] === "string" ? state["certificate"] : undefined;
                    return certificateUrl !== undefined;
                },
                { wait, now, what: "certificate issuance", timeoutMs: VALIDATION_TIMEOUT_MS, intervalMs: POLL_INTERVAL_MS },
            );
        }
        const download = await signedPost(certificateUrl!, undefined);
        if (!download.ok) {
            throw new Error(`ACME certificate download failed: ${await problemOf(download)}`);
        }
        // Full chain, leaf first: exactly what a TLS server's `cert` wants.
        return { certificate: await download.text() };
    } finally {
        // Best-effort: a leftover TXT record must never turn a successful issuance into a failure.
        for (const recordName of published) {
            // cleanup is sequential and off the critical path
            await options.removeChallenge(recordName).catch(() => {
                // allow(silent-catch): a leftover TXT record must never turn a successful issuance into a failure.
            });
        }
    }
};

// Waits for the zone's own nameservers to actually serve the record: a zone API returning success is not the same as
// being visible, and an early look invalidates the authorization for good. When they never show it, the provider's
// confirmation plus PROVIDER_SETTLE_MS is the only other proof accepted; the CA is told after one or the other.
const awaitPublication = async (
    recordName: string,
    digest: string,
    context: Pick<AcmeOptions, "confirmChallenge" | "warn"> & {
        resolveTxt: (recordName: string) => Promise<TxtLookup>;
        wait: (ms: number) => Promise<void>;
        now: () => number;
    },
): Promise<void> => {
    let last: TxtLookup = { values: [], reached: "none" };
    const visible = await pollUntil(
        async () => {
            last = await context.resolveTxt(recordName);
            return last.values.includes(digest);
        },
        { wait: context.wait, now: context.now, timeoutMs: PUBLICATION_TIMEOUT_MS, intervalMs: PUBLICATION_INTERVAL_MS },
    );
    if (visible) {
        return;
    }
    const timedOut = `timed out waiting for publication of ${recordName}`;
    if (context.confirmChallenge === undefined) {
        throw new Error(timedOut);
    }
    let confirmed: boolean;
    try {
        confirmed = await context.confirmChallenge(recordName, digest);
    } catch (error) {
        throw new Error(timedOut, { cause: error });
    }
    if (!confirmed) {
        throw new Error(timedOut);
    }
    const seen = {
        none: "none of the zone's nameservers answered this host, so its network likely blocks or intercepts direct DNS",
        some: "only some of the zone's nameservers answered this host",
        all: "the zone's nameservers answered this host without the value, so something on its network may be answering in their place",
    }[last.reached];
    context.warn?.(
        `${recordName} never showed the challenge in DNS: ${seen}. The DNS provider confirms the record holds it, so the CA is told after ${PROVIDER_SETTLE_MS / 1000} s more.`,
    );
    await context.wait(PROVIDER_SETTLE_MS);
};

// Polls until true, or throws naming what was waited for. The injected clock lets tests compress a real wait instantly;
// unlike a plain retry loop, the predicate can throw on a terminal state so a definitive no fails immediately.
const awaitOrThrow = async (
    predicate: () => Promise<boolean>,
    context: { wait: (ms: number) => Promise<void>; now: () => number; what: string; timeoutMs: number; intervalMs: number },
): Promise<void> => {
    if (!(await pollUntil(predicate, context))) {
        throw new Error(`timed out waiting for ${context.what}`);
    }
};
