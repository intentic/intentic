import {
    type Checkpoint,
    type CheckpointSigner,
    checkRecord,
    type Edge,
    edgesOf,
    type Entry,
    type EntryChoice,
    entryLeaf,
    EntrySchema,
    type Json,
    type NetworkRecord,
    originOf,
    rootOf,
    signCheckpoint,
    toHex,
} from "@intentic/network-protocol";
import { type NodeStore, wordsOf } from "./node-store.js";

/* THE NODE'S OWN LOG, WRITTEN ONE ENTRY AT A TIME. Behind one lock, so an entry's seq is the log's size when it is
   signed: the entry is built and checked (its shape, its record against its profile), its leaf computed, the tree's new
   root signed as a checkpoint through the host's signer (`api.identity.sign("log.checkpoint", { body })`), and only then
   are the entry, the erasures it names and the checkpoint written, together. A signer that fails leaves the log as it
   was. Each new checkpoint is told to whoever listens (the log/stream door). */

export interface WriterDeps {
    readonly store: NodeStore;
    readonly sign: CheckpointSigner;
    // This node's address: its log's origin is originOf(address), and its own records are indexed under it.
    readonly address: () => Promise<string>;
    readonly now: () => number;
}

// What one append wrote, and the edges its key held before it (what a del took away, whom an edit stopped naming).
export interface Appended {
    readonly entry: Entry;
    readonly leaf: string;
    readonly checkpoint: Checkpoint;
    readonly replaced: readonly Edge[];
}

export type Choice = EntryChoice & { readonly cosign?: Json | undefined };

// An entry as it is assembled, before the schema checks it.
interface EntryDraft {
    readonly v: 2;
    readonly seq: number;
    readonly at: string;
    readonly op: Entry[`op`];
    readonly key: string;
    record?: NetworkRecord;
    erases?: number[];
    cosign?: Json;
}

// The entry for a choice at `seq`, every absent field left out (canonical JSON refuses an undefined member).
const entryOf = (choice: Choice, seq: number, at: string): Entry => {
    const entry: EntryDraft = { v: 2, seq, at, op: choice.op, key: choice.key };
    if (choice.record !== undefined) {
        entry.record = choice.record;
    }
    if (choice.erases !== undefined) {
        entry.erases = [...choice.erases];
    }
    if (choice.cosign !== undefined) {
        entry.cosign = choice.cosign;
    }
    const parsed = EntrySchema.safeParse(entry);
    if (!parsed.success) {
        throw new Error(`not a log entry: ${parsed.error.issues[0]?.message ?? `malformed`}`);
    }
    if (choice.op === `put` && choice.record !== undefined) {
        const record = checkRecord(choice.key, choice.record);
        if (!record.ok) {
            throw new Error(record.reason);
        }
    }
    return parsed.data;
};

export const createWriter = (deps: WriterDeps) => {
    const { store } = deps;
    const listeners = new Set<(checkpoint: Checkpoint) => void>();
    let chain: Promise<unknown> = Promise.resolve();
    const serial = <T>(run: () => Promise<T>): Promise<T> => {
        const next = chain.then(run, run);
        // allow(silent-catch): the caller of `next` hears its failure; the chain only orders the appends after it
        chain = next.catch(() => undefined);
        return next;
    };

    const append = (choice: Choice): Promise<Appended> =>
        serial(async () => {
            const address = await deps.address();
            const seq = store.size();
            const now = deps.now();
            const entry = entryOf(choice, seq, new Date(now).toISOString());
            const leaf = entryLeaf(entry);
            const root = rootOf([...store.leaves(seq), leaf]);
            const checkpoint = await signCheckpoint({ origin: originOf(address), size: seq + 1, root, publishedAt: new Date(now).toISOString() }, deps.sign);
            const replaced = store.edgesOf(address, entry.key);
            const record = entry.op === `put` ? entry.record : undefined;
            store.appendOwn(address, entry, toHex(leaf), checkpoint, now, { edges: record === undefined ? [] : edgesOf(record), words: record === undefined ? undefined : wordsOf(record) });
            for (const listener of listeners) {
                listener(checkpoint);
            }
            return { entry, leaf: toHex(leaf), checkpoint, replaced };
        });

    return {
        append,
        // Each checkpoint signed from now on; disposing stops hearing.
        onCheckpoint: (listener: (checkpoint: Checkpoint) => void): (() => void) => {
            listeners.add(listener);
            return () => listeners.delete(listener);
        },
    };
};

export type Writer = ReturnType<typeof createWriter>;
