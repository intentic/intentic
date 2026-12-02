import type { z } from "zod";

/* WHAT A VERIFIER REMEMBERS ABOUT AN IDENTITY between items: a DID document (an hour), a handle's or a NIP-05 name's
   answer, a Nostr profile (a day). The store keeps them in its `identities` table behind exactly these two methods; a
   suite hands in a Map. Only a definite answer is kept: a lookup that failed is asked again next time. */

type Json = z.core.util.JSONType;

export interface CachedIdentity {
    // What the document is: `did`, `handle`, `nostr-profile`.
    readonly kind: string;
    readonly document: Json;
    // Epoch milliseconds.
    readonly fetchedAt: number;
}
export interface IdentityCache {
    identity: (key: string) => CachedIdentity | undefined;
    setIdentity: (key: string, kind: string, document: Json, fetchedAt: number) => void;
}

export const HOUR_MS = 60 * 60 * 1000;
export const DAY_MS = 24 * HOUR_MS;
// How long the store keeps each kind before its prune removes it: its cache life, except a Nostr profile, which stands in
// for a week while no relay answers (nostr-profile.ts). A kind not named here is kept a week.
export const IDENTITY_KEPT_MS = { did: HOUR_MS, handle: DAY_MS, "nostr-profile": 7 * DAY_MS } as const;
export const IDENTITY_KEPT_LONGEST_MS = 7 * DAY_MS;

// The cached document under `key`, when it is of this kind and younger than `maxAge`.
export const freshIdentity = (cache: IdentityCache, key: string, kind: string, maxAge: number, now: number): Json | undefined => {
    const cached = cache.identity(key);
    return cached !== undefined && cached.kind === kind && now - cached.fetchedAt < maxAge && cached.fetchedAt <= now ? cached.document : undefined;
};

// An in-memory cache, for a caller with no store (a suite, a one-off check).
export const memoryIdentityCache = (): IdentityCache => {
    const entries = new Map<string, CachedIdentity>();
    return {
        identity: (key) => entries.get(key),
        setIdentity: (key, kind, document, fetchedAt) => {
            entries.set(key, { kind, document, fetchedAt });
        },
    };
};

// Why an identity could not be read: `unreachable` (the network failed; ask again later) or `invalid` (it answered,
// and the answer is no usable identity).
export class IdentityError extends Error {
    readonly reason: `unreachable` | `invalid`;
    constructor(reason: `unreachable` | `invalid`, message: string) {
        super(message);
        this.reason = reason;
    }
}
