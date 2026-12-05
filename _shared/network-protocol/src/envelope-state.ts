import type { CheckedEnvelope, Erasure } from "./envelope.js";
import type { NetworkRecord } from "./records.js";
import { formatReference } from "./refs.js";
import type { Sealed } from "./sealed.js";

/* WHAT AN AUTHOR SAYS NOW: of every version an author signed at one record key, the latest is current. Devices never
   coordinate, so "latest" is a rule every reader applies the same way: the later signed time wins, and at the same time
   the greater envelope id. A current `del` means no record. An erased envelope is no version at all, so to take a
   record down for good an author puts a `del` at its key that erases its earlier versions. */

// Whether `left` supersedes `right` at their key: the later `at`, ties to the greater id.
export const supersedes = (left: CheckedEnvelope, right: CheckedEnvelope): boolean => {
    const leftAt = left.envelope.head.at;
    const rightAt = right.envelope.head.at;
    return leftAt === rightAt ? left.id > right.id : leftAt > rightAt;
};

// The record a version is about, as a reference: `inp://<author>/<Type>/<rkey>`.
export const versionKey = (checked: CheckedEnvelope): string => formatReference({ kind: "record", author: checked.envelope.head.author, key: checked.envelope.head.key });

// The latest version at each record key, `put` or `del`, keyed by the record's reference.
export const latestVersions = (envelopes: readonly CheckedEnvelope[]): ReadonlyMap<string, CheckedEnvelope> => {
    const latest = new Map<string, CheckedEnvelope>();
    for (const checked of envelopes) {
        const key = versionKey(checked);
        const held = latest.get(key);
        if (held === undefined || supersedes(checked, held)) {
            latest.set(key, checked);
        }
    }
    return latest;
};

export interface LiveRecord {
    readonly author: string;
    readonly key: string;
    // The envelope that set it, and when its device signed it.
    readonly id: string;
    readonly at: string;
    readonly record?: NetworkRecord | undefined;
    readonly sealed?: Sealed | undefined;
}

// The records each key holds now: its latest version, when that is a put.
export const liveRecords = (envelopes: readonly CheckedEnvelope[]): ReadonlyMap<string, LiveRecord> => {
    const live = new Map<string, LiveRecord>();
    for (const [key, { id, envelope }] of latestVersions(envelopes)) {
        if (envelope.head.op === "put") {
            live.set(key, { author: envelope.head.author, key: envelope.head.key, id, at: envelope.head.at, record: envelope.record, sealed: envelope.sealed });
        }
    }
    return live;
};

// Where a holder files an envelope it holds, or a stub: author, signer, lane and count, which is what an erasure names.
export const slotKey = (author: string, slot: Erasure): string => `${author} ${slot.signer} ${slot.lane === "sealed" ? "sealed" : "public"} ${slot.n}`;

// The slots these envelopes erase, which a holder serves as stubs from now on (with the eraser's id).
export const erasedSlots = (envelopes: readonly CheckedEnvelope[]): ReadonlyMap<string, string> =>
    new Map(envelopes.flatMap(({ id, envelope }) => (envelope.head.erases ?? []).map((erasure) => [slotKey(envelope.head.author, erasure), id] as const)));
