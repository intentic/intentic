import { z } from "zod";
import { ResponseTooLarge } from "../../net/public.js";
import type { NetworkRecord, Proof, ProofCheck } from "../records.js";
import { copyDiffers } from "./bluesky-copy.js";
import { CAR_MAX_BYTES, readCar, writeCar, type BlockMap } from "./car.js";
import { CborLink, type CborMap, type CborValue, decodeCbor, encodeCbor, isCborBigint, isCborList, isCborMap, isCborText } from "./cbor.js";
import { cidString, parseCidString, sameBytes } from "./cid.js";
import { type DidIdentity, handleBelongs, type HandleDeps, isAtprotoDid, resolveDid } from "./did.js";
import { IdentityError } from "./identity-cache.js";
import { mstLookup } from "./mst.js";
import { decodeMultikey, verifyAtprotoSignature } from "./multikey.js";

/* AN ATPROTO POST, CHECKED AGAINST ITS AUTHOR'S OWN REPOSITORY rather than taken from the AppView that showed it: the
   author's DID resolved to its document (signing key, PDS, handles); the record's proof read from the PDS
   (`com.atproto.sync.getRecord`, a CAR); the commit at its root signed by the document's key over its canonical
   DAG-CBOR without `sig`; the Merkle Search Tree followed from the commit's `data` to `<collection>/<rkey>`; and the
   CID found there equal to the one the AppView gave, with the record's own block in the proof. The CAR is kept as the
   item's `original`, so the same offline steps can run again later against a fresh DID document.
   A proof is `failed` when a check did not pass (a forged, altered or deleted record), `pending` when the network kept
   it from being checked. The handle is the binding, not the record: one that does not point back at the DID leaves the
   proof verified and the binding only claimed. */

type Json = z.core.util.JSONType;

const NSID = /^[a-zA-Z](?:[a-zA-Z0-9-]{0,62})(?:\.[a-zA-Z0-9-]{1,63}){2,}$/u;
const RKEY = /^[A-Za-z0-9._:~-]{1,512}$/u;
const DETAIL_MAX = 500;
const CHECK_ORDER = [`content-hash`, `repo-inclusion`, `signature`] as const;
const CHANGED = `changed or deleted since it was read`;

export type AtprotoDeps = HandleDeps;

export interface AtprotoPost {
    readonly uri: string;
    // The record's CID as the AppView gave it.
    readonly cid: string;
    // The handle the AppView showed, when it showed one.
    readonly handle?: string | undefined;
    // The card as the item shows it, compared with the signed record (bluesky-copy.ts).
    readonly record: NetworkRecord;
}

export const AtprotoOriginalSchema = z.object({
    uri: z.string().max(8192),
    cid: z.string().max(128),
    did: z.string().max(2048),
    rev: z.string().max(128),
    // The getRecord CAR, base64.
    car: z.base64().max(Math.ceil((CAR_MAX_BYTES * 4) / 3) + 4),
});
export type AtprotoOriginal = z.infer<typeof AtprotoOriginalSchema>;

export interface AtprotoVerdict {
    readonly proof: Proof;
    // The proof as read, when the PDS served one that held a commit: what a re-check runs on.
    readonly original?: AtprotoOriginal | undefined;
    // The record from the repository, in ATProto's JSON form (`$link`, `$bytes`), when its block was in the proof.
    readonly record?: Json | undefined;
}

export interface AtUri {
    readonly did: string;
    readonly collection: string;
    readonly rkey: string;
}

export const parseAtUri = (uri: string): AtUri | undefined => {
    const match = /^at:\/\/([^/]+)\/([^/]+)\/([^/]+)$/u.exec(uri);
    const [, did = ``, collection = ``, rkey = ``] = match ?? [];
    return isAtprotoDid(did) && NSID.test(collection) && collection.length <= 317 && RKEY.test(rkey) && rkey !== `.` && rkey !== `..` ? { did, collection, rkey } : undefined;
};

// A record's value in ATProto's JSON form: a link as `{ $link }`, bytes as `{ $bytes }` (base64, unpadded).
const atprotoJson = (value: CborValue): Json => {
    if (value instanceof CborLink) {
        return { $link: cidString(value.bytes) };
    }
    if (value instanceof Uint8Array) {
        return { $bytes: Buffer.from(value).toString(`base64`).replace(/=+$/u, ``) };
    }
    if (isCborMap(value)) {
        return Object.fromEntries([...value].map(([key, entry]) => [key, atprotoJson(entry)]));
    }
    if (isCborList(value)) {
        return value.map(atprotoJson);
    }
    return isCborBigint(value) ? value.toString() : value;
};

interface Commit {
    readonly did: string;
    readonly rev: string;
    readonly data: Uint8Array;
    readonly sig: Uint8Array;
    // The commit as it would be without its signature: what the signature is over.
    readonly unsigned: CborMap;
}

const commitOf = (value: CborValue): Commit | undefined => {
    if (!isCborMap(value)) {
        return undefined;
    }
    const did = value.get(`did`);
    const rev = value.get(`rev`);
    const data = value.get(`data`);
    const sig = value.get(`sig`);
    const version = value.get(`version`);
    if (!isCborText(did) || !isCborText(rev) || !(data instanceof CborLink) || !(sig instanceof Uint8Array) || (version !== 2 && version !== 3)) {
        return undefined;
    }
    return { did, rev, data: data.bytes, sig, unsigned: new Map([...value].filter(([key]) => key !== `sig`)) };
};

interface RepoInput {
    readonly at: AtUri;
    readonly cid: string;
    readonly car: Uint8Array;
    readonly key: string | undefined;
    // The card as the item shows it.
    readonly shown: NetworkRecord;
}
interface RepoCheck {
    readonly checks: readonly ProofCheck[];
    // In plain words, when a check did not pass.
    readonly failure?: string | undefined;
    readonly rev?: string | undefined;
    readonly record?: Json | undefined;
    // Whether the signature step was reached and did not hold.
    readonly signatureFailed: boolean;
    // The proof as kept: a CAR of the commit, the tree nodes on the record's path and the record, whichever were read.
    readonly kept?: Uint8Array | undefined;
}

// The checks as the proof lists them: content, inclusion, signature, whichever were reached.
const ordered = (checks: ReadonlyMap<ProofCheck[`check`], ProofCheck>): ProofCheck[] => CHECK_ORDER.flatMap((name) => checks.get(name) ?? []);

type ReadProof = { readonly ok: true; readonly blocks: BlockMap; readonly root: Uint8Array; readonly commit: Commit } | { readonly ok: false; readonly failure: string };

const readProof = (car: Uint8Array): ReadProof => {
    let blocks: BlockMap;
    let root: Uint8Array | undefined;
    try {
        const read = readCar(car);
        blocks = read.blocks;
        root = read.roots[0];
    } catch (error) {
        return { ok: false, failure: `the PDS's proof is not a valid CAR: ${error instanceof Error ? error.message : `unreadable`}` };
    }
    const block = root === undefined ? undefined : blocks.get(cidString(root));
    if (root === undefined || block === undefined) {
        return { ok: false, failure: `the PDS's proof holds no commit` };
    }
    let commit: Commit | undefined;
    try {
        commit = commitOf(decodeCbor(block));
    } catch {
        commit = undefined;
    }
    return commit === undefined ? { ok: false, failure: `the PDS's proof holds a malformed commit` } : { ok: true, blocks, root, commit };
};

const signatureHolds = (commit: Commit, key: string | undefined): boolean | string => {
    if (key === undefined) {
        return `the DID document names no #atproto signing key`;
    }
    try {
        return verifyAtprotoSignature(decodeMultikey(key), encodeCbor(commit.unsigned), commit.sig);
    } catch (error) {
        return `the DID document's signing key is unusable: ${error instanceof Error ? error.message : `unreadable`}`;
    }
};

// The blocks a proof keeps, by CID: the commit first, then whatever of the path and the record was read.
const keptCar = (root: Uint8Array, blocks: BlockMap, cids: readonly string[]): Uint8Array =>
    writeCar(root, [...new Set([cidString(root), ...cids])].flatMap((cid) => {
        const block = blocks.get(cid);
        return block === undefined ? [] : [[cid, block] as const];
    }));

// Every offline step over a CAR: commit, signature, tree, record, and the card against the record. Pure.
const checkRepo = ({ at, cid, car, key, shown }: RepoInput): RepoCheck => {
    const checks = new Map<ProofCheck[`check`], ProofCheck>();
    const proof = readProof(car);
    if (!proof.ok) {
        return { checks: [], failure: proof.failure, signatureFailed: false };
    }
    const { blocks, commit, root } = proof;
    const done = (failure?: string, record?: Json, read: readonly string[] = []): RepoCheck => ({
        checks: ordered(checks),
        failure,
        rev: commit.rev,
        record,
        signatureFailed: checks.get(`signature`)?.ok === false,
        kept: keptCar(root, blocks, read),
    });
    const signed = signatureHolds(commit, key);
    checks.set(`signature`, { check: `signature`, ok: signed === true, value: key });
    if (signed !== true) {
        return done(signed === false ? `the commit's signature does not verify with the account's key` : signed);
    }
    if (commit.did !== at.did) {
        checks.set(`repo-inclusion`, { check: `repo-inclusion`, ok: false, value: commit.rev });
        return done(`the commit is for another account (${commit.did.slice(0, 100)})`);
    }
    return checkRecord({ at, cid, shown, blocks, commit, checks, done });
};

interface RecordStep {
    readonly at: AtUri;
    readonly cid: string;
    readonly shown: NetworkRecord;
    readonly blocks: BlockMap;
    readonly commit: Commit;
    readonly checks: Map<ProofCheck[`check`], ProofCheck>;
    readonly done: (failure?: string, record?: Json, read?: readonly string[]) => RepoCheck;
}

const checkRecord = ({ at, cid, shown, blocks, commit, checks, done }: RecordStep): RepoCheck => {
    let found;
    try {
        found = mstLookup(commit.data, `${at.collection}/${at.rkey}`, blocks);
    } catch (error) {
        checks.set(`repo-inclusion`, { check: `repo-inclusion`, ok: false, value: commit.rev });
        return done(`the repository's tree is malformed: ${error instanceof Error ? error.message : `unreadable`}`);
    }
    checks.set(`repo-inclusion`, { check: `repo-inclusion`, ok: found.kind === `found`, value: commit.rev });
    if (found.kind !== `found`) {
        return done(found.kind === `absent` ? CHANGED : `the PDS's proof is incomplete: a tree block is missing`, undefined, found.path);
    }
    const value = cidString(found.value);
    const read = [...found.path, value];
    const expected = safeCid(cid);
    const same = expected !== undefined && sameBytes(found.value, expected);
    const block = blocks.get(value);
    checks.set(`content-hash`, { check: `content-hash`, ok: same && block !== undefined, value });
    if (!same) {
        return done(CHANGED, undefined, read);
    }
    if (block === undefined) {
        return done(`the PDS's proof leaves out the record itself`, undefined, read);
    }
    let record: Json;
    try {
        record = atprotoJson(decodeCbor(block));
    } catch (error) {
        checks.set(`content-hash`, { check: `content-hash`, ok: false, value });
        return done(`the record's block is not valid DAG-CBOR: ${error instanceof Error ? error.message : `unreadable`}`, undefined, read);
    }
    // The card is drawn from the AppView's copy: it must say what the author signed.
    const differs = copyDiffers(shown, record, at.did);
    if (differs.length > 0) {
        checks.set(`content-hash`, { check: `content-hash`, ok: false, value });
        return done(`the AppView's copy differs from the author's signed record: ${differs.join(`, `)}`, record, read);
    }
    return done(undefined, record, read);
};

const safeCid = (text: string): Uint8Array | undefined => {
    try {
        return parseCidString(text);
    } catch {
        // allow(silent-catch): a CID the AppView gave that does not parse matches nothing, which the check reports
        return undefined;
    }
};

const clip = (text: string | undefined): string | undefined => (text === undefined ? undefined : text.slice(0, DETAIL_MAX));
const hostOf = (url: string | undefined): string | undefined => (url === undefined ? undefined : new URL(url).host);

interface Unchecked {
    readonly status: `failed` | `pending`;
    readonly detail: string;
}
const unchecked = (did: string | undefined, via: string | undefined, { status, detail }: Unchecked, now: number): Proof => ({
    status,
    scheme: `atproto-repo`,
    signer: did,
    via,
    checks: [],
    detail: clip(detail),
    checkedAt: now,
});

const identityProblem = (error: Error | undefined): Unchecked => ({
    status: error instanceof IdentityError && error.reason === `invalid` ? `failed` : `pending`,
    detail: error?.message ?? `the DID did not resolve`,
});

interface Binding {
    readonly handle: string | undefined;
    readonly verified: boolean;
}

const bindingOf = async (claimed: string | undefined, identity: DidIdentity, deps: AtprotoDeps): Promise<Binding> => {
    const handle = claimed?.toLowerCase() ?? identity.handle;
    if (handle === undefined) {
        return { handle, verified: false };
    }
    try {
        return { handle, verified: await handleBelongs(handle, identity, deps) };
    } catch {
        // allow(silent-catch): a handle that could not be checked is only claimed; the proof says so
        return { handle, verified: false };
    }
};

interface Assembly {
    readonly repo: RepoCheck;
    readonly identity: DidIdentity;
    readonly binding: Binding;
    readonly now: number;
    readonly detail?: string | undefined;
}

const assemble = ({ repo, identity, binding, now, detail }: Assembly): Proof => {
    const { handle, verified } = binding;
    const claimedOnly = handle !== undefined && !verified ? `the handle ${handle} is only claimed: it does not point back at ${identity.did}` : undefined;
    return {
        status: repo.failure === undefined ? `verified` : `failed`,
        scheme: `atproto-repo`,
        signer: identity.did,
        binding: handle === undefined ? undefined : { kind: `handle`, value: handle, verified },
        via: hostOf(identity.pds),
        checks: [...repo.checks, ...(handle === undefined ? [] : [{ check: `handle` as const, ok: verified, value: handle }])],
        detail: clip(detail ?? repo.failure ?? claimedOnly),
        checkedAt: now,
    };
};

const ErrorBodySchema = z.object({ error: z.string().max(200) });

// The record's proof from the PDS: the CAR's bytes, or why there is none.
const fetchProof = async (identity: DidIdentity, at: AtUri, deps: AtprotoDeps): Promise<Uint8Array | Unchecked> => {
    if (identity.pds === undefined) {
        return { status: `failed`, detail: `the DID document names no https PDS` };
    }
    const query = new URLSearchParams({ did: at.did, collection: at.collection, rkey: at.rkey });
    let answer;
    try {
        answer = await deps.get(`${identity.pds}/xrpc/com.atproto.sync.getRecord?${query}`, { accept: `application/vnd.ipld.car`, limit: CAR_MAX_BYTES, signal: deps.signal });
    } catch (error) {
        return error instanceof ResponseTooLarge
            ? { status: `failed`, detail: `the PDS's proof is larger than ${CAR_MAX_BYTES / 1024} KB` }
            : { status: `pending`, detail: `could not reach the PDS: ${error instanceof Error ? error.message : `failed`}` };
    }
    // A 200 that is not a CAR is a proxy's or a captive portal's page, not the PDS's word: the network got in the way.
    if (answer.status === 200) {
        return answer.contentType.toLowerCase().startsWith(`application/vnd.ipld.car`) ? answer.bytes : { status: `pending`, detail: `the PDS answered ${answer.contentType.slice(0, 100) || `something`} where a CAR was asked for` };
    }
    const body = ErrorBodySchema.safeParse(safeJson(answer.bytes));
    return body.success && body.data.error === `RecordNotFound` ? { status: `failed`, detail: CHANGED } : { status: `pending`, detail: `the PDS answered HTTP ${answer.status}${body.success ? ` (${body.data.error})` : ``}` };
};

const safeJson = (bytes: Uint8Array): Json | undefined => {
    try {
        return z.json().parse(JSON.parse(Buffer.from(bytes).toString(`utf8`)));
    } catch {
        // allow(silent-catch): an error body that is not JSON says only its status
        return undefined;
    }
};

// Check one post the AppView showed against its author's repository.
export const verifyAtprotoPost = async (post: AtprotoPost, deps: AtprotoDeps): Promise<AtprotoVerdict> => {
    const now = deps.now?.() ?? Date.now();
    const at = parseAtUri(post.uri);
    if (at === undefined) {
        return { proof: unchecked(undefined, undefined, { status: `failed`, detail: `not an at:// record address` }, now) };
    }
    let identity: DidIdentity;
    try {
        identity = (await resolveDid(at.did, deps)).identity;
    } catch (error) {
        return { proof: unchecked(at.did, undefined, identityProblem(error instanceof Error ? error : undefined), now) };
    }
    const car = await fetchProof(identity, at, deps);
    if (!(car instanceof Uint8Array)) {
        return { proof: unchecked(at.did, hostOf(identity.pds), car, now) };
    }
    const repo = checkRepo({ at, cid: post.cid, car, key: identity.signingKey, shown: post.record });
    const proof = assemble({ repo, identity, binding: await bindingOf(post.handle, identity, deps), now });
    const original = repo.rev === undefined || repo.kept === undefined ? undefined : { uri: post.uri, cid: post.cid, did: at.did, rev: repo.rev, car: Buffer.from(repo.kept).toString(`base64`) };
    return { proof, original, record: repo.record };
};

const PendingPostSchema = z.object({ uri: z.string().max(8192), cid: z.string().max(128) });

// An item as the store holds it, as far as a check reads it.
export interface StoredItem {
    readonly record: NetworkRecord;
    readonly proof: Proof;
    readonly original?: Json | undefined;
}

// The post an item not yet checked names (the Bluesky bridge keeps the AppView's `{ uri, cid }` as its original), with the
// handle and the card it shows; undefined for an item that already holds its repository proof, or names no record.
export const pendingPost = ({ record, proof, original }: StoredItem): AtprotoPost | undefined => {
    const post = PendingPostSchema.safeParse(original);
    if (proof.scheme !== `atproto-repo` || !post.success || AtprotoOriginalSchema.safeParse(original).success) {
        return undefined;
    }
    return { ...post.data, handle: proof.binding?.kind === `handle` ? proof.binding.value : undefined, record };
};

export interface ReverifyAtprotoOptions {
    // The card as the item shows it, compared with the signed record again.
    readonly record: NetworkRecord;
    // The handle the item shows (its proof's binding); the DID document's first handle otherwise.
    readonly handle?: string | undefined;
    // The key the item was verified with before (its proof's signature check), to tell a rotation from a forgery.
    readonly previousKey?: string | undefined;
    // Fetch the DID document even when the cached one is younger than an hour.
    readonly refresh?: boolean | undefined;
}

const rotationDetail = (repo: RepoCheck, input: RepoInput, options: ReverifyAtprotoOptions): string | undefined => {
    if (!repo.signatureFailed) {
        return undefined;
    }
    const { previousKey } = options;
    if (previousKey !== undefined && previousKey !== input.key && checkRepo({ ...input, key: previousKey }).failure === undefined) {
        return `the account's signing key has rotated since this was read: the stored commit is signed by ${previousKey.slice(0, 60)}, which its DID document no longer lists`;
    }
    return `the stored commit's signature does not verify with the account's current key; the key may have rotated since this was read`;
};

// Run every offline step again on a stored proof, with the account's DID document as it is now.
export const reverifyAtproto = async (original: Json, deps: AtprotoDeps, options: ReverifyAtprotoOptions): Promise<Proof> => {
    const now = deps.now?.() ?? Date.now();
    const stored = AtprotoOriginalSchema.safeParse(original);
    const at = stored.success ? parseAtUri(stored.data.uri) : undefined;
    if (!stored.success || at === undefined || at.did !== stored.data.did) {
        return unchecked(undefined, undefined, { status: `failed`, detail: `the stored proof is unreadable` }, now);
    }
    let identity: DidIdentity;
    try {
        identity = (await resolveDid(at.did, deps, options.refresh === true)).identity;
    } catch (error) {
        return unchecked(at.did, undefined, identityProblem(error instanceof Error ? error : undefined), now);
    }
    const input = { at, cid: stored.data.cid, car: new Uint8Array(Buffer.from(stored.data.car, `base64`)), key: identity.signingKey, shown: options.record };
    const repo = checkRepo(input);
    return assemble({ repo, identity, binding: await bindingOf(options.handle, identity, deps), now, detail: rotationDetail(repo, input, options) });
};
