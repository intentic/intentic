import { hostCovers, normalizeHostPattern } from "@intentic/sandbox-contract/policy/secret-hosts";
import { normalizeUsd, usdToAtomic } from "@intentic/sandbox-contract/x402";

/* THE OWNER'S POLICY AS THE SIGNER JUDGES IT (2026-12-21). Pure: the routes read the wallet row and the approval from the
 * database and hand them here, never a value the sandbox stated. Before this the signer held only the two caps, and the
 * approvals, host lists and passkey rule lived in the container, which is not a trust boundary. */

// How long an owner's yes stands, and how many passkeys an account may pin as wallet approvers.
export const APPROVAL_TTL_MS = 10 * 60_000;
export const WALLET_APPROVERS_MAX = 10;

// The policy columns of a wallet row the gate reads.
export interface HostPolicy {
    readonly unaskedMaxUsd: string;
    readonly allowHosts: readonly string[];
    readonly denyHosts: readonly string[];
}

// A host as the lists and the approval digest read it: lowercased, one trailing dot dropped (wallet-approval.ts spells
// the subject's host the same way).
export const policyHost = (host: string): string => host.toLowerCase().replace(/\.$/, ``);

export type PaymentGate =
    | { readonly kind: `deny`; readonly reason: string }
    | { readonly kind: `unasked` }
    | { readonly kind: `approval`; readonly reason: string };

// Whether a payment of `value` atomic units to `host` is refused outright, signed unasked, or needs the owner's approval.
// Entries cover their subdomains (`example.com` covers `api.example.com`), the daemon's own reading (hostCovers).
export const gatePayment = (policy: HostPolicy, host: string, value: bigint): PaymentGate => {
    const name = policyHost(host);
    const denied = policy.denyHosts.find((entry) => hostCovers(entry, name));
    if (denied !== undefined) {
        return { kind: `deny`, reason: `${name} is on this wallet's deny list (${denied}); the owner never pays it` };
    }
    if (value > usdToAtomic(policy.unaskedMaxUsd)) {
        return { kind: `approval`, reason: `it is over this wallet's $${policy.unaskedMaxUsd} pay-without-asking ceiling` };
    }
    if (policy.allowHosts.length > 0 && !policy.allowHosts.some((entry) => hostCovers(entry, name))) {
        return { kind: `approval`, reason: `${name} is not on this wallet's allow list` };
    }
    return { kind: `unasked` };
};

// The approval columns the check reads.
export interface StoredApproval {
    readonly kind: string;
    readonly digest: string;
    readonly method: string;
    readonly expiresAt: Date;
    readonly spentAt: Date | null;
}

export interface ApprovalExpectation {
    readonly kind: `payment` | `withdraw` | `card`;
    readonly digest: string;
    readonly requirePasskey: boolean;
    readonly now: Date;
}

// What an approval of another subject differs in, by the kind expected.
const OTHER_SUBJECT = {
    payment: `amount, recipient, host or network`,
    withdraw: `amount, address or network`,
    card: `rail, merchant, amount or currency`,
} as const satisfies Record<ApprovalExpectation["kind"], string>;

// Why `approval` does not release this subject, or undefined when it does. The caller has already scoped the lookup to
// the account, so an approval of somebody else's reads as missing.
export const approvalProblem = (approval: StoredApproval | null, expected: ApprovalExpectation): string | undefined => {
    if (approval === null) {
        return `no such approval exists for this account`;
    }
    if (approval.kind !== expected.kind || approval.digest !== expected.digest) {
        return `the approval is for another ${OTHER_SUBJECT[expected.kind]}`;
    }
    if (approval.spentAt !== null) {
        return `the approval was already spent on one signature`;
    }
    if (approval.expiresAt.getTime() <= expected.now.getTime()) {
        return `the approval expired`;
    }
    if (expected.requirePasskey && approval.method !== `passkey`) {
        return `this wallet asks for a passkey on every approval, and this one was made without one`;
    }
    return undefined;
};

export type HostList = { readonly ok: true; readonly hosts: string[] } | { readonly ok: false; readonly invalid: string[] };

// What the owner typed, as stored patterns: normalized, deduplicated; the entries that are no host pattern are named.
export const hostListOf = (entries: readonly string[]): HostList => {
    const hosts: string[] = [];
    const invalid: string[] = [];
    for (const entry of entries) {
        const pattern = normalizeHostPattern(entry);
        if (pattern === undefined) {
            invalid.push(entry);
        } else if (!hosts.includes(pattern)) {
            hosts.push(pattern);
        }
    }
    return invalid.length === 0 ? { ok: true, hosts } : { ok: false, invalid };
};

// One spelling of an owner's amount ("2" and "2.000" are "2.00").
export const policyUsd = (usd: string): string => normalizeUsd(usd);
