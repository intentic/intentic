import { z } from "zod";
import { fromBase64 } from "./bytes.js";
import { type CheckpointFacts, CheckpointSchema, type CheckpointVerifier, checkCheckpoint } from "./log-checkpoint.js";
import { type Entry, EntrySchema, entryLeaf } from "./log-entry.js";
import { AddressSchema } from "./log-refs.js";
import { type Hash, verifyInclusion } from "./merkle.js";
import { parseRecordKey, SELF } from "./record-key.js";
import { checkProfile, keyOf, keyRuleOf, type NetworkRecord } from "./records.js";
import { fail, pass, type Verdict } from "./verdict.js";

/* ONE RECORD ON ITS OWN, CHECKED WITHOUT TRUSTING WHOEVER SERVED IT: a checkpoint, the entry and its inclusion proof (a
   bundle), which is what the network extension kept of an item it read from an intentic-network/2 log, so the item
   verifies again without its author's log. No I/O here. It does not say the content is true, or that the author showed
   every reader the same log. */

// The strict log names a record's key in its entry, where an envelope derives it from the record (records.ts keyOf). So
// an entry's key has to be one its record may sit at: of the record's type, `self` for a type an author has one of and
// for no other, and for an action taken once per target the key that target derives. A sealed record shows only its key.
const keyProblem = (key: string, record: NetworkRecord): string | undefined => {
    const parsed = parseRecordKey(key);
    if (parsed?.type === "Sealed") {
        return "a Sealed/ key holds sealed records only";
    }
    if (parsed === undefined || parsed.type !== record["@type"]) {
        return `a ${record["@type"]} cannot live at ${key}`;
    }
    const { type, rkey } = parsed;
    const rule = keyRuleOf(type);
    if (rule === "self") {
        return rkey === SELF ? undefined : `an author has one ${type}, at ${type}/${SELF}`;
    }
    if (rkey === SELF) {
        return `${type}/${SELF} is kept for the types an author has one of`;
    }
    return rule !== "target" || keyOf(record) === key ? undefined : `a ${type} lives at the key its target derives (${keyOf(record) ?? `${type}/?`})`;
};

const checkEntryRecord = (key: string, record: NetworkRecord): Verdict<NetworkRecord> => {
    const profiled = checkProfile(record);
    if (!profiled.ok) {
        return profiled;
    }
    const problem = keyProblem(key, record);
    return problem === undefined ? profiled : fail(problem);
};

// The leaf of an entry that says it is at `seq` and whose record may sit at its key.
const checkEntry = (seq: number, entry: Entry): Verdict<Hash> => {
    if (entry.seq !== seq) {
        return fail(`entry ${seq} says it is entry ${entry.seq}`);
    }
    if (entry.op === "put" && entry.record !== undefined) {
        const record = checkEntryRecord(entry.key, entry.record);
        if (!record.ok) {
            return fail(`entry ${seq}: ${record.reason}`);
        }
    }
    return pass(entryLeaf(entry));
};

const PROOF_MAX = 64;

// An entry with the checkpoint and inclusion proof that prove it, handed out by a host or an indexer.
export const BundleSchema = z.object({
    address: AddressSchema,
    checkpoint: CheckpointSchema,
    seq: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
    entry: EntrySchema,
    proof: z
        .array(z.string().regex(/^[A-Za-z0-9+/]{43}=$/u, "a SHA-256 hash in standard base64"))
        .max(PROOF_MAX)
        .describe("The inclusion proof, from the leaf up."),
});
export type Bundle = z.infer<typeof BundleSchema>;

export interface BundleCheck {
    readonly address: string;
    readonly facts: CheckpointFacts;
    readonly entry: Entry;
    readonly leaf: Hash;
}

export const checkBundle = async (bundle: Bundle, verify: CheckpointVerifier): Promise<Verdict<BundleCheck>> => {
    const head = await checkCheckpoint([bundle.address], bundle.checkpoint, verify);
    if (!head.ok) {
        return head;
    }
    const leaf = checkEntry(bundle.seq, bundle.entry);
    if (!leaf.ok) {
        return leaf;
    }
    const proof = bundle.proof.map((hash) => fromBase64(hash));
    if (proof.some((hash) => hash?.length !== 32)) {
        return fail("the inclusion proof holds something other than hashes");
    }
    const hashes = proof.filter((hash): hash is Hash => hash !== undefined);
    return verifyInclusion(bundle.seq, head.value.size, leaf.value, hashes, head.value.root)
        ? pass({ address: bundle.address, facts: head.value, entry: bundle.entry, leaf: leaf.value })
        : fail(`entry ${bundle.seq} is not in the tree its checkpoint signed`);
};
