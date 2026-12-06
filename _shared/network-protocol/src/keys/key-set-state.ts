import { type DeviceKey, keyIdOf } from "../author-id.js";

/* WHAT AN AUTHOR'S KEY SET SAYS, once read (key-set.ts): its keys, each with the place it holds in the authority tree
   and the counts it left with if it is gone, and its recovery key. The envelope code, the doors and a sealed record's
   sender read only this. */

export interface KeyRecord {
    readonly id: string;
    readonly key: DeviceKey;
    // The key that added it, which may remove it, as may every key above that one. A key that took another's place by a
    // handover has that key's parent. Absent for the inception key and for a key the recovery key brought in.
    readonly parent?: string | undefined;
    // The key whose place it took by a handover.
    readonly follows?: string | undefined;
    readonly added: { readonly at: string; readonly statement: string };
    // The ids of the statements that carry it from nothing, the inception first: what a push sends a node holding none.
    readonly path: readonly string[];
    // Set once a key is removed or handed its place over: the last count it keeps on each lane, the signed time of the
    // earliest statement that says so, those statements, and the key that took its place if one did.
    readonly removed?:
        | {
              readonly at: string;
              readonly upTo: number;
              readonly sealedUpTo: number;
              readonly keysUpTo: number;
              readonly by: readonly string[];
              readonly successor?: string | undefined;
          }
        | undefined;
}

// The recovery key a set names: always its s2s/2 fingerprint, and its public key once a statement showed it (from the
// inception on, when that named the key itself).
export interface NamedRecovery {
    readonly fingerprint: string;
    readonly hsigRoot?: string | undefined;
}

export interface KeySetState {
    readonly author: string;
    // Every key the set brings in, removed ones included (with their bounds). A key the set voids is not here.
    readonly keys: ReadonlyMap<string, KeyRecord>;
    readonly recovery?: NamedRecovery | undefined;
    // Signers caught signing against themselves: two statements at one count, two successors, two places. `recovery` for
    // the recovery key. A sign of a copied or stolen key; nothing is refused for it beyond what the rules already void.
    readonly flagged: ReadonlySet<string>;
    // The highest count each signer has used on its keys lane, `recovery` for the recovery key now in force.
    readonly counts: ReadonlyMap<string, number>;
}
// The name the envelope code knows it by.
export type KeyLogState = KeySetState;

export type Lane = "public" | "sealed";

// Whether something `signer` signed at count `n` on a lane stands: `ok`, `void` (the key left with a lower bound), or
// `unknown` (the set brings in no such key).
export const keyStatus = (state: KeySetState, signer: string, lane: Lane, n: number): "ok" | "void" | "unknown" => {
    const record = state.keys.get(signer);
    if (record === undefined) {
        return "unknown";
    }
    const bound = record.removed === undefined ? Number.POSITIVE_INFINITY : lane === "sealed" ? record.removed.sealedUpTo : record.removed.upTo;
    return n <= bound ? "ok" : "void";
};

// The key in force now, by id: brought in, and neither removed nor handed over.
export const keyInForce = (state: KeySetState, keyId: string): KeyRecord | undefined => {
    const record = state.keys.get(keyId);
    return record?.removed === undefined ? record : undefined;
};
export const keysInForce = (state: KeySetState): readonly KeyRecord[] => [...state.keys.values()].filter((record) => record.removed === undefined);

// The keys in force at a time, by the signed times of the statements that brought them in and took them out: what to
// show for a moment in the past. Envelopes are judged by count (keyStatus), never by this, since a signed time is only
// a claim.
export const keysInForceAt = (state: KeySetState, at: string): readonly KeyRecord[] =>
    [...state.keys.values()].filter((record) => record.added.at <= at && (record.removed === undefined || record.removed.at > at));

// Whether a host is a locator for this author: the s2s identity document it serves names a signing key in force here.
export const locatorBinds = (state: KeySetState, documentKeys: { readonly hsig: string }): boolean => keyInForce(state, keyIdOf(documentKeys.hsig) ?? "") !== undefined;

// The count a signer's next statement takes: one past the highest it has used. `recovery` for the recovery key.
export const nextCount = (state: KeySetState, signer: string): number => (state.counts.get(signer) ?? 0) + 1;
