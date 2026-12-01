import { type IdentityAssertionClaim, mintIdentityAssertion, mintIdentityAssertionPq } from "@intentic/sandbox-contract/identity-assertion";
import { mintOwnerTicket, mintOwnerTicketPq, type OwnerTicketClaim } from "@intentic/sandbox-contract/owner-ticket";
import { mintSandboxPass, mintSandboxPassPq, type SandboxPassClaim } from "@intentic/sandbox-contract/sandbox-pass";
import type { Config } from "../config.js";
import { identitySigningKeyPqOf, ingressSigningKeyPqOf } from "./hybrid-keys.js";
import { identitySigningKeyOf } from "../sign-in.js";

/* WHICH VERSION OF A TOKEN EACH DAEMON IS HANDED (2026-12-01, sandbox-contract policy/platform-tokens/hybrid-token.ts). The hsig/1
 * version where the daemon that will verify it said on its last announce that it verifies that kind (the row's
 * `daemonTokens`), the Ed25519 one everywhere else, so a daemon of any release can read what it is handed. A daemon that
 * names a kind has been answered the platform's hybrid key, and from then on refuses the classical version of it. */

// The identity assertion for the daemon of a sandbox whose row holds `daemonTokens`.
export const mintAssertionFor = (config: Config, daemonTokens: readonly string[], claim: IdentityAssertionClaim): string =>
    daemonTokens.includes(`pa2`) ? mintIdentityAssertionPq(identitySigningKeyPqOf(config), claim) : mintIdentityAssertion(identitySigningKeyOf(config), claim);

// The sandbox pass for the receiving sandbox's daemon, whose row holds `daemonTokens`.
export const mintPassFor = (config: Config, daemonTokens: readonly string[], claim: SandboxPassClaim): string =>
    daemonTokens.includes(`sp2`) ? mintSandboxPassPq(identitySigningKeyPqOf(config), claim) : mintSandboxPass(identitySigningKeyOf(config), claim);

// The owner ticket for a hosted machine's daemon, whose row holds `daemonTokens`; signed by the ingress keys, as ever.
export const mintTicketFor = (config: Config, daemonTokens: readonly string[], claim: OwnerTicketClaim): string => {
    const hybrid = daemonTokens.includes(`ot2`) ? ingressSigningKeyPqOf(config) : undefined;
    return hybrid === undefined ? mintOwnerTicket(config.ingress.signingKey, claim) : mintOwnerTicketPq(hybrid, claim);
};
