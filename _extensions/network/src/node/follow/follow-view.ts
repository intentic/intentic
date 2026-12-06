import { sandboxVouchOf, verifyAttestations } from "@intentic/sandbox-contract/s2s";
import type { PeerView } from "../../wire.js";
import type { Followed } from "./follow-store.js";

/* WHAT A READER SEES OF A FOLLOWED intentic-network/4 AUTHOR in the Peers tab (and of an intentic-network/3 one still
   waiting to move, as its row last said, as protocol 3): who it is (its author id, the name its
   profile claims), how far that is backed (L1 when the locator it was found at is an own domain of the identity served
   there, L2 when its records carry a passkey co-signature that verifies, L3 a vouch from an issuer this reader trusts),
   and how complete what this node holds is, per device key: the counts held of the highest count some holder showed it,
   and whether a key signed two envelopes at one count. Nothing here holds it: there is no single history to fork. */

const lines = (text: string): string[] =>
    text
        .split(/[\s,]+/u)
        .map((word) => word.trim())
        .filter((word) => word !== ``);

export const followViewOf = (followed: Followed, opts: { readonly now: number; readonly trustedIssuers: string; readonly protocol?: 3 | 4 | undefined }): PeerView => {
    const { document } = followed;
    const vouches = (document === null ? [] : verifyAttestations(document, { now: opts.now, trustedIssuers: lines(opts.trustedIssuers) })).flatMap((checked) => {
        const vouch = sandboxVouchOf(checked.attestation);
        return checked.check.ok && vouch !== undefined ? [{ issuer: vouch.issuer.name ?? vouch.issuer.address, trusted: checked.check.trusted, claims: Object.fromEntries(Object.entries(vouch.claims).map(([key, value]) => [key, String(value)])) }] : [];
    });
    const domainVerified = document?.domains.includes(followed.address) ?? false;
    return {
        sourceId: followed.sourceId,
        protocol: opts.protocol ?? 4,
        address: followed.address,
        name: followed.name ?? document?.name ?? followed.author,
        fingerprint: followed.author,
        state: `ok`,
        problem: followed.problem,
        domainVerified,
        passkeyShare: followed.records === 0 ? 0 : followed.cosigned / followed.records,
        vouches,
        level: vouches.some((vouch) => vouch.trusted) ? 3 : followed.cosigned > 0 ? 2 : domainVerified ? 1 : 0,
        declared: followed.coverage.reduce((sum, key) => sum + key.max, 0),
        verified: followed.coverage.reduce((sum, key) => sum + key.held, 0),
        witnessed: 0,
        witnesses: 0,
        hasEvidence: false,
        syncedAt: followed.syncedAt,
        coverage: [...followed.coverage],
        holders: [...followed.holders],
        ranked: [...followed.ranked],
    };
};
