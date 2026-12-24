import { sandboxSubdomain } from "@intentic/sandbox-contract/ids/hostnames";
import { mintReachabilityGrant, mintReachabilityGrantPq } from "@intentic/sandbox-contract/ingress-contract";
import { sandboxIdFromToken } from "@intentic/sandbox-contract/tunnel-ids";
import type { Config } from "../config.js";
import { decryptSecret } from "../crypto.js";
import { ingressSigningKeyPqOf } from "../token-signing/hybrid-keys.js";
import { edgeVerifiesHybridGrants } from "./edge/edge-grants.js";

// Reachability is a signed claim, not provisioned state: every public hostname carries its sandbox's 12-hex id, so
// ownership is a parse the ingress does per request, and the only thing to mint is proof of identity (a signed grant,
// ingress-contract.ts). Two synchronous, prisma-free functions; revocation is just the row's deletion.

// Off entirely without both a signing key and a url: a grant with nowhere to present it, or an address with no grant,
// both fail identically. Empty is a valid off-state (dev, self-host with no ingress), not misconfiguration.
export const ingressEnabled = (config: Config): boolean => config.ingress.signingKey !== `` && config.ingress.url !== ``;

// Public address, digested from the connect token under the ingress's wildcard zone; load-bearing in DNS, the daemon's
// announce and shared links — must never change.
export const sandboxHostname = (zone: string, connectToken: string): string =>
    `${sandboxSubdomain(sandboxIdFromToken(connectToken) ?? ``)}.${zone}`;

// Everything a sandbox needs to be reachable: proof of identity, the name it answers under, the edge it dials — nothing
// stored, all re-derived each call.
export interface Reachability {
    // Signed grant the daemon presents on the tunnel upgrade (SANDBOX_GRANT).
    readonly grant: string;
    readonly hostname: string;
    // Public base the box dials (INGRESS_URL); the ingress is reachable from anywhere by construction.
    readonly ingressUrl: string;
}

// The grant a sandbox presents on the tunnel upgrade. Idempotent for free: it signs the sandbox's own id, so every call
// makes the same claim (bytes differ only in a meaningless `iat`). `?? ''`, not the row's cuid, which isn't a tunnel id;
// the contract itself refuses an empty string. `ig2` once the edge says it verifies one with this platform's key
// (edge-grants.ts), `ig1` until then; the edge takes both.
export const grantFor = (config: Config, connectToken: string): string => {
    const hybrid = edgeVerifiesHybridGrants() ? ingressSigningKeyPqOf(config) : undefined;
    const sandboxId = sandboxIdFromToken(connectToken) ?? ``;
    return hybrid === undefined ? mintReachabilityGrant(config.ingress.signingKey, sandboxId, Date.now()) : mintReachabilityGrantPq(hybrid, sandboxId, Date.now());
};

// Synchronous and prisma-free; `token` is the encrypted column, decrypted here.
export const ensureReachability = (config: Config, sandbox: { id: string; token: string }): Reachability => {
    const connectToken = decryptSecret(config, sandbox.token);
    return {
        grant: grantFor(config, connectToken),
        hostname: sandboxHostname(config.ingress.zone, connectToken),
        ingressUrl: config.ingress.url,
    };
};
