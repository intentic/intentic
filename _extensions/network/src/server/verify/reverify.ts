import { BundleSchema, type CheckpointVerifier, checkBundle, checkEnvelope, EnvelopeSchema, fail, type KeyLog, SIGNING, type Verdict } from "@intentic/network-protocol";
import { verifyExtensionPayload } from "@intentic/sandbox-contract/s2s";
import { type SandboxIdentity, S2sSignatureSchema } from "@intentic/sandbox-contract/schemas/s2s";
import { z } from "zod";
import { type ServedEntry, ServedEntrySchema, SignedEntrySchema } from "../../log/entry.js";
import { keysFor, verifyEntry } from "../../log/verify.js";
import { suiteVerify } from "../../node/suite-verify.js";
import { atlasHash, AtlasEnvelopeSchema, contentCid, verifyAtlas } from "../bridges/atlas.js";
import type { Proof, ProofCheck } from "../records.js";
import { type AtprotoDeps, pendingPost, reverifyAtproto, type StoredItem, verifyAtprotoPost } from "./atproto.js";
import { AnyNostrEventSchema, checkAnyNostr } from "./nostr-event.js";
import { fetchNostrProfile, type NostrProfile, profileBinding, type RelayQuery } from "./nostr-profile.js";

/* CHECK AN ITEM AGAIN FROM WHAT IT KEPT: the source's own signed payload (`original`), by the scheme its proof names.
   A Nostr event's id and signature; an Atlas envelope's content hash and Falcon-1024 signature; an ATProto record's
   stored CAR against the account's DID document as it is now (a key rotated since fails, and says so); a followed
   sandbox's signed log entry against the identity document pinned for it, an item read from an intentic-network/2 log
   before it moved (its bundle: checkpoint, entry, inclusion proof) with the protocol's `checkBundle` against the identity
   pinned for it, and an intentic-network/3 envelope with `checkEnvelope` against its author's key log as this node holds
   it now (a key removed since voids what it signed above the counts it left with, and says so). An https item has
   nothing to check. A Nostr
   key's binding is settled again by its profile's NIP-05 name when relays are handed in; what else is about the binding
   rather than the signature (a relay, a sandbox's address and trust level, a log's inclusion and witnesses, all checked
   when the item was read) is carried over from the proof it had. */

type Json = z.core.util.JSONType;

export interface ReverifyItem extends StoredItem {
    readonly sourceId: string;
}
export interface ReverifyDeps {
    readonly atproto: AtprotoDeps;
    // The identity document pinned for a followed sandbox (peers/peer-store.ts), by the item's source id.
    readonly pinnedIdentity: (sourceId: string) => SandboxIdentity | undefined;
    // An intentic-network/3 author's key log as this node holds it (node/key-logs.ts heldKeyLog); left out, none is held.
    readonly keyLog?: ((author: string) => Verdict<KeyLog>) | undefined;
    // The relays a Nostr key's profile is read from (settings), to settle its NIP-05 binding; left out, it is carried.
    readonly nostr?: { readonly relays: readonly string[]; readonly query?: RelayQuery | undefined } | undefined;
    readonly now?: (() => number) | undefined;
}

const UNREADABLE = `the stored original is unreadable`;

const settled = (proof: Proof, checks: readonly ProofCheck[], detail: string | undefined, now: number): Proof => ({
    ...proof,
    status: detail === undefined ? `verified` : `failed`,
    checks: [...checks],
    detail,
    checkedAt: now,
});

// The key's profile through the same cache as the poller's (a day); undefined when there is none or it cannot be read.
const profileFor = async (pubkey: string, deps: ReverifyDeps): Promise<NostrProfile | undefined> => {
    if (deps.nostr === undefined) {
        return undefined;
    }
    const { get, cache, now, signal } = deps.atproto;
    try {
        return await fetchNostrProfile(pubkey, { ...deps.nostr, get, cache, now, signal });
    } catch {
        // allow(silent-catch): a profile that cannot be read leaves the binding as it was
        return undefined;
    }
};

const nostrProof = async (item: ReverifyItem, deps: ReverifyDeps, now: number): Promise<Proof> => {
    const event = AnyNostrEventSchema.safeParse(item.original);
    if (!event.success) {
        return settled(item.proof, [], UNREADABLE, now);
    }
    const { id, pubkey } = event.data;
    const { hash, signature } = checkAnyNostr(event.data);
    const detail = hash ? (signature ? undefined : `the signature does not verify against the event's key`) : `the event's id is not the hash of its content: it was altered`;
    const binding = item.proof.binding?.kind === `key` ? { ...item.proof.binding, verified: item.proof.binding.verified && item.proof.binding.value === pubkey } : item.proof.binding;
    const proof = settled({ ...item.proof, signer: pubkey, binding }, [{ check: `content-hash`, ok: hash, value: id }, { check: `signature`, ok: signature, value: pubkey }], detail, now);
    return proof.status === `verified` ? profileBinding(proof, await profileFor(pubkey, deps)) : proof;
};

const AtlasAuthorSchema = z.object({ author: z.object({ PublicKey: z.string().max(4096) }) });

const atlasProof = (item: ReverifyItem, now: number): Proof => {
    const envelope = AtlasEnvelopeSchema.safeParse(item.original);
    if (!envelope.success) {
        return settled(item.proof, [], UNREADABLE, now);
    }
    const publicKey = envelope.data.author?.PublicKey ?? AtlasAuthorSchema.safeParse(envelope.data.data).data?.author.PublicKey ?? ``;
    const hash = envelope.data.contentHash === undefined || envelope.data.contentHash === contentCid(envelope.data.data);
    const signature = publicKey !== `` && verifyAtlas(envelope.data, publicKey);
    const detail = publicKey === `` ? `the envelope names no key` : !hash ? `the envelope's content hash is not its data's: it was altered` : signature ? undefined : `the signature does not verify against the envelope's key`;
    const checks: ProofCheck[] = [
        { check: `content-hash`, ok: hash, value: Buffer.from(atlasHash(envelope.data.data, publicKey)).toString(`hex`) },
        { check: `signature`, ok: signature, value: publicKey === `` ? undefined : publicKey },
    ];
    return settled({ ...item.proof, signer: publicKey === `` ? undefined : publicKey }, checks, detail, now);
};

// The entry a followed sandbox's door served (position and signed entry), or a signed entry kept on its own.
const servedOf = (original: Json | undefined): ServedEntry | undefined => {
    const served = ServedEntrySchema.safeParse(original);
    if (served.success) {
        return served.data;
    }
    const signed = SignedEntrySchema.safeParse(original);
    return signed.success ? { seq: signed.data.entry.seq, signed: signed.data } : undefined;
};

// Whether the author whose identity is `document` signed an intentic-network/2 checkpoint.
const verifierFor =
    (document: SandboxIdentity): CheckpointVerifier =>
    (checkpoint) => {
        const keys = keysFor(document, checkpoint.fingerprint);
        const sig = S2sSignatureSchema.safeParse(checkpoint.sig);
        return keys !== undefined && sig.success && verifyExtensionPayload(SIGNING.extension, SIGNING.purpose, { body: checkpoint.body }, sig.data, keys);
    };

// An intentic-network/3 envelope: its signature by a device key the author's key log holds in force at its count.
const envelopeProof = (item: ReverifyItem, deps: ReverifyDeps, now: number): Proof => {
    const envelope = EnvelopeSchema.safeParse(item.original);
    if (!envelope.success) {
        return settled(item.proof, [], UNREADABLE, now);
    }
    const { author, signer } = envelope.data.head;
    const log = deps.keyLog?.(author) ?? fail(`no key log of ${author} is held here`);
    if (!log.ok) {
        return settled(item.proof, [{ check: `key-log`, ok: false }], `the author's key log as this sandbox holds it does not verify: ${log.reason}`, now);
    }
    const verdict = checkEnvelope(envelope.data, log.value.state, suiteVerify);
    const checks: ProofCheck[] = [
        { check: `signature`, ok: verdict.ok, value: signer },
        { check: `key-log`, ok: true, value: String(log.value.chain.length) },
    ];
    return settled({ ...item.proof, signer }, checks, verdict.ok ? undefined : verdict.reason, now);
};

// A v2 entry's bundle: the checkpoint's signature against the pinned keys, then the entry inside the tree it signed.
const bundleProof = async (item: ReverifyItem, bundle: z.infer<typeof BundleSchema>, deps: ReverifyDeps, now: number): Promise<Proof> => {
    const identity = deps.pinnedIdentity(item.sourceId);
    if (identity === undefined) {
        return { ...item.proof, status: `pending`, detail: `no identity is pinned for this author`, checkedAt: now };
    }
    const { fingerprint } = bundle.checkpoint;
    const signed = await verifierFor(identity)(bundle.checkpoint);
    const verdict = signed ? await checkBundle(bundle, verifierFor(identity)) : undefined;
    // Witnesses' cosignatures were checked against the checkpoint when the entry was read.
    const carried = item.proof.checks.filter((check) => check.check === `witnesses`);
    const inclusion: ProofCheck = verdict?.ok === true ? { check: `log-inclusion`, ok: true, value: String(verdict.value.facts.size) } : { check: `log-inclusion`, ok: false };
    const checks: ProofCheck[] = [{ check: `signature`, ok: signed, value: fingerprint }, inclusion, ...carried];
    const detail = !signed ? `the checkpoint's signature does not verify against the author's pinned identity` : verdict?.ok === false ? verdict.reason : undefined;
    return settled({ ...item.proof, signer: fingerprint }, checks, detail, now);
};

const logProof = async (item: ReverifyItem, deps: ReverifyDeps, now: number): Promise<Proof> => {
    const bundle = BundleSchema.safeParse(item.original);
    if (bundle.success) {
        return bundleProof(item, bundle.data, deps, now);
    }
    const served = servedOf(item.original);
    if (served === undefined) {
        return settled(item.proof, [], UNREADABLE, now);
    }
    if (!(`signed` in served)) {
        return settled(item.proof, [], `the entry was withdrawn by the sandbox that published it`, now);
    }
    const identity = deps.pinnedIdentity(item.sourceId);
    if (identity === undefined) {
        return { ...item.proof, status: `pending`, detail: `no identity is pinned for this sandbox`, checkedAt: now };
    }
    const verdict = await verifyEntry(identity, served);
    const { fingerprint } = served.signed;
    // Inclusion in the log and witnesses' cosignatures were checked against a checkpoint when the entry was read.
    const carried = item.proof.checks.filter((check) => check.check === `log-inclusion` || check.check === `witnesses`);
    return settled({ ...item.proof, signer: fingerprint }, [{ check: `signature`, ok: verdict.ok, value: fingerprint }, ...carried], verdict.ok ? undefined : verdict.reason, now);
};

const atprotoProof = async (item: ReverifyItem, deps: ReverifyDeps): Promise<Proof> => {
    const { binding, checks } = item.proof;
    return reverifyAtproto(item.original ?? null, deps.atproto, {
        record: item.record,
        handle: binding?.kind === `handle` ? binding.value : undefined,
        previousKey: checks.find((check) => check.check === `signature`)?.value,
    });
};

// The item's proof, checked again now from its original.
export const reverify = async (item: ReverifyItem, deps: ReverifyDeps): Promise<Proof> => {
    const now = deps.now?.() ?? deps.atproto.now?.() ?? Date.now();
    const { scheme } = item.proof;
    if (scheme === `https`) {
        return { ...item.proof, status: `unsigned`, checkedAt: now };
    }
    if (item.original === undefined) {
        return { ...item.proof, status: `pending`, detail: `nothing was kept to check again`, checkedAt: now };
    }
    switch (scheme) {
        case `nostr-schnorr`:
            return nostrProof(item, deps, now);
        case `atlas-falcon1024`:
            return atlasProof(item, now);
        case `intentic-log`:
            return logProof(item, deps, now);
        case `intentic-envelope`:
            return envelopeProof(item, deps, now);
        default:
            return { ...(await atprotoProof(item, deps)), checkedAt: now };
    }
};

export interface StoredVerdict {
    readonly proof: Proof;
    // The original the check read, when it read a new one (an ATProto post's repository proof).
    readonly original?: Json | undefined;
}

// A press of Verify: an ATProto post never checked yet (its original is still the AppView's `{ uri, cid }`) is checked
// against its author's repository now; anything else is checked again from what it kept.
export const verifyStored = async (item: ReverifyItem, deps: ReverifyDeps): Promise<StoredVerdict> => {
    const post = pendingPost(item);
    if (post === undefined) {
        return { proof: await reverify(item, deps) };
    }
    const { proof, original } = await verifyAtprotoPost(post, deps.atproto);
    return { proof, original };
};
