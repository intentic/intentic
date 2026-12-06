import type { DeviceKey } from "./author-id.js";
import { checkEnvelope, type CheckedEnvelope, type Envelope } from "./envelope.js";
import { verify } from "./identity.testing.js";
import type { KeyLogState } from "./key-log.js";
import type { NetworkRecord } from "./records.js";

// Test fixtures for the envelope's tests. Never for anything that ships.

export const record = (type: string, fields: Record<string, NetworkRecord[string]>): NetworkRecord => ({ "@context": "https://schema.org", "@type": type, ...fields });

// A device key as the envelope code reads it in a key log: the key, and the counts it left with when it is gone.
interface KeyAsRead {
    readonly key: DeviceKey;
    readonly removed?: { readonly upTo: number; readonly sealedUpTo: number };
}
type KeyRecord = NonNullable<ReturnType<KeyLogState["keys"]["get"]>>;

// A key log state with these keys set by hand, by key id, so a test of the envelope does not depend on how a key log is
// written: another device beside the first, or a key that left at a count.
export const keyLogWith = (state: KeyLogState, keys: Readonly<Record<string, KeyAsRead>>): KeyLogState => {
    const merged = new Map(state.keys);
    for (const [id, read] of Object.entries(keys)) {
        // SAFETY: the envelope code reads a key's record for its device key and the bounds it left with (keyStatus,
        // clipHeads, recipientsOf) and nothing else, and those are what `read` holds.
        merged.set(id, read as KeyRecord);
    }
    return { ...state, keys: merged };
};

export const checked = (envelope: Envelope, state: KeyLogState): CheckedEnvelope => {
    const result = checkEnvelope(envelope, state, verify);
    if (!result.ok) {
        throw new Error(result.reason);
    }
    return result.value;
};
