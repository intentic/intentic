import type { HsigPublicKey } from "@intentic/sandbox-contract/crypto";
import { isIdentityAssertionPq, verifyIdentityAssertion, verifyIdentityAssertionPq } from "@intentic/sandbox-contract/identity-assertion";
import { isOwnerTicketPq, verifyOwnerTicket, verifyOwnerTicketPq } from "@intentic/sandbox-contract/owner-ticket";
import { PLATFORM_KEY_UNKNOWN } from "@intentic/sandbox-contract/schemas/system";
import { hybridPublicKeyOf } from "@intentic/sandbox-contract/policy/platform-tokens/hybrid-token";
import { sandboxIdFromToken } from "@intentic/sandbox-contract/tunnel-ids";
import type { Config } from "../../env.config.js";
import type { VerifiedIdentity } from "../auth.js";
import { assertionsPossible } from "../auth-enabled.js";
import { spentOnce } from "../proofs/spent-once.js";
import type { PlatformIdentityKey } from "./platform-identity-key.js";
import { type PlatformHybridKey, refusesClassical } from "./platform-hybrid-key.js";

// The platform's two sign-in proofs as the authorizer (auth.ts) takes them: the owner ticket on a hosted machine, and the
// identity assertion an email account's sign-in rides to its sandboxes. Each in both versions (2026-12-01): the hsig/1
// one against the platform's hybrid key, the Ed25519 one until platform-hybrid-key.ts `refusesClassical` says otherwise.

// An identity assertion arrived before this daemon learned the platform's key (it has not reached the platform yet),
// mapped to a 401 that says so (sandbox-contract PLATFORM_KEY_UNKNOWN), so the editor can retry rather than re-prompt.
export class PlatformKeyUnknownError extends Error {
    readonly reason = PLATFORM_KEY_UNKNOWN;
    constructor() {
        super("this sandbox has not learned the platform's identity key yet");
    }
}

// The platform's owner ticket, accepted as a sign-in proof on hosted machines only: verifies against the public key in
// this machine's env and this sandbox's own id.
// The email it names is then held to every rule a Google proof is (expected owner, roster); undefined for every other
// bearer.
// Not spent once: a ticket carries no nonce, so two minted in the same second for the same owner are the same string,
// and refusing the second would refuse a person's second tab. The identity assertion below carries one and is.
// (2026-12-01) `ot2` verifies against the hybrid key beside it (PLATFORM_PUBLIC_KEY_PQ), and `ot1` is refused once
// `refusesClassical` says so (auth/platform/platform-hybrid-key.ts).
export interface HybridTicketKey {
    readonly key: HsigPublicKey;
    readonly refusesClassical: () => boolean;
}

export const ownerTicketVerifier =
    (publicKeyPem: string, sandboxId: string, hybrid?: HybridTicketKey) =>
    (bearer: string): VerifiedIdentity | undefined => {
        const ticket = isOwnerTicketPq(bearer)
            ? hybrid === undefined
                ? undefined
                : verifyOwnerTicketPq(hybrid.key, bearer, Date.now())
            : hybrid?.refusesClassical() === true
              ? undefined
              : verifyOwnerTicket(publicKeyPem, bearer, Date.now());
        return ticket !== undefined && ticket.sandboxId === sandboxId ? { email: ticket.email } : undefined;
    };

// How long a sign-in waits for the platform's identity key when the daemon has not learned it yet: its first announce
// is usually seconds away, and a person who just opened the sandbox should not be refused for the race.
const PLATFORM_KEY_WAIT_MS = 10_000;

// Verifies the platform's identity assertion (sandbox-contract policy/identity-assertion.ts) against the platform's key
// and this sandbox's own id, spending each once. Throws for one that fails, so it is never handed to Google to fail more
// slowly; PlatformKeyUnknownError when no key arrived in time.
export type AssertionVerifier = (bearer: string) => Promise<VerifiedIdentity>;

export const identityAssertionVerifier = (deps: {
    // The platform's identity key, waiting up to `waitMs` for it when none is known yet.
    readonly key: (waitMs: number) => Promise<string | undefined>;
    // (2026-12-01) Its hsig/1 twin, which verifies `pa2`, and whether `pa1` is refused by now (platform-hybrid-key.ts).
    readonly keyPq?: (waitMs: number) => Promise<HsigPublicKey | undefined>;
    readonly refusesClassical?: () => boolean;
    readonly sandboxId: string;
    readonly now?: () => number;
}): AssertionVerifier => {
    const spent = spentOnce();
    const now = deps.now ?? Date.now;
    // The claim the bearer makes if its signature holds, by its version; a classical one once refused is no claim.
    const claimOf = async (bearer: string, at: number) => {
        if (isIdentityAssertionPq(bearer)) {
            const keyPq = await deps.keyPq?.(PLATFORM_KEY_WAIT_MS);
            if (keyPq === undefined) {
                throw new PlatformKeyUnknownError();
            }
            return verifyIdentityAssertionPq(keyPq, bearer, at);
        }
        if (deps.refusesClassical?.() === true) {
            throw new Error("identity assertion refused: the platform signs this sandbox's assertions with its hybrid key, and this one is classical");
        }
        const key = await deps.key(PLATFORM_KEY_WAIT_MS);
        if (key === undefined) {
            throw new PlatformKeyUnknownError();
        }
        return verifyIdentityAssertion(key, bearer, at);
    };
    return async (bearer) => {
        const at = now();
        const claim = await claimOf(bearer, at);
        if (claim === undefined || claim.sandboxId !== deps.sandboxId) {
            throw new Error("identity assertion refused: not for this sandbox, expired, or not the platform's");
        }
        if (!spent.spend(claim.nonce, claim.expiresAt * 1000, at)) {
            throw new Error("identity assertion refused: already spent");
        }
        return { email: claim.email };
    };
};

// The two proofs as createAuthorizer takes them; a daemon that cannot have a ticket leaves `ownerTicket` out.
export interface PlatformProofs {
    ownerTicket?: (bearer: string) => VerifiedIdentity | undefined;
    identityAssertion: AssertionVerifier | undefined;
}

// The two proofs as this daemon's config allows them: the ticket on a hosted machine, whose provisioner sets the
// platform's keys (each checked against this sandbox's own id), and the assertion wherever its key can be had. A
// classical one of either is refused once the hybrid key's announce has pinned it.
export const platformProofsOf = (
    config: Pick<Config, "platform" | "connectToken">,
    keys: { readonly identity: PlatformIdentityKey; readonly hybrid: PlatformHybridKey },
): PlatformProofs => {
    const sandboxId = sandboxIdFromToken(config.connectToken) ?? "";
    const refuses = (): boolean => refusesClassical(keys.hybrid, true);
    const proofs: PlatformProofs = {
        identityAssertion: assertionsPossible(config)
            ? identityAssertionVerifier({ key: keys.identity.settled, keyPq: keys.hybrid.settled, refusesClassical: refuses, sandboxId })
            : undefined,
    };
    if (config.platform.publicKey !== "" && config.connectToken !== "") {
        const ticketKeyPq = hybridPublicKeyOf(config.platform.publicKeyPq);
        proofs.ownerTicket = ownerTicketVerifier(config.platform.publicKey, sandboxId, ticketKeyPq === undefined ? undefined : { key: ticketKeyPq, refusesClassical: refuses });
    }
    return proofs;
};
