import {
    type Bundle,
    type Checkpoint,
    CheckpointSchema,
    checkAppend,
    checkBundle,
    edgesOf,
    EntriesPageSchema,
    type Entry,
    parseCheckpointBody,
    parseRef,
    ProofSchema,
    fail,
    type NotifySchema,
    pass,
    sameBytes,
    toHex,
    type Verdict,
} from "@intentic/network-protocol";
import type { z } from "zod";
import { pinAuthor, verifierFor } from "./authors.js";
import { type NodeNet, V2_PREFIX } from "./node-net.js";
import { type NodeStore, wordsOf } from "./node-store.js";

/* A NOTIFY, TAKEN: "an entry of my log references a record of yours". The notify itself carries no trust. This node
   resolves the sender and pins its identity, reads the checkpoint, the entry and its inclusion proof from the sender's
   own doors, and checks the bundle against the pinned keys (`checkBundle`). It keeps the entry only when its leaf is the
   one notified and it concerns this node: one of its edges targets a record of this node's (an entry whose leaf matches,
   a key this log held, or this author), or it supersedes or deletes a key of that author's already indexed here. A
   checkpoint that does not extend the last one verified for that author holds the author: two signed histories are
   equivocation. Nothing is stored before every check passed. */

type Notify = z.infer<typeof NotifySchema>;

export interface IntakeDeps {
    readonly store: NodeStore;
    readonly net: NodeNet;
    // Every address this node answers to (its host, then its own domains): a reference to any of them is to this node.
    readonly ownAddresses: () => Promise<readonly string[]>;
    readonly now: () => number;
}

export type IntakeOutcome = { readonly ok: true; readonly stored: boolean; readonly key: string } | { readonly ok: false; readonly status: 400 | 409 | 422 | 502; readonly error: string };

const refuse = (status: 400 | 409 | 422 | 502, error: string): IntakeOutcome => ({ ok: false, status, error });

// Whether a reference names something of this node's: itself, an entry of its log as it is (position and leaf), or a
// key its log held.
const ownsTarget = (store: NodeStore, addresses: readonly string[], target: string): boolean => {
    const ref = parseRef(target);
    if (ref === undefined || !(`address` in ref) || !addresses.includes(ref.address)) {
        return false;
    }
    if (ref.kind === `entry`) {
        return store.own(ref.seq)?.leaf === ref.leaf;
    }
    return ref.kind === `author` || store.holdsKey(ref.key);
};

// The fetched answer read as `schema`, or why not.
const read = async <T>(net: NodeNet, host: string, path: string, schema: z.ZodType<T>, signal: AbortSignal): Promise<Verdict<T>> => {
    const answer = await net.get(host, path, signal);
    const door = path.slice(V2_PREFIX.length + 1);
    if (answer.status !== 200) {
        return fail(`its node answered HTTP ${answer.status} for ${door}`);
    }
    const parsed = schema.safeParse(answer.body);
    return parsed.success ? pass(parsed.data) : fail(`its node's ${door} is not what the protocol serves`);
};

// Whether `checkpoint` extends the last one verified for the author; a proof that fails holds the author.
const extendsLast = async (deps: IntakeDeps, from: string, host: string, checkpoint: Checkpoint, signal: AbortSignal): Promise<IntakeOutcome | undefined> => {
    const last = deps.store.authorCheckpoint(from);
    const before = last === undefined ? undefined : parseCheckpointBody(last.body);
    const now = parseCheckpointBody(checkpoint.body);
    if (before === undefined || now === undefined) {
        return undefined;
    }
    if (now.size < before.size) {
        return refuse(409, `its node served a checkpoint older than one already verified here (${now.size} < ${before.size}); try again later`);
    }
    if (now.size === before.size) {
        if (sameBytes(now.root, before.root)) {
            return undefined;
        }
        deps.store.holdAuthor(from, `it signed two different logs of ${now.size} entries`);
        return refuse(409, `its node signed two different logs of ${now.size} entries`);
    }
    const proof = await read(deps.net, host, `${V2_PREFIX}/log/proof/consistency?from=${before.size}&to=${now.size}`, ProofSchema, signal);
    if (!proof.ok) {
        return refuse(502, proof.reason);
    }
    const append = checkAppend(before, now, proof.value.proof);
    if (append.ok) {
        return undefined;
    }
    deps.store.holdAuthor(from, append.reason);
    return refuse(409, append.reason);
};

// The bundle for `seq` from the sender's own doors, or why it could not be read.
const fetchBundle = async (deps: IntakeDeps, from: string, host: string, seq: number, signal: AbortSignal): Promise<Bundle | IntakeOutcome> => {
    const checkpoint = await read(deps.net, host, `${V2_PREFIX}/log/checkpoint`, CheckpointSchema, signal);
    if (!checkpoint.ok) {
        return refuse(502, checkpoint.reason);
    }
    const size = parseCheckpointBody(checkpoint.value.body)?.size ?? 0;
    if (seq >= size) {
        return refuse(409, `entry ${seq} is not in the log its node signed (${size} entries)`);
    }
    const page = await read(deps.net, host, `${V2_PREFIX}/log/entries?start=${seq}&end=${seq + 1}`, EntriesPageSchema, signal);
    if (!page.ok) {
        return refuse(502, page.reason);
    }
    const served = page.value.entries[0];
    if (served === undefined || served.seq !== seq || !(`entry` in served)) {
        return refuse(409, `its node serves no entry ${seq} to read (erased, or missing)`);
    }
    const proof = await read(deps.net, host, `${V2_PREFIX}/log/proof/inclusion?index=${seq}&size=${size}`, ProofSchema, signal);
    if (!proof.ok) {
        return refuse(502, proof.reason);
    }
    return { address: from, checkpoint: checkpoint.value, seq, entry: served.entry, proof: proof.value.proof };
};

// Why this node does not index the entry, or undefined when it does.
const irrelevance = (deps: IntakeDeps, from: string, addresses: readonly string[], entry: Entry): string | undefined => {
    const latest = deps.store.foreignLatest(from, entry.key);
    if (latest !== undefined && latest.seq > entry.seq) {
        return `a later entry at ${entry.key} is already indexed here`;
    }
    const supersedes = latest?.indexed === true;
    if (entry.op === `del`) {
        return supersedes ? undefined : `it removes nothing this node indexed`;
    }
    const mine = entry.record !== undefined && edgesOf(entry.record).some((edge) => ownsTarget(deps.store, addresses, edge.target));
    return mine || supersedes ? undefined : `it references none of this node's records`;
};

export const takeNotify = async (deps: IntakeDeps, notify: Notify, signal: AbortSignal): Promise<IntakeOutcome> => {
    const addresses = await deps.ownAddresses();
    if (addresses.includes(notify.from)) {
        return refuse(400, `a node does not notify itself`);
    }
    const held = deps.store.foreign(notify.from, notify.seq);
    if (held !== undefined) {
        return held.leaf === notify.leaf ? { ok: true, stored: false, key: held.key } : refuse(409, `entry ${notify.seq} of ${notify.from}'s log is indexed here with another leaf`);
    }
    const pinned = await pinAuthor(deps.net, deps.store, notify.from, deps.now(), false);
    if (!pinned.ok) {
        return refuse(pinned.status, pinned.reason);
    }
    const { host, document } = pinned.author;
    const bundle = await fetchBundle(deps, notify.from, host, notify.seq, signal);
    if (`ok` in bundle) {
        return bundle;
    }
    const verdict = await checkBundle(bundle, verifierFor(document));
    if (!verdict.ok) {
        return refuse(422, verdict.reason);
    }
    if (toHex(verdict.value.leaf) !== notify.leaf) {
        return refuse(409, `entry ${notify.seq} of ${notify.from}'s log is not the one notified (its leaf differs)`);
    }
    const unrelated = irrelevance(deps, notify.from, addresses, bundle.entry);
    if (unrelated !== undefined) {
        return refuse(422, unrelated);
    }
    const extension = await extendsLast(deps, notify.from, host, bundle.checkpoint, signal);
    if (extension !== undefined) {
        return extension;
    }
    const { entry } = bundle;
    const record = entry.op === `put` ? entry.record : undefined;
    deps.store.transaction(() => {
        deps.store.pin(notify.from, host, document, deps.now());
        deps.store.acceptForeign(entry, {
            address: notify.from,
            leaf: notify.leaf,
            checkpoint: bundle.checkpoint,
            proof: bundle.proof,
            at: deps.now(),
            latest: true,
            indexing: { edges: record === undefined ? [] : edgesOf(record), words: record === undefined ? undefined : wordsOf(record) },
        });
        deps.store.setAuthorCheckpoint(notify.from, bundle.checkpoint);
    });
    return { ok: true, stored: true, key: entry.key };
};
