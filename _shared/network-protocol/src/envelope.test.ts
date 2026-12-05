import { verifyExtensionPayload } from "@intentic/sandbox-contract/s2s";
import { keyIdOf } from "./author-id.js";
import {
    approvalDigest,
    buildEnvelope,
    checkEnvelope,
    checkEnvelopeErasures,
    checkErased,
    type CheckedEnvelope,
    type Envelope,
    type EnvelopeDraft,
    envelopeId,
    EnvelopeSchema,
    stubOf,
} from "./envelope.js";
import { erasedSlots, latestVersions, liveRecords, slotKey, supersedes } from "./envelope-state.js";
import { at, authorFor, deviceKeyOf, keySetFor, logOf, signerFor, verify } from "./identity.testing.js";
import { type KeyLogState, nextStatement, signStatement } from "./key-log.js";
import { targetRkey, timeRkey } from "./record-key.js";
import type { NetworkRecord } from "./records.js";
import { formatReference } from "./refs.js";

const alice = keySetFor("alice");
const laptop = keySetFor("alice laptop");
const bob = keySetFor("bob");
const ALICE = keyIdOf(alice.public.hsig) ?? "";
const LAPTOP = keyIdOf(laptop.public.hsig) ?? "";
const BOB = keyIdOf(bob.public.hsig) ?? "";

const record = (type: string, fields: Record<string, NetworkRecord[string]>): NetworkRecord => ({ "@context": "https://schema.org", "@type": type, ...fields });
const POST_KEY = `SocialMediaPosting/${timeRkey(Date.parse("2026-12-05T10:00:00Z"), 1)}`;
const post = record("SocialMediaPosting", { text: "hello, network" });

const draft = (fields: Partial<EnvelopeDraft>): EnvelopeDraft => ({ author: ALICE, signer: ALICE, n: 1, at: at(1), op: "put", key: POST_KEY, record: post, ...fields });
const checked = (envelope: Envelope, state: KeyLogState): CheckedEnvelope => {
    const result = checkEnvelope(envelope, state, verify);
    if (!result.ok) {
        throw new Error(result.reason);
    }
    return result.value;
};

const { log: aliceLog } = await authorFor(alice);
const { log: bobLog } = await authorFor(bob);

describe("an envelope", () => {
    it("is signed on its own, as api.identity.sign signs, and verifies against the author's key log alone", async () => {
        const envelope = await buildEnvelope(draft({}), signerFor(alice));
        expect(envelope.head).toMatchObject({ v: 3, author: ALICE, signer: ALICE, n: 1, op: "put", key: POST_KEY });
        expect(envelope.head.body).toMatch(/^[0-9a-f]{64}$/u);
        expect(verifyExtensionPayload("intentic.network", "envelope", envelope.head, { hsig: envelope.sig }, alice.public)).toBe(true);
        const result = checkEnvelope(EnvelopeSchema.parse(JSON.parse(JSON.stringify(envelope))), aliceLog.state, verify);
        expect(result.ok && result.value).toEqual({ id: envelopeId(envelope), envelope, lane: "public" });
    });

    it("refuses one whose record, head or signer is not what was signed, or that another author's log is asked about", async () => {
        const envelope = await buildEnvelope(draft({}), signerFor(alice));
        expect(checkEnvelope({ ...envelope, record: { ...post, text: "edited in transit" } }, aliceLog.state, verify)).toEqual({ ok: false, reason: "what it carries is not the body it signed" });
        expect(checkEnvelope({ ...envelope, head: { ...envelope.head, n: 2 } }, aliceLog.state, verify)).toEqual({ ok: false, reason: "its signature does not verify" });
        expect(checkEnvelope(envelope, bobLog.state, verify).ok).toBe(false);
        const byStranger = await buildEnvelope(draft({ signer: BOB }), signerFor(bob));
        expect(checkEnvelope(byStranger, aliceLog.state, verify)).toEqual({ ok: false, reason: "it is signed by a key the author's key log never added" });
    });

    it("holds its record to its key and profile, and names authors by key rather than by host", async () => {
        const misplaced = await buildEnvelope(draft({ key: "Article/3l2a" }), signerFor(alice));
        expect(checkEnvelope(misplaced, aliceLog.state, verify)).toEqual({ ok: false, reason: "a SocialMediaPosting cannot live at Article/3l2a" });
        const reply = (parent: string) => record("Comment", { text: "agreed", parentItem: { "@id": parent } });
        const viaHost = await buildEnvelope(draft({ key: "Comment/3l2a", record: reply(`inp://bob.example/7/${"cd".repeat(32)}`) }), signerFor(alice));
        expect(checkEnvelope(viaHost, aliceLog.state, verify)).toEqual({
            ok: false,
            reason: `its Comment.parentItem names a host (inp://bob.example/7/${"cd".repeat(32)}); an envelope names authors by author id`,
        });
        const viaKey = await buildEnvelope(draft({ key: "Comment/3l2a", record: reply(formatReference({ kind: "envelope", author: BOB, id: "ab".repeat(32) })) }), signerFor(alice));
        expect(checkEnvelope(viaKey, aliceLog.state, verify).ok).toBe(true);
    });

    it("parses only a well-formed one: a put carries its body, a del carries nothing", async () => {
        const envelope = await buildEnvelope(draft({}), signerFor(alice));
        expect(EnvelopeSchema.safeParse({ ...envelope, record: undefined }).success).toBe(false);
        expect(EnvelopeSchema.safeParse({ ...envelope, head: { ...envelope.head, op: "del" } }).success).toBe(false);
        expect(EnvelopeSchema.safeParse({ ...envelope, head: { ...envelope.head, n: 0 } }).success).toBe(false);
        expect(EnvelopeSchema.safeParse({ ...envelope, head: { ...envelope.head, at: "2026-12-05T10:00:00Z" } }).success).toBe(false);
        const del = await buildEnvelope(draft({ op: "del", n: 2 }), signerFor(alice));
        expect(del.head.body).toBeUndefined();
        expect(EnvelopeSchema.safeParse({ ...del, record: post }).success).toBe(false);
        expect(checkEnvelope(del, aliceLog.state, verify).ok).toBe(true);
    });

    it("stands while its count is within the bound its key left with, and is void past it", async () => {
        const { genesis, log } = await authorFor(alice);
        const add = await signStatement(nextStatement(log.state, at(5), { op: "add", key: deviceKeyOf(laptop), signer: ALICE }), signerFor(alice));
        const withLaptop = logOf(ALICE, [genesis, add]);
        const retire = await signStatement(nextStatement(withLaptop.state, at(9), { op: "remove", key: ALICE, upTo: 3, sealedUpTo: 0, signer: LAPTOP }), signerFor(laptop));
        const state = logOf(ALICE, [genesis, add, retire]).state;
        expect(checkEnvelope(await buildEnvelope(draft({ n: 3 }), signerFor(alice)), state, verify).ok).toBe(true);
        expect(checkEnvelope(await buildEnvelope(draft({ n: 4 }), signerFor(alice)), state, verify)).toEqual({ ok: false, reason: "its signer left the author's key log before count 4 on the public lane" });
        expect(checkEnvelope(await buildEnvelope(draft({ signer: LAPTOP, n: 1 }), signerFor(laptop)), state, verify).ok).toBe(true);
    });

    it("keeps a field this version does not know inside an erasure, so a later version's signature still verifies", async () => {
        const signed = await buildEnvelope(draft({ op: "del", n: 2, erases: [{ signer: ALICE, n: 1, reason: "a later version's field" }]}), signerFor(alice));
        const parsed = EnvelopeSchema.parse(JSON.parse(JSON.stringify(signed)));
        expect(parsed.head.erases?.[0]).toEqual({ signer: ALICE, n: 1, reason: "a later version's field" });
        expect(checkEnvelope(parsed, aliceLog.state, verify).ok).toBe(true);
    });
});

describe("supersession", () => {
    it("makes the version with the later signed time current, ties going to the greater id", async () => {
        const first = checked(await buildEnvelope(draft({ key: "Person/self", record: record("Person", { name: "Alice" }), at: at(1) }), signerFor(alice)), aliceLog.state);
        const second = checked(await buildEnvelope(draft({ key: "Person/self", record: record("Person", { name: "Alice B." }), n: 2, at: at(2) }), signerFor(alice)), aliceLog.state);
        const sameTime = checked(await buildEnvelope(draft({ key: "Person/self", record: record("Person", { name: "Alice C." }), n: 3, at: at(2) }), signerFor(alice)), aliceLog.state);
        expect(supersedes(second, first)).toBe(true);
        expect(supersedes(sameTime, second)).toBe(sameTime.id > second.id);
        const key = formatReference({ kind: "record", author: ALICE, key: "Person/self" });
        const winner = sameTime.id > second.id ? sameTime : second;
        expect(latestVersions([sameTime, first, second]).get(key)?.id).toBe(winner.id);
        expect(liveRecords([second, first, sameTime]).get(key)?.record).toEqual(winner.envelope.record);
    });

    it("lets a later del take the record away, devices' counters apart", async () => {
        const like = record("LikeAction", { object: { "@id": formatReference({ kind: "envelope", author: BOB, id: "ab".repeat(32) }) } });
        const key = `LikeAction/${targetRkey(formatReference({ kind: "envelope", author: BOB, id: "ab".repeat(32) }))}`;
        const put = checked(await buildEnvelope(draft({ key, record: like, at: at(1), n: 9 }), signerFor(alice)), aliceLog.state);
        const unlike = checked(await buildEnvelope(draft({ key, op: "del", at: at(5), n: 2 }), signerFor(alice)), aliceLog.state);
        expect(liveRecords([put, unlike]).size).toBe(0);
        expect(liveRecords([put]).size).toBe(1);
    });
});

describe("erasure", () => {
    it("serves a stub in place of an erased envelope, explained by the del that names its count", async () => {
        const original = checked(await buildEnvelope(draft({ n: 1 }), signerFor(alice)), aliceLog.state);
        const del = checked(await buildEnvelope(draft({ op: "del", n: 2, at: at(9), erases: [{ signer: ALICE, n: 1 }] }), signerFor(alice)), aliceLog.state);
        const stub = stubOf(original.envelope, del.id);
        expect(stub).toEqual({ erased: { author: ALICE, signer: ALICE, n: 1 }, by: del.id });
        expect(checkErased(stub, del)).toEqual({ ok: true, value: stub });
        expect(checkErased({ ...stub, erased: { ...stub.erased, n: 7 } }, del)).toEqual({ ok: false, reason: `its eraser does not name count 7 of ${ALICE}` });
        expect(checkErased(stub, original).ok).toBe(false);
        expect(erasedSlots([del]).get(slotKey(ALICE, { signer: ALICE, n: 1 }))).toBe(del.id);
    });

    it("refuses to name itself, or the same count twice", async () => {
        const self = await buildEnvelope(draft({ op: "del", n: 2, erases: [{ signer: ALICE, n: 2 }] }), signerFor(alice));
        expect(EnvelopeSchema.safeParse(self).success).toBe(false);
        const twice = await buildEnvelope(draft({ op: "del", n: 3, erases: [{ signer: ALICE, n: 1 }, { signer: ALICE, n: 1 }] }), signerFor(alice));
        expect(EnvelopeSchema.safeParse(twice).success).toBe(false);
    });

    it("never erases a consensus-tier record", async () => {
        const burn = record("BurnAction", { additionalType: "intentic-ledger/1", amount: { value: 1 } });
        const held = await buildEnvelope(draft({ key: "BurnAction/3l2a", record: burn, n: 1 }), signerFor(alice));
        const eraser = await buildEnvelope(draft({ op: "del", key: "BurnAction/3l2a", n: 2, erases: [{ signer: ALICE, n: 1 }] }), signerFor(alice));
        expect(checkEnvelopeErasures(eraser, () => [held])).toEqual({ ok: false, reason: `it erases count 1 of ${ALICE}, which is on the consensus tier` });
        expect(checkEnvelopeErasures(eraser, () => []).ok).toBe(true);
    });
});

describe("approval", () => {
    it("digests what a person approves without the key, count and clock the device takes at signing, and keeps a cosign inside what is signed", async () => {
        const first = await buildEnvelope(draft({ n: 1, at: at(1) }), signerFor(alice));
        const later = await buildEnvelope(draft({ n: 9, at: at(60), signer: LAPTOP }), signerFor(laptop));
        expect(approvalDigest(later.head)).toBe(approvalDigest(first.head));
        expect(approvalDigest({ ...first.head, cosign: { v: 1 } })).toBe(approvalDigest(first.head));
        const edited = await buildEnvelope(draft({ record: { ...post, text: "edited" } }), signerFor(alice));
        expect(approvalDigest(edited.head)).not.toBe(approvalDigest(first.head));
        const erasing = await buildEnvelope(draft({ op: "del", n: 2, erases: [{ signer: ALICE, n: 1 }] }), signerFor(alice));
        expect(approvalDigest(erasing.head)).not.toBe(approvalDigest({ ...erasing.head, erases: undefined }));
        const cosigned = await signerFor(alice)("envelope", { ...first.head, cosign: { v: 1, digest: approvalDigest(first.head) } });
        const carried = EnvelopeSchema.parse({ head: { ...first.head, cosign: { v: 1, digest: approvalDigest(first.head) } }, sig: cosigned, record: post });
        expect(checkEnvelope(carried, aliceLog.state, verify).ok).toBe(true);
    });
});
