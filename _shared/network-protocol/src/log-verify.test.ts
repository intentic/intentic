import { sha256 } from "@noble/hashes/sha2.js";
import { toBase64, toHex, utf8 } from "./bytes.js";
import { type Checkpoint, type CheckpointSigner, type CheckpointVerifier, checkCheckpoint, originOf, parseCheckpointBody, signCheckpoint } from "./log-checkpoint.js";
import { type Entry, entryDigest, entryLeaf, type ServedEntry } from "./log-entry.js";
import { currentRecords } from "./log-state.js";
import { type Bundle, checkAppend, checkBundle, checkErasures, checkRange } from "./log-verify.js";
import { consistencyProof, type Hash, inclusionProof, rootOf } from "./merkle.js";
import { targetRkey } from "./record-key.js";

// A stand-in for the host's signature suite: the "signature" is SHA-256 over a secret and the body, which only the test
// can make. The protocol never sees a key, so this is all a verifier is to it.
const SECRET = "alice's key";
const seal = (body: string): string => toHex(sha256(utf8(`${SECRET}\n${body}`)));
const sign: CheckpointSigner = async ({ body }) => ({ sig: seal(body), fingerprint: "isk2:test" });
const verify: CheckpointVerifier = (checkpoint) => checkpoint.fingerprint === "isk2:test" && checkpoint.sig === seal(checkpoint.body);

const ADDRESS = "alice.example";
const AT = "2026-12-04T10:00:00.000Z";
const record = (type: string, fields: Record<string, unknown>) => ({ "@context": "https://schema.org", "@type": type, ...fields }) as const;

// An author's log as a host keeps it: the entries, and what it serves at each position.
const buildLog = (entries: readonly Entry[]) => {
    const erased = new Set(entries.flatMap((entry) => entry.erases ?? []));
    const leaves = entries.map((entry) => entryLeaf(entry));
    const served: ServedEntry[] = entries.map((entry, seq) => (erased.has(seq) ? { seq, erased: true, leaf: toHex(leaves[seq] ?? new Uint8Array()) } : { seq, entry }));
    return { leaves, served };
};
const checkpointOf = (leaves: readonly Hash[], address = ADDRESS): Promise<Checkpoint> =>
    signCheckpoint({ origin: originOf(address), size: leaves.length, root: rootOf(leaves), publishedAt: AT }, sign);

const post = (seq: number, text: string): Entry => ({ v: 2, seq, at: AT, op: "put", key: "SocialMediaPosting/3l2a", record: record("SocialMediaPosting", { text }) });
const ENTRIES: readonly Entry[] = [
    { v: 2, seq: 0, at: AT, op: "put", key: "Person/self", record: record("Person", { name: "Alice" }) },
    post(1, "first draft"),
    // An edit that also erases the draft's words.
    { ...post(2, "the corrected post"), erases: [1] },
];

describe("a log range", () => {
    it("verifies a whole log, erased draft included, and says what is current", async () => {
        const { leaves, served } = buildLog(ENTRIES);
        const head = await checkCheckpoint([ADDRESS], await checkpointOf(leaves), verify);
        if (!head.ok) {
            throw new Error(head.reason);
        }
        const range = checkRange(head.value, [], served);
        expect(range.ok && range.value.erased).toEqual([1]);
        const current = range.ok ? currentRecords(range.value.entries) : new Map();
        expect([...current.keys()]).toEqual(["Person/self", "SocialMediaPosting/3l2a"]);
        expect(current.get("SocialMediaPosting/3l2a")?.record).toMatchObject({ text: "the corrected post" });
    });

    it("verifies only the new entries for a reader that held the start", async () => {
        const { leaves, served } = buildLog(ENTRIES);
        const facts = parseCheckpointBody((await checkpointOf(leaves)).body);
        const range = facts === undefined ? undefined : checkRange(facts, leaves.slice(0, 2), served.slice(2));
        expect(range?.ok && range.value.leaves.length).toBe(3);
    });

    it("refuses an erased position no later entry erased", async () => {
        const entries = [ENTRIES[0], post(1, "kept")].filter((entry): entry is Entry => entry !== undefined);
        const { leaves } = buildLog(entries);
        const facts = parseCheckpointBody((await checkpointOf(leaves)).body);
        const served: ServedEntry[] = [{ seq: 0, entry: entries[0] ?? post(0, "") }, { seq: 1, erased: true, leaf: toHex(leaves[1] ?? new Uint8Array()) }];
        expect(facts === undefined ? undefined : checkRange(facts, [], served)).toEqual({ ok: false, reason: "entry 1 is served erased, but no later entry erased it" });
    });

    it("refuses an erasure of a consensus-tier entry, seen in the range or held from before", async () => {
        const burn: Entry = { v: 2, seq: 1, at: AT, op: "put", key: "BurnAction/3l2a", record: record("BurnAction", { additionalType: "intentic-ledger/1" }) };
        const entries: readonly Entry[] = [ENTRIES[0] ?? burn, burn, { ...post(2, "oops"), erases: [1] }];
        const leaves = entries.map((entry) => entryLeaf(entry));
        const facts = parseCheckpointBody((await checkpointOf(leaves)).body);
        const unerased: ServedEntry[] = entries.map((entry, seq) => ({ seq, entry }));
        const refusal = { ok: false, reason: "entry 2 erases entry 1, which is on the consensus tier" };
        expect(facts === undefined ? undefined : checkRange(facts, [], unerased)).toEqual(refusal);
        const { served } = buildLog(entries);
        expect(facts === undefined ? undefined : checkRange(facts, leaves.slice(0, 2), served.slice(2), (seq) => entries[seq])).toEqual(refusal);
        expect(checkErasures({ ...post(2, "fine"), erases: [0] }, (seq) => entries[seq]).ok).toBe(true);
    });

    it("refuses an entry changed after the checkpoint", async () => {
        const { leaves, served } = buildLog(ENTRIES);
        const facts = parseCheckpointBody((await checkpointOf(leaves)).body);
        const tampered = served.map((item) => (item.seq === 0 && "entry" in item ? { seq: 0, entry: { ...item.entry, record: record("Person", { name: "Mallory" }) } } : item));
        expect(facts === undefined ? undefined : checkRange(facts, [], tampered)).toEqual({ ok: false, reason: "the entries do not hash to the checkpoint's root" });
    });

    it("refuses an entry whose record breaks its profile", async () => {
        const bad: Entry = { v: 2, seq: 0, at: AT, op: "put", key: "LikeAction/0000", record: record("LikeAction", { object: { "@id": "inp://bob.example/Person/self" } }) };
        const { leaves, served } = buildLog([bad]);
        const facts = parseCheckpointBody((await checkpointOf(leaves)).body);
        const range = facts === undefined ? undefined : checkRange(facts, [], served);
        expect(range?.ok).toBe(false);
    });
});

describe("a checkpoint", () => {
    it("refuses one the author did not sign, or one for another log", async () => {
        const { leaves } = buildLog(ENTRIES);
        const checkpoint = await checkpointOf(leaves);
        expect(await checkCheckpoint([ADDRESS], { ...checkpoint, sig: seal("another body") }, verify)).toEqual({
            ok: false,
            reason: "the checkpoint's signature does not verify against the author's identity",
        });
        expect(await checkCheckpoint(["bob.example"], checkpoint, verify)).toEqual({ ok: false, reason: `the checkpoint names another log (${originOf(ADDRESS)})` });
    });

    it("never reads a version 1 checkpoint as one of these", async () => {
        const body = `${ADDRESS}/intentic.network\n0\n${toBase64(rootOf([]))}\npublished ${AT}\n`;
        expect((await checkCheckpoint([ADDRESS], { body, sig: seal(body), fingerprint: "isk2:test" }, verify)).ok).toBe(false);
    });
});

describe("one record on its own", () => {
    const bundleOf = async (seq: number): Promise<Bundle> => {
        const { leaves } = buildLog(ENTRIES);
        const entry = ENTRIES[seq] ?? post(seq, "");
        return { address: ADDRESS, checkpoint: await checkpointOf(leaves), seq, entry, proof: inclusionProof(seq, leaves).map((hash) => toBase64(hash)) };
    };

    it("verifies against its checkpoint with no other entry", async () => {
        const checked = await checkBundle(await bundleOf(2), verify);
        expect(checked.ok && checked.value.entry.key).toBe("SocialMediaPosting/3l2a");
    });

    it("refuses a bundle whose entry is not the one at that position", async () => {
        const bundle = await bundleOf(2);
        expect(await checkBundle({ ...bundle, entry: post(2, "words the author never wrote") }, verify)).toEqual({ ok: false, reason: "entry 2 is not in the tree its checkpoint signed" });
    });
});

describe("a log growing", () => {
    it("accepts a checkpoint that extends the last one, and calls a rewritten one what it is", async () => {
        const { leaves } = buildLog(ENTRIES);
        const before = parseCheckpointBody((await checkpointOf(leaves.slice(0, 2))).body);
        const after = parseCheckpointBody((await checkpointOf(leaves)).body);
        const like: Entry = { v: 2, seq: 2, at: AT, op: "put", key: `LikeAction/${targetRkey("https://example.com/")}`, record: record("LikeAction", { object: { "@id": "https://example.com/" } }) };
        const forked = [...leaves.slice(0, 1), entryLeaf(post(1, "another history")), entryLeaf(like)];
        const rewritten = parseCheckpointBody((await checkpointOf(forked)).body);
        if (before === undefined || after === undefined || rewritten === undefined) {
            throw new Error("the checkpoints did not parse");
        }
        expect(checkAppend(before, after, consistencyProof(2, leaves).map((hash) => toBase64(hash))).ok).toBe(true);
        expect(checkAppend(before, rewritten, consistencyProof(2, forked).map((hash) => toBase64(hash)))).toEqual({ ok: false, reason: "the log at 3 does not extend what it signed at 2" });
        expect(checkAppend(after, before, [])).toEqual({ ok: false, reason: "the log shrank from 3 to 2" });
    });
});

describe("what a person approves", () => {
    it("names what the author chose, not where the log put it", () => {
        const entry = ENTRIES[2] ?? post(2, "");
        expect(entryDigest(entry)).toBe(entryDigest({ ...entry, seq: 99, at: "2027-01-01T00:00:00.000Z" }));
        expect(entryDigest(entry)).not.toBe(entryDigest({ ...entry, erases: undefined }));
    });
});
