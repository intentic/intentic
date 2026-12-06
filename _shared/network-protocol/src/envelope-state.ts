import type { CheckedEnvelope } from "./envelope.js";
import { type Deletion, deletionOf, isConsensusTier, isDeleteAction, keyOf, type NetworkRecord } from "./records.js";
import { formatReference } from "./refs.js";

/* WHAT AN AUTHOR SAYS NOW, read from its records alone. No envelope says "replace" or "delete": every reader works that
   out the same way from the data the envelopes carry.

   - A record's key is derived from the record (`keyOf`). Every envelope of one author whose record derives the same key
     is a VERSION at that key, whichever device signed it, and the latest is current: the later signed time wins, and at
     the same time the greater envelope id. Devices never coordinate, so "latest" has to be a rule and not an order.
   - A DeleteAction whose `object` names a record by key is a version at that key too: the one that says there is no
     record. While it is the latest, the key holds nothing. A record signed later at the same key brings it back.
   - A DeleteAction whose `object` names one envelope takes out exactly that envelope: it is no version at all, so an
     earlier version at its key, where a reader still has one, is current again. To take a record down for good, delete
     it by key.
   - A record that derives no key is a one-off: it stands unless a DeleteAction names its envelope.
   - A DeleteAction reaches only its own author's content, and never another DeleteAction. Holders need a deletion to go
     on honouring it, so a deletion is not undone by deleting it: the author signs the record again instead.

   A reader places only what it can read: a public record, or a sealed one it opened. So a sealed DeleteAction is applied
   by its recipients and by nobody else.

   WHAT A HOLDER DROPS. An honest holder MUST drop the content of every envelope a DeleteAction it holds covers: the one
   a DeleteAction names, and every version a by-key DeleteAction supersedes at its key (`deleted`). It SHOULD drop every
   other version a later one replaced (`superseded`). It may keep and serve the husk in its place (envelope.ts). A
   consensus-tier record is the exception: no holder drops it, and a DeleteAction or a later version only hides it from
   the social tier here, undoing nothing on the ledger. */

// One envelope as its reader sees it: who signed it, when, and its record: the public one, or the one a recipient opened
// from its sealed record. Without a record (a sealed envelope its reader cannot open) it is at no key.
export interface Version {
    readonly id: string;
    readonly author: string;
    readonly at: string;
    readonly record?: NetworkRecord | undefined;
}

// A checked envelope as a version: with its public record, or with the record its reader opened from its sealed one.
export const versionOf = (checked: CheckedEnvelope, opened?: NetworkRecord): Version => {
    const { author, at } = checked.envelope.head;
    return { id: checked.id, author, at, record: checked.envelope.record ?? opened };
};

// Whether `left` supersedes `right` at their key: the later `at`, ties to the greater id.
export const supersedes = (left: Pick<Version, "id" | "at">, right: Pick<Version, "id" | "at">): boolean => (left.at === right.at ? left.id > right.id : left.at > right.at);

// What a version takes down: its DeleteAction's object, when that names its own author's content. A DeleteAction naming
// another author's does nothing.
const deletionBy = (version: Version): Deletion | undefined => {
    const deletion = version.record === undefined ? undefined : deletionOf(version.record);
    return deletion?.author === version.author ? deletion : undefined;
};
const isDeletion = (version: Version): boolean => version.record !== undefined && isDeleteAction(version.record);
// No holder drops a consensus-tier record.
const isKept = (version: Version): boolean => version.record !== undefined && isConsensusTier(version.record);

// The record a version is a version of, as a reference (`inp://<author>/<Type>/<rkey>`): the key its record derives, or
// for a DeleteAction the key it names. Undefined for a one-off, a DeleteAction naming an envelope, and a version whose
// record its reader cannot read.
export const versionKey = (version: Version): string | undefined => {
    if (version.record === undefined) {
        return undefined;
    }
    if (isDeleteAction(version.record)) {
        const deletion = deletionBy(version);
        return deletion?.kind === "record" ? formatReference(deletion) : undefined;
    }
    const key = keyOf(version.record);
    return key === undefined ? undefined : formatReference({ kind: "record", author: version.author, key });
};

export interface LiveRecord {
    readonly author: string;
    // The key it lives at, or undefined for a one-off.
    readonly key: string | undefined;
    // The envelope that set it, and when its device signed it.
    readonly id: string;
    readonly at: string;
    readonly record: NetworkRecord;
}

export interface EnvelopeState {
    // The latest version at each record key, a record or a DeleteAction, by the record's reference.
    readonly latest: ReadonlyMap<string, Version>;
    // The records that stand: by the record's reference (`inp://<author>/<Type>/<rkey>`) for one with a key, by its
    // envelope's reference (`inp://<author>/<envelope id>`) for a one-off. Never a DeleteAction.
    readonly live: ReadonlyMap<string, LiveRecord>;
    // The envelopes a DeleteAction covers, by id, each with the id of the DeleteAction: a holder MUST drop their content.
    readonly deleted: ReadonlyMap<string, string>;
    // The other envelopes a later version replaced at their key, by id: a holder SHOULD drop their content.
    readonly superseded: ReadonlySet<string>;
}

// An envelope a DeleteAction names by id, and the latest DeleteAction naming it.
interface Named {
    readonly target: Version;
    readonly by: Version;
}

// The envelopes DeleteActions name by id: each of the DeleteAction's own author, and never a DeleteAction itself.
const namedEnvelopes = (byId: ReadonlyMap<string, Version>): ReadonlyMap<string, Named> => {
    const named = new Map<string, Named>();
    for (const by of byId.values()) {
        const deletion = deletionBy(by);
        const target = deletion?.kind === "envelope" ? byId.get(deletion.id) : undefined;
        const held = target === undefined ? undefined : named.get(target.id);
        if (target !== undefined && target.author === by.author && !isDeletion(target) && (held === undefined || supersedes(by, held.by))) {
            named.set(target.id, { target, by });
        }
    }
    return named;
};

// The versions at each key, latest first, without the envelopes a DeleteAction names.
const versionsAtKeys = (versions: Iterable<Version>, named: ReadonlyMap<string, Named>): ReadonlyMap<string, readonly Version[]> => {
    const atKeys = new Map<string, Version[]>();
    for (const version of versions) {
        const key = named.has(version.id) ? undefined : versionKey(version);
        if (key !== undefined) {
            const list = atKeys.get(key) ?? [];
            list.push(version);
            atKeys.set(key, list);
        }
    }
    return new Map([...atKeys].map(([key, list]) => [key, list.toSorted((left, right) => (supersedes(left, right) ? -1 : 1))]));
};

const liveOf = (version: Version, record: NetworkRecord): LiveRecord => ({ author: version.author, key: keyOf(record), id: version.id, at: version.at, record });

// What these envelopes say now, and what a holder of them drops. They may be of several authors: each author's records
// are settled apart, since a key and a DeleteAction only ever reach their own author's envelopes.
export const stateOf = (versions: readonly Version[]): EnvelopeState => {
    const byId = new Map(versions.map((version) => [version.id, version]));
    const named = namedEnvelopes(byId);
    const latest = new Map<string, Version>();
    const live = new Map<string, LiveRecord>();
    const deleted = new Map([...named.values()].filter(({ target }) => !isKept(target)).map(({ target, by }) => [target.id, by.id]));
    const superseded = new Set<string>();
    for (const [key, sorted] of versionsAtKeys(byId.values(), named)) {
        const [top, ...older] = sorted;
        const deletion = sorted.find(isDeletion);
        if (top !== undefined) {
            latest.set(key, top);
        }
        if (top?.record !== undefined && !isDeletion(top)) {
            live.set(key, liveOf(top, top.record));
        }
        for (const version of older.filter((each) => !isKept(each))) {
            if (deletion !== undefined && supersedes(deletion, version)) {
                deleted.set(version.id, deletion.id);
            } else {
                superseded.add(version.id);
            }
        }
    }
    for (const version of byId.values()) {
        if (version.record !== undefined && !named.has(version.id) && !isDeletion(version) && versionKey(version) === undefined) {
            live.set(formatReference({ kind: "envelope", author: version.author, id: version.id }), liveOf(version, version.record));
        }
    }
    return { latest, live, deleted, superseded };
};
