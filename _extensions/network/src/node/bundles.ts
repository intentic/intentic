import { type Bundle, type Hash, inclusionProof, parseCheckpointBody, toBase64 } from "@intentic/network-protocol";
import type { After, IndexRow, NodeStore } from "./node-store.js";

/* WHAT AN INDEX HANDS OUT: every item a bundle that verifies on its own (log-verify.ts `checkBundle`). An own entry is
   proven against the latest checkpoint with an inclusion proof computed from the own log; a foreign one is handed out
   exactly as it was verified, with the checkpoint and proof it came with. An erased position, own or foreign, has no
   words to hand out and is left out. */

export type Bundler = (address: string, seq: number) => Bundle | undefined;

// One bundler per answer: the own log's checkpoint and leaves are read once, however many own entries it holds.
export const bundlerFor = (store: NodeStore, ownAddresses: readonly string[]): Bundler => {
    const primary = ownAddresses[0] ?? ``;
    let head: { readonly checkpoint: NonNullable<ReturnType<NodeStore[`checkpoint`]>>; readonly size: number; readonly leaves: Hash[] } | undefined;
    const ownHead = () => {
        if (head === undefined) {
            const checkpoint = store.checkpoint();
            const size = checkpoint === undefined ? undefined : parseCheckpointBody(checkpoint.body)?.size;
            head = checkpoint === undefined || size === undefined ? undefined : { checkpoint, size, leaves: store.leaves(size) };
        }
        return head;
    };
    return (address, seq) => {
        if (ownAddresses.includes(address)) {
            const current = ownHead();
            const row = store.own(seq);
            if (current === undefined || row?.entry === undefined || seq >= current.size) {
                return undefined;
            }
            return { address: primary, checkpoint: current.checkpoint, seq, entry: row.entry, proof: inclusionProof(seq, current.leaves).map((hash) => toBase64(hash)) };
        }
        const row = store.foreign(address, seq);
        return row?.entry === undefined ? undefined : { address, checkpoint: row.checkpoint, seq, entry: row.entry, proof: row.proof };
    };
};

// A page's cursor: the time and row of its last item, which the next page starts strictly after.
const cursorOf = (row: Pick<IndexRow, `at` | `id`>): string => `${row.at}_${row.id}`;
export const afterOf = (cursor: string | undefined): After | undefined => {
    const cut = cursor?.lastIndexOf(`_`) ?? -1;
    const id = Number(cursor?.slice(cut + 1));
    return cursor === undefined || cut < 1 || !Number.isSafeInteger(id) ? undefined : { at: cursor.slice(0, cut), id };
};

// The bundles for a page of rows read one past `limit`, and the cursor when there is more.
export const pageOf = (rows: readonly IndexRow[], limit: number, bundle: Bundler): { readonly items: Bundle[]; readonly cursor?: string } => {
    const shown = rows.slice(0, limit);
    const items = shown.flatMap((row) => bundle(row.address, row.seq) ?? []);
    const last = shown.at(-1);
    return rows.length > limit && last !== undefined ? { items, cursor: cursorOf(last) } : { items };
};
