import {
    type Bundle,
    type Checkpoint,
    type CheckedEntry,
    type CheckpointFacts,
    CheckpointSchema,
    checkAppend,
    checkCheckpoint,
    checkRange,
    DOORS,
    ENTRIES_PAGE_MAX,
    EntriesPageSchema,
    type Entry,
    entryDigest,
    fail,
    type Hash,
    LOG_NAME,
    pass,
    parseCheckpointBody,
    ProofSchema,
    type RangeCheck,
    recordKey,
    rootOf,
    SELF,
    sameBytes,
    type ServedEntry,
    toBase64,
    toHex,
    type Verdict,
} from "@intentic/network-protocol";
import { classifyIdentityChange, PasskeyCosignSchema, verifyPasskeyCosign } from "@intentic/sandbox-contract/s2s";
import type { SandboxIdentity } from "@intentic/sandbox-contract/schemas/s2s";
import { z } from "zod";
import type { Witnessed } from "../../peers/peer-store.js";
import type { BridgeItem } from "../../server/records.js";
import type { NetworkStore } from "../../server/store.js";
import type { Source } from "../../wire.js";
import { verifierFor } from "../authors.js";
import type { NodeNet } from "../node-net.js";
import { itemOf, nativeIdOf, type Signer } from "./follow-items.js";
import type { FollowEvidence, Followed, FollowStore } from "./follow-store.js";
import { type ExtraHolders, type Holder, holdersOf, readDoor } from "./holders.js";
import { proverFor } from "./proofs.js";

/* FOLLOWING ANOTHER AUTHOR'S intentic-network/2 LOG, as peers/sync.ts follows a v1 one. Its address is resolved the s2s
   way and the identity it shows is pinned on first contact; a later key change continues only through the contract's
   rotation table (a rotation or a recovery its old key vouched for), and anything else holds the source for a person.

   Each read, from the first holder that can serve it (holders.ts: the author's own node, then any other copy, every
   answer checked against the pinned keys):
   - the checkpoint, its signature checked against the pinned identity and its origin naming that identity's address;
   - against the last checkpoint verified: a smaller log, another root at the same size, or a larger one whose
     consistency proof does not verify (`checkAppend`) is two signed histories, so the source is held with both
     checkpoints kept as evidence. A copy elsewhere that is merely behind, or serves a proof that does not verify, is
     passed over; a smaller signed log that is not the start of the history already verified is evidence wherever it
     came from;
   - only the entries past what was verified, checked with `checkRange` against every leaf kept here: each well formed,
     at its place, its record fitting its key and profile, every erased position named by a later entry, and all of it
     hashing to the signed root. A range that fails is read once more from a fresh checkpoint before the source is held,
     since a log that erased an entry between the two reads serves it erased with the erasing entry out of range.
   Then, in one transaction with the new checkpoint: each key's newest record becomes a feed item (follow-items.ts), and
   a del, an erasure of what a key holds now, or a newer version the feed does not draw takes the item away. */

export interface FollowRead {
    readonly items: BridgeItem[];
    // Native ids that leave the feed: deleted or erased by their author, or replaced by a version the feed does not draw
    // (a key that never had an item is named too; forgetting it changes nothing).
    readonly removed: string[];
}

// The reader's trusted witnesses asked to cosign a checkpoint: the cosignatures that verified, of how many asked.
export type AskWitnesses = (address: string, checkpoint: Checkpoint, facts: CheckpointFacts, signal: AbortSignal) => Promise<{ readonly kept: readonly Witnessed[]; readonly of: number }>;

export interface FollowDeps {
    readonly store: NetworkStore;
    readonly follows: FollowStore;
    readonly net: Pick<NodeNet, `resolve` | `get`>;
    // Holders of a copy, tried after the author's own node (none exist yet).
    readonly extraHolders?: ExtraHolders | undefined;
    // Left out, no witness is asked.
    readonly witnesses?: AskWitnesses | undefined;
    readonly now: () => number;
}

const NOTHING: FollowRead = { items: [], removed: [] };
const PERSON_KEY = recordKey(`Person`, SELF);
const NameSchema = z.object({ name: z.string().trim().min(1).max(200) });

// What one holder's answers came to.
type Attempt =
    | { readonly kind: `read`; readonly holder: Holder; readonly checkpoint: Checkpoint; readonly facts: CheckpointFacts; readonly range?: RangeCheck | undefined }
    | { readonly kind: `none` }
    | { readonly kind: `skip`; readonly reason: string }
    | { readonly kind: `hold`; readonly state: `held` | `equivocation`; readonly why: string; readonly evidence?: FollowEvidence | undefined };

const skip = (reason: string): Attempt => ({ kind: `skip`, reason });
const held = (why: string): Attempt => ({ kind: `hold`, state: `held`, why });

// The origins an author's log may name: its host's and each own domain's.
const addressesOf = (document: SandboxIdentity): readonly string[] => [document.host, ...document.domains];
// The address a checkpoint's origin names (`<address>/intentic.network/2`).
const addressOf = (origin: string): string => origin.slice(0, -(LOG_NAME.length + 1));

// The identity to verify with: pinned on first contact, carried through a rotation it vouched for, held otherwise.
const identityFor = async (deps: FollowDeps, source: Source): Promise<Followed | undefined> => {
    const resolved = await deps.net.resolve(source.address);
    if (!resolved.ok) {
        throw new Error(resolved.message);
    }
    const pinned = deps.follows.followed(source.id);
    if (pinned !== undefined && pinned.state !== `ok`) {
        return undefined;
    }
    if (pinned !== undefined) {
        const change = classifyIdentityChange({
            pinned: { address: pinned.address, fingerprint: pinned.document.fingerprint, recovery: pinned.document.recovery },
            next: resolved.document,
            address: resolved.address,
            txt: resolved.txt,
        });
        if (change.kind === `key-changed` || change.kind === `unrelated` || change.kind === `invalid`) {
            deps.follows.hold(source.id, `held`, `its key changed with no proof the old key vouched for (${change.kind}); check with its owner before trusting it again`);
            return undefined;
        }
    }
    deps.follows.pin(source.id, resolved.address, resolved.host, resolved.document);
    return deps.follows.followed(source.id);
};

// The served entries from `start` up to `end`, page by page, from one holder.
const fetchRange = async (holder: Holder, start: number, end: number, signal: AbortSignal): Promise<Verdict<ServedEntry[]>> => {
    const all: ServedEntry[] = [];
    for (let from = start; from < end; ) {
        const page = await readDoor(holder, `${DOORS.entries}?start=${from}&end=${Math.min(end, from + ENTRIES_PAGE_MAX)}`, EntriesPageSchema, signal);
        if (!page.ok) {
            return page;
        }
        if (page.value.entries.length === 0) {
            return fail(`${holder.via} served no entries from ${from}`);
        }
        all.push(...page.value.entries);
        from += page.value.entries.length;
    }
    return pass(all);
};

// What a newly served checkpoint says against the last one verified: a hold, a holder to pass over, "nothing new", or
// (undefined) a log that extends what was verified, whose new range is to be read.
const checkGrowth = async (holder: Holder, earlier: Checkpoint, previous: CheckpointFacts, known: readonly Hash[], checkpoint: Checkpoint, facts: CheckpointFacts, signal: AbortSignal): Promise<Attempt | undefined> => {
    const evidence = (why: string): Attempt => ({ kind: `hold`, state: `equivocation`, why, evidence: { earlier, later: checkpoint, why } });
    if (facts.size < previous.size) {
        const prefix = known.length >= facts.size && sameBytes(rootOf(known.slice(0, facts.size)), facts.root);
        if (!prefix) {
            return evidence(`it signed a log of ${facts.size} entries that is not the start of the ${previous.size} already verified here: its history was rewritten`);
        }
        return holder.origin ? evidence(`its log shrank from ${previous.size} to ${facts.size} entries`) : skip(`${holder.via} holds an older copy (${facts.size} of ${previous.size} entries)`);
    }
    if (facts.size === previous.size) {
        return sameBytes(facts.root, previous.root) ? { kind: `read`, holder, checkpoint, facts } : evidence(`it signed two different logs of ${facts.size} entries`);
    }
    if (previous.size === 0) {
        return undefined;
    }
    const proof = await readDoor(holder, `${DOORS.consistency}?from=${previous.size}&to=${facts.size}`, ProofSchema, signal);
    if (!proof.ok) {
        return skip(proof.reason);
    }
    const append = checkAppend(previous, facts, proof.value.proof);
    if (append.ok) {
        return undefined;
    }
    return holder.origin ? evidence(`${append.reason}: its history was rewritten`) : skip(`${holder.via}: ${append.reason}`);
};

// One holder's checkpoint, growth and range, checked. A range that fails its check is read once more from a fresh
// checkpoint before anything is held: an entry erased after the checkpoint was read is served erased, while the entry
// that erased it lies past that checkpoint, so a log that moved on mid-read would otherwise look like one that lied.
const attempt = async (deps: FollowDeps, followed: Followed, holder: Holder, signal: AbortSignal, again = false): Promise<Attempt> => {
    const served = await readDoor(holder, DOORS.checkpoint, CheckpointSchema, signal);
    if (!served.ok) {
        // An author with no log yet answers 404; one whose log was verified here before and is gone is a read that failed.
        return served.missing === true && holder.origin && followed.checkpoint === null ? { kind: `none` } : skip(served.reason);
    }
    const checkpoint = served.value;
    const head = await checkCheckpoint(addressesOf(followed.document), checkpoint, verifierFor(followed.document));
    if (!head.ok) {
        return holder.origin ? held(head.reason) : skip(`${holder.via}: ${head.reason}`);
    }
    const facts = head.value;
    const previous = followed.checkpoint === null ? undefined : parseCheckpointBody(followed.checkpoint.body);
    const known = previous === undefined ? [] : deps.follows.leaves(followed.sourceId, previous.size);
    if (followed.checkpoint !== null && previous !== undefined) {
        const growth = await checkGrowth(holder, followed.checkpoint, previous, known, checkpoint, facts, signal);
        if (growth !== undefined) {
            return growth;
        }
    }
    const range = await fetchRange(holder, known.length, facts.size, signal);
    if (!range.ok) {
        return skip(range.reason);
    }
    const checked = checkRange(facts, known, range.value);
    if (!checked.ok) {
        if (!again) {
            return attempt(deps, followed, holder, signal, true);
        }
        return holder.origin ? held(checked.reason) : skip(`${holder.via}: ${checked.reason}`);
    }
    return { kind: `read`, holder, checkpoint, facts, range: checked.value };
};

// How many new entries carry a passkey co-signature that verifies over their `entryDigest` for this author's sandbox. The
// protocol treats `cosign` as opaque, so one that does not verify only goes uncounted.
const countCosigned = async (document: SandboxIdentity, entries: readonly CheckedEntry[]): Promise<number> => {
    let count = 0;
    for (const { entry } of entries) {
        const cosign = PasskeyCosignSchema.safeParse(entry?.cosign);
        if (entry !== undefined && cosign.success && (await verifyPasskeyCosign(cosign.data, { sandbox: document.sandbox, digest: entryDigest(entry) })).ok) {
            count += 1;
        }
    }
    return count;
};

const nameOf = (entry: Entry | undefined): string | undefined => (entry?.op === `put` ? NameSchema.safeParse(entry.record).data?.name : undefined);

// What the range changes in the feed: each key's newest record as an item, and the keys whose record left.
const feedChanges = (deps: FollowDeps, followed: Followed, read: Attempt & { readonly kind: `read` }, range: RangeCheck, witnessed: { readonly count: number; readonly of: number } | undefined, at: number): FollowRead => {
    const address = addressOf(read.facts.origin);
    const newest = new Map<string, CheckedEntry & { readonly entry: Entry }>();
    for (const checked of range.entries) {
        if (checked.entry !== undefined) {
            newest.set(checked.entry.key, { ...checked, entry: checked.entry });
        }
    }
    const removed = new Set<string>();
    // An erased position takes its record away when it is what its key holds now.
    for (const seq of range.erased) {
        const key = deps.follows.keyAt(followed.sourceId, seq);
        if (key !== undefined && (newest.get(key)?.seq ?? deps.follows.latest(followed.sourceId, key)?.seq) === seq) {
            removed.add(key);
        }
    }
    for (const [key, checked] of newest) {
        if (checked.entry.op === `del` || range.erased.includes(checked.seq)) {
            removed.add(key);
        }
    }
    const signer: Signer = {
        address,
        followed: followed.address,
        domainVerified: followed.document.domains.includes(followed.address),
        fingerprint: read.checkpoint.fingerprint,
        size: read.facts.size,
        via: read.holder.via,
        name: nameOf(newest.get(PERSON_KEY)?.entry ?? deps.follows.latest(followed.sourceId, PERSON_KEY)?.entry) ?? followed.document.name,
        witnessed,
        at,
    };
    const prove = proverFor(range.leaves);
    const items: BridgeItem[] = [];
    for (const checked of newest.values()) {
        if (removed.has(checked.entry.key)) {
            continue;
        }
        const bundle: Bundle = { address, checkpoint: read.checkpoint, seq: checked.seq, entry: checked.entry, proof: prove(checked.seq).map((hash) => toBase64(hash)) };
        const item = itemOf(signer, bundle, toHex(checked.leaf));
        if (item === undefined) {
            // A newer version the feed does not draw (its words left blank, say) still replaces the one before it, which
            // leaves the feed rather than stand for words its author took back.
            removed.add(checked.entry.key);
        } else {
            items.push(item);
        }
    }
    return { items, removed: [...removed].map((key) => nativeIdOf(address, key)) };
};

// A read that verified, kept: the range, the checkpoint and the feed's changes in one transaction, unless the source was
// switched off, removed or held, or another read moved it on, meanwhile.
const keep = async (deps: FollowDeps, source: Source, followed: Followed, read: Attempt & { readonly kind: `read` }, signal: AbortSignal): Promise<FollowRead> => {
    // allow(silent-catch): a witness round that fails cosigns nothing this time; the Peers tab counts who did
    const asked = deps.witnesses === undefined ? undefined : await deps.witnesses(followed.address, read.checkpoint, read.facts, signal).catch(() => undefined);
    const witnessed = asked === undefined ? undefined : { count: asked.kept.length, of: asked.of };
    const at = deps.now();
    const { range } = read;
    const changes = range === undefined ? NOTHING : feedChanges(deps, followed, read, range, witnessed, at);
    const cosigned = range === undefined ? 0 : await countCosigned(followed.document, range.entries);
    const committed = deps.store.transaction(() => {
        const current = deps.follows.followed(source.id);
        if (!deps.store.source(source.id)?.enabled || current?.state !== `ok` || current.checkpoint?.body !== followed.checkpoint?.body) {
            return false;
        }
        if (range === undefined) {
            deps.follows.synced(source.id, at);
        } else {
            deps.follows.appendVerified(source.id, { checkpoint: read.checkpoint, size: read.facts.size, entries: range.entries, erased: range.erased, cosigned }, at);
            deps.store.ingest(source.id, changes.items, at);
            deps.store.forget(source.id, changes.removed);
        }
        if (asked !== undefined) {
            deps.follows.witnessed(source.id, asked.kept);
        }
        return true;
    });
    return committed ? changes : NOTHING;
};

export const followAuthor = async (deps: FollowDeps, source: Source, signal: AbortSignal): Promise<FollowRead> => {
    const followed = await identityFor(deps, source);
    if (followed === undefined) {
        return NOTHING;
    }
    const reasons: string[] = [];
    for (const holder of holdersOf(deps.net, followed, deps.extraHolders)) {
        const tried = await attempt(deps, followed, holder, signal);
        if (tried.kind === `skip`) {
            reasons.push(tried.reason);
            continue;
        }
        if (tried.kind === `none`) {
            return NOTHING;
        }
        if (tried.kind === `hold`) {
            deps.follows.hold(source.id, tried.state, tried.why, tried.evidence);
            return NOTHING;
        }
        return keep(deps, source, followed, tried, signal);
    }
    throw new Error(reasons.join(`; `) || `no holder of its log answered`);
};
