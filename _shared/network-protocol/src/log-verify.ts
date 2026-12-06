import { fromBase64, fromHex, sameBytes } from "./bytes.js";
import { type Checkpoint, type CheckpointFacts, type CheckpointVerifier, checkCheckpoint } from "./log-checkpoint.js";
import { type Entry, entryLeaf, type ServedEntry } from "./log-entry.js";
import { type Hash, rootOf, verifyConsistency, verifyInclusion } from "./merkle.js";
import { parseRecordKey, SELF } from "./record-key.js";
import { checkProfile, isConsensusTier, keyOf, keyRuleOf, type NetworkRecord } from "./records.js";
import { fail, pass, type Verdict } from "./verdict.js";

/* WHAT A READER CHECKS WITHOUT TRUSTING WHOEVER SERVED IT. Three questions, each answered from what was fetched, with no
   I/O here:
   - a range of a log (`checkRange`): every entry well formed and where it says, every erased position named by a later
     entry, and the leaves already held plus these hashing to the checkpoint's root; a follower calls it with what it
     held, a newcomer with nothing;
   - one record on its own (`checkBundle`): a checkpoint, the entry and its inclusion proof, which is what an indexer
     hands out, so a search result or a comment count's members verify without fetching the author's log (Atlas's
     self-verifying envelope, at the price of a proof instead of a signature per record);
   - a log growing (`checkAppend`): the newer checkpoint's tree extends the older one's. Both checkpoints being signed,
     a failure is evidence of equivocation the reader keeps.
   None of this says the content is true, or that the author showed every reader the same log: witnesses answer that. */

export interface CheckedEntry {
    readonly seq: number;
    readonly leaf: Hash;
    // Absent for an erased position.
    readonly entry?: Entry | undefined;
}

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

export const checkServedEntry = (served: ServedEntry): Verdict<CheckedEntry> => {
    if ("erased" in served) {
        const leaf = fromHex(served.leaf);
        return leaf === undefined ? fail(`entry ${served.seq}'s leaf is not a hash`) : pass({ seq: served.seq, leaf });
    }
    const { entry } = served;
    if (entry.seq !== served.seq) {
        return fail(`entry ${served.seq} says it is entry ${entry.seq}`);
    }
    if (entry.op === "put" && entry.record !== undefined) {
        const record = checkEntryRecord(entry.key, entry.record);
        if (!record.ok) {
            return fail(`entry ${served.seq}: ${record.reason}`);
        }
    }
    return pass({ seq: served.seq, leaf: entryLeaf(entry), entry });
};

// Whether an entry is a put of a consensus-tier record (records.ts CONSENSUS_TIER).
export const isConsensusTierEntry = (entry: Entry): boolean => entry.op === "put" && entry.record !== undefined && isConsensusTier(entry.record);

// Whether `entry` may erase what it names, given the earlier entries the checker holds by position: never a
// consensus-tier one. A host checks this before it appends; a witness, which holds every consensus-tier entry it
// certified, checks it on every range it reads.
export const checkErasures = (entry: Entry, held: (seq: number) => Entry | undefined): Verdict<Entry> => {
    const named = (entry.erases ?? []).find((seq) => {
        const earlier = held(seq);
        return earlier !== undefined && isConsensusTierEntry(earlier);
    });
    return named === undefined ? pass(entry) : fail(`entry ${entry.seq} erases entry ${named}, which is on the consensus tier`);
};

export interface RangeCheck {
    readonly entries: readonly CheckedEntry[];
    // Every leaf from 0 to the checkpoint's size: what the reader holds for the next range.
    readonly leaves: readonly Hash[];
    // The positions these entries erase, earlier ones the reader already holds included: copies it must drop.
    readonly erased: readonly number[];
}

// The entries from `known.length` up to the checkpoint's size, given the leaves the reader already verified, and any
// earlier entries it kept (`held`, by position), so an erasure of a consensus-tier entry it kept is refused too.
export const checkRange = (
    facts: CheckpointFacts,
    known: readonly Hash[],
    served: readonly ServedEntry[],
    held: (seq: number) => Entry | undefined = () => undefined,
): Verdict<RangeCheck> => {
    if (known.length + served.length !== facts.size || served.some((entry, at) => entry.seq !== known.length + at)) {
        return fail(`the log served entries ${known.length} to ${known.length + served.length - 1} in order for a checkpoint of ${facts.size}`);
    }
    const entries: CheckedEntry[] = [];
    for (const item of served) {
        const checked = checkServedEntry(item);
        if (!checked.ok) {
            return checked;
        }
        entries.push(checked.value);
    }
    const inRange = (seq: number): Entry | undefined => (seq >= known.length ? entries[seq - known.length]?.entry : held(seq));
    for (const checked of entries) {
        const erasures = checked.entry === undefined ? pass(undefined) : checkErasures(checked.entry, inRange);
        if (!erasures.ok) {
            return erasures;
        }
    }
    const erased = [...new Set(entries.flatMap((checked) => checked.entry?.erases ?? []))].toSorted((a, b) => a - b);
    const unexplained = entries.find((checked) => checked.entry === undefined && !erased.includes(checked.seq));
    if (unexplained !== undefined) {
        return fail(`entry ${unexplained.seq} is served erased, but no later entry erased it`);
    }
    const leaves = [...known, ...entries.map((checked) => checked.leaf)];
    return sameBytes(rootOf(leaves), facts.root) ? pass({ entries, leaves, erased }) : fail("the entries do not hash to the checkpoint's root");
};

// An entry with what proves it, handed out by a host or an indexer.
export interface Bundle {
    readonly address: string;
    readonly checkpoint: Checkpoint;
    readonly seq: number;
    readonly entry: Entry;
    // The inclusion proof, standard base64 hashes, from the leaf up.
    readonly proof: readonly string[];
}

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
    const checked = checkServedEntry({ seq: bundle.seq, entry: bundle.entry });
    if (!checked.ok) {
        return checked;
    }
    const proof = bundle.proof.map((hash) => fromBase64(hash));
    if (proof.some((hash) => hash?.length !== 32)) {
        return fail("the inclusion proof holds something other than hashes");
    }
    const hashes = proof.filter((hash): hash is Hash => hash !== undefined);
    return verifyInclusion(bundle.seq, head.value.size, checked.value.leaf, hashes, head.value.root)
        ? pass({ address: bundle.address, facts: head.value, entry: bundle.entry, leaf: checked.value.leaf })
        : fail(`entry ${bundle.seq} is not in the tree its checkpoint signed`);
};

// Whether `next` extends `previous`, by the consistency proof the log served (standard base64 hashes).
export const checkAppend = (previous: CheckpointFacts, next: CheckpointFacts, proof: readonly string[]): Verdict<CheckpointFacts> => {
    if (previous.origin !== next.origin) {
        return fail(`the checkpoints name two logs (${previous.origin}, ${next.origin})`);
    }
    if (next.size < previous.size) {
        return fail(`the log shrank from ${previous.size} to ${next.size}`);
    }
    const hashes = proof.map((hash) => fromBase64(hash));
    if (hashes.some((hash) => hash?.length !== 32)) {
        return fail("the consistency proof holds something other than hashes");
    }
    const path = hashes.filter((hash): hash is Hash => hash !== undefined);
    return verifyConsistency(previous.size, next.size, previous.root, next.root, path)
        ? pass(next)
        : fail(`the log at ${next.size} does not extend what it signed at ${previous.size}`);
};
