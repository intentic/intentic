import { sha256 } from "@noble/hashes/sha2.js";
import { toBase64, toHex, utf8 } from "./bytes.js";
import { type Checkpoint, type CheckpointSigner, type CheckpointVerifier, checkCheckpoint, originOf, signCheckpoint } from "./log-checkpoint.js";
import { type Entry, entryLeaf } from "./log-entry.js";
import { type Bundle, checkBundle } from "./log-verify.js";
import { type Hash, inclusionProof, rootOf } from "./merkle.js";

// A stand-in for the host's signature suite: the "signature" is SHA-256 over a secret and the body, which only the test
// can make. The protocol never sees a key, so this is all a verifier is to it.
const SECRET = "alice's key";
const seal = (body: string): string => toHex(sha256(utf8(`${SECRET}\n${body}`)));
const sign: CheckpointSigner = async ({ body }) => ({ sig: seal(body), fingerprint: "isk2:test" });
const verify: CheckpointVerifier = (checkpoint) => checkpoint.fingerprint === "isk2:test" && checkpoint.sig === seal(checkpoint.body);

const ADDRESS = "alice.example";
const AT = "2026-12-04T10:00:00.000Z";
const record = (type: string, fields: Record<string, unknown>) => ({ "@context": "https://schema.org", "@type": type, ...fields }) as const;

const leavesOf = (entries: readonly Entry[]): Hash[] => entries.map((entry) => entryLeaf(entry));
const checkpointOf = (leaves: readonly Hash[], address = ADDRESS): Promise<Checkpoint> =>
    signCheckpoint({ origin: originOf(address), size: leaves.length, root: rootOf(leaves), publishedAt: AT }, sign);

const post = (seq: number, text: string): Entry => ({ v: 2, seq, at: AT, op: "put", key: "SocialMediaPosting/3l2a", record: record("SocialMediaPosting", { text }) });
const ENTRIES: readonly Entry[] = [
    { v: 2, seq: 0, at: AT, op: "put", key: "Person/self", record: record("Person", { name: "Alice" }) },
    post(1, "first draft"),
    // An edit that also erases the draft's words.
    { ...post(2, "the corrected post"), erases: [1] },
];

describe("a checkpoint", () => {
    it("refuses one the author did not sign, or one for another log", async () => {
        const checkpoint = await checkpointOf(leavesOf(ENTRIES));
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
    const bundleOf = async (seq: number, entries = ENTRIES): Promise<Bundle> => {
        const leaves = leavesOf(entries);
        const entry = entries[seq] ?? post(seq, "");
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

    it("refuses an entry that says it is at another position, and one whose record breaks its profile", async () => {
        expect(await checkBundle({ ...(await bundleOf(2)), seq: 1 }, verify)).toEqual({ ok: false, reason: "entry 1 says it is entry 2" });
        const like: Entry = { v: 2, seq: 0, at: AT, op: "put", key: "LikeAction/0000", record: record("LikeAction", { object: { "@id": "inp://bob.example/Person/self" } }) };
        const checked = await checkBundle(await bundleOf(0, [like]), verify);
        expect(checked.ok ? undefined : checked.reason).toMatch(/^entry 0: /u);
    });
});
