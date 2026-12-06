import { verifyExtensionPayload } from "@intentic/sandbox-contract/s2s";
import { keyIdOf } from "./author-id.js";
import { approvalDigest, bodyDigest, buildEnvelope, checkEnvelope, checkHusk, checkServed, type Envelope, envelopeId, EnvelopeSchema, huskOf, HuskSchema, isHusk, ServedEnvelopeSchema } from "./envelope.js";
import { stateOf, supersedes, type Version, versionOf } from "./envelope-state.js";
import { checked, keyLogWith, record } from "./envelope.testing.js";
import { at, authorFor, deviceKeyOf, keySetFor, signerFor, verify } from "./identity.testing.js";
import { targetRkey, timeRkey } from "./record-key.js";
import type { NetworkRecord } from "./records.js";
import { formatReference } from "./refs.js";

const alice = keySetFor("alice");
const laptop = keySetFor("alice laptop");
const bob = keySetFor("bob");
const { log: aliceLog } = await authorFor(alice);
const { log: bobLog } = await authorFor(bob);
const ALICE = aliceLog.state.author;
const BOB = bobLog.state.author;
const ALICE_KEY = keyIdOf(alice.public.hsig) ?? "";
const LAPTOP_KEY = keyIdOf(laptop.public.hsig) ?? "";
const BOB_KEY = keyIdOf(bob.public.hsig) ?? "";
// Alice's key log with her laptop beside her first device, and the same after her first device left at count 3.
const aliceState = keyLogWith(aliceLog.state, { [LAPTOP_KEY]: { key: deviceKeyOf(laptop) } });
const afterLeaving = keyLogWith(aliceState, { [ALICE_KEY]: { key: deviceKeyOf(alice), removed: { upTo: 3, sealedUpTo: 0 } } });

const POST_ID = timeRkey(Date.parse("2026-12-05T10:00:00Z"), 1);
const POST_KEY = `SocialMediaPosting/${POST_ID}`;
const post = record("SocialMediaPosting", { identifier: POST_ID, text: "hello, network" });
const recordRef = (key: string): string => formatReference({ kind: "record", author: ALICE, key });
const envelopeRef = (id: string): string => formatReference({ kind: "envelope", author: ALICE, id });
const deleting = (uri: string): NetworkRecord => record("DeleteAction", { object: { "@id": uri } });

// One envelope from Alice's first device: its record, its count, and the second it was signed in.
const sign = (carried: NetworkRecord, n: number, second: number): Promise<Envelope> => buildEnvelope({ author: ALICE, signer: ALICE_KEY, n, at: at(second), record: carried }, signerFor(alice));
const fromLaptop = (carried: NetworkRecord, n: number, second: number): Promise<Envelope> => buildEnvelope({ author: ALICE, signer: LAPTOP_KEY, n, at: at(second), record: carried }, signerFor(laptop));
const version = async (envelope: Promise<Envelope>): Promise<Version> => versionOf(checked(await envelope, aliceState));
const liveIds = (versions: readonly Version[]): readonly string[] => [...stateOf(versions).live.values()].map((live) => live.id).toSorted();

describe("an envelope", () => {
    it("says who signed one record and when, and verifies against the author's key log alone", async () => {
        const envelope = await sign(post, 1, 1);
        expect(envelope.head).toEqual({ v: 4, author: ALICE, signer: ALICE_KEY, n: 1, at: at(1), body: bodyDigest(post) });
        expect(verifyExtensionPayload("intentic.network", "envelope", envelope.head, { hsig: envelope.sig }, alice.public)).toBe(true);
        const result = checkEnvelope(EnvelopeSchema.parse(JSON.parse(JSON.stringify(envelope))), aliceState, verify);
        expect(result.ok && result.value).toEqual({ kind: "envelope", id: envelopeId(envelope), envelope, lane: "public" });
    });

    it("refuses one whose record, head or signer is not what was signed, or that another author's log is asked about", async () => {
        const envelope = await sign(post, 1, 1);
        expect(checkEnvelope({ head: envelope.head, sig: envelope.sig, record: { ...post, text: "edited in transit" } }, aliceState, verify)).toEqual({ ok: false, reason: "what it carries is not the body it signed" });
        expect(checkEnvelope({ ...envelope, head: { ...envelope.head, n: 2 } }, aliceState, verify)).toEqual({ ok: false, reason: "its signature does not verify" });
        expect(checkEnvelope(envelope, bobLog.state, verify).ok).toBe(false);
        const byStranger = await buildEnvelope({ author: ALICE, signer: BOB_KEY, n: 1, at: at(1), record: post }, signerFor(bob));
        expect(checkEnvelope(byStranger, aliceState, verify)).toEqual({ ok: false, reason: "it is signed by a key the author's key log never added" });
    });

    it("holds its record to its profile and to what its key is derived from, and names authors by key rather than by host", async () => {
        const unnamed = await sign(record("SocialMediaPosting", { text: "no identifier" }), 1, 1);
        expect(checkEnvelope(unnamed, aliceState, verify)).toEqual({ ok: false, reason: "the SocialMediaPosting carries no identifier, which is the rkey of its key" });
        const reply = (parent: string) => record("Comment", { identifier: "3l2a", text: "agreed", parentItem: { "@id": parent } });
        const viaHost = await sign(reply(`inp://bob.example/7/${"cd".repeat(32)}`), 1, 1);
        expect(checkEnvelope(viaHost, aliceState, verify)).toEqual({
            ok: false,
            reason: `its Comment.parentItem names a host (inp://bob.example/7/${"cd".repeat(32)}); an envelope names authors by author id`,
        });
        const viaKey = await sign(reply(formatReference({ kind: "envelope", author: BOB, id: "ab".repeat(32) })), 1, 1);
        expect(checkEnvelope(viaKey, aliceState, verify).ok).toBe(true);
    });

    it("parses only a well-formed one: version 4, a record on the public lane, and neither an operation nor a key to mean anything", async () => {
        const envelope = await sign(post, 1, 1);
        expect(EnvelopeSchema.safeParse(envelope).success).toBe(true);
        expect(EnvelopeSchema.safeParse({ ...envelope, record: undefined }).success).toBe(false);
        expect(EnvelopeSchema.safeParse({ ...envelope, head: { ...envelope.head, lane: "sealed" } }).success).toBe(false);
        expect(EnvelopeSchema.safeParse({ ...envelope, head: { ...envelope.head, v: 3 } }).success).toBe(false);
        expect(EnvelopeSchema.safeParse({ ...envelope, head: { ...envelope.head, n: 0 } }).success).toBe(false);
        expect(EnvelopeSchema.safeParse({ ...envelope, head: { ...envelope.head, at: "2026-12-05T10:00:00Z" } }).success).toBe(false);
        expect(EnvelopeSchema.safeParse({ ...envelope, head: { ...envelope.head, body: undefined } }).success).toBe(false);
    });

    it("stands while its count is within the bound its key left with, and is void past it", async () => {
        expect(checkEnvelope(await sign(post, 3, 1), afterLeaving, verify).ok).toBe(true);
        expect(checkEnvelope(await sign(post, 4, 1), afterLeaving, verify)).toEqual({ ok: false, reason: "its signer left the author's key log before count 4 on the public lane" });
        expect(checkEnvelope(await fromLaptop(post, 1, 1), afterLeaving, verify).ok).toBe(true);
    });

    it("keeps a field this version does not know in its head, so a later version's signature still verifies", async () => {
        const { head } = await sign(post, 1, 1);
        const later = { ...head, via: { relay: "a later version's field" } };
        const sig = await signerFor(alice)("envelope", later);
        const parsed = EnvelopeSchema.parse(JSON.parse(JSON.stringify({ head: later, sig, record: post })));
        expect(parsed.head).toEqual(later);
        expect(checkEnvelope(parsed, aliceState, verify).ok).toBe(true);
    });
});

describe("a husk", () => {
    it("is the signed head alone, verifies on its own and has its envelope's id", async () => {
        const envelope = await sign(post, 1, 1);
        const husk = huskOf(envelope);
        expect(husk).toEqual({ head: envelope.head, sig: envelope.sig });
        const served = ServedEnvelopeSchema.parse(JSON.parse(JSON.stringify(husk)));
        expect(served).toEqual(husk);
        expect(isHusk(served)).toBe(true);
        expect(isHusk(envelope)).toBe(false);
        expect(checkServed(served, aliceState, verify)).toEqual({ ok: true, value: { kind: "husk", id: envelopeId(envelope), husk, lane: "public" } });
        const whole = checkServed(envelope, aliceState, verify);
        expect(whole.ok && whole.value.kind).toBe("envelope");
    });

    it("is refused when its head is not what the author signed, or its signer's bound does not cover its count", async () => {
        const husk = huskOf(await sign(post, 4, 1));
        expect(checkHusk(husk, aliceState, verify).ok).toBe(true);
        expect(checkHusk({ ...husk, head: { ...husk.head, n: 5 } }, aliceState, verify)).toEqual({ ok: false, reason: "its signature does not verify" });
        expect(checkHusk(husk, bobLog.state, verify).ok).toBe(false);
        expect(checkHusk(husk, afterLeaving, verify)).toEqual({ ok: false, reason: "its signer left the author's key log before count 4 on the public lane" });
        expect(HuskSchema.safeParse({ ...husk, record: post }).success).toBe(false);
    });
});

describe("what an author says now", () => {
    it("takes the latest version at the key its records derive: an edit signs the same identifier again, from any device", async () => {
        const first = await version(sign(post, 1, 1));
        const edited = { ...post, text: "hello, network (edited)" };
        const onLaptop = { ...post, text: "edited on the laptop in the same second" };
        const edit = await version(sign(edited, 2, 2));
        const other = await version(fromLaptop(onLaptop, 1, 2));
        expect(supersedes(edit, first)).toBe(true);
        expect(supersedes(other, edit)).toBe(other.id > edit.id);
        const [winner, loser, current] = other.id > edit.id ? [other, edit, onLaptop] : [edit, other, edited];
        const state = stateOf([other, first, edit]);
        expect(state.latest.get(recordRef(POST_KEY))?.id).toBe(winner.id);
        expect([...state.live]).toEqual([[recordRef(POST_KEY), { author: ALICE, key: POST_KEY, id: winner.id, at: at(2), record: current }]]);
        expect(state.superseded).toEqual(new Set([first.id, loser.id]));
        expect(state.deleted.size).toBe(0);
    });

    it("takes a record down with a DeleteAction on its key, which is how a like is undone, until the record is signed again", async () => {
        const target = formatReference({ kind: "envelope", author: BOB, id: "ab".repeat(32) });
        const like = record("LikeAction", { object: { "@id": target } });
        const key = recordRef(`LikeAction/${targetRkey(target)}`);
        const liked = await version(sign(like, 9, 1));
        const unliked = await version(fromLaptop(deleting(key), 2, 5));
        const again = await version(sign(like, 10, 8));
        expect(liveIds([liked])).toEqual([liked.id]);
        const gone = stateOf([liked, unliked]);
        expect(gone.live.size).toBe(0);
        expect(gone.latest.get(key)?.id).toBe(unliked.id);
        expect(gone.deleted).toEqual(new Map([[liked.id, unliked.id]]));
        const back = stateOf([unliked, again, liked]);
        expect(back.live.get(key)?.id).toBe(again.id);
        expect(back.deleted).toEqual(new Map([[liked.id, unliked.id]]));
        expect(back.superseded).toEqual(new Set([unliked.id]));
    });

    it("takes exactly one envelope out with a DeleteAction on its id: a one-off, or one version of a record", async () => {
        const note = await version(sign(record("Recipe", { name: "a one-off: it carries no identifier" }), 1, 1));
        expect(stateOf([note]).live.get(envelopeRef(note.id))).toMatchObject({ key: undefined, id: note.id });
        const first = await version(sign(post, 2, 2));
        const edit = await version(sign({ ...post, text: "an edit to take back" }, 3, 3));
        expect(liveIds([note, first, edit])).toEqual([note.id, edit.id].toSorted());
        const takeNote = await version(sign(deleting(envelopeRef(note.id)), 4, 9));
        const takeEdit = await version(sign(deleting(envelopeRef(edit.id)), 5, 9));
        const state = stateOf([note, first, edit, takeNote, takeEdit]);
        expect([...state.live.values()].map((live) => live.id)).toEqual([first.id]);
        expect(state.deleted).toEqual(
            new Map([
                [note.id, takeNote.id],
                [edit.id, takeEdit.id],
            ]),
        );
        expect(state.superseded.size).toBe(0);
    });

    it("never takes back a consensus-tier record: a DeleteAction hides it from the social tier, and no holder drops it", async () => {
        const burn = record("BurnAction", { additionalType: "intentic-ledger/1", identifier: "3l2a", amount: { value: 1 } });
        const burnt = await version(sign(burn, 1, 1));
        expect(liveIds([burnt])).toEqual([burnt.id]);
        const byKey = await version(sign(deleting(recordRef("BurnAction/3l2a")), 2, 2));
        const byId = await version(sign(deleting(envelopeRef(burnt.id)), 3, 3));
        for (const deletion of [byKey, byId]) {
            const state = stateOf([burnt, deletion]);
            expect(state.live.size).toBe(0);
            expect(state.deleted.size).toBe(0);
            expect(state.superseded.size).toBe(0);
        }
    });

    it("lets an author delete only its own content: another author's DeleteAction is refused, and does nothing where a reader meets one", async () => {
        const mine = await version(sign(post, 1, 1));
        const byKey = deleting(recordRef(POST_KEY));
        const byId = deleting(envelopeRef(mine.id));
        for (const deletion of [byKey, byId]) {
            const fromBob = await buildEnvelope({ author: BOB, signer: BOB_KEY, n: 1, at: at(9), record: deletion }, signerFor(bob));
            expect(checkEnvelope(fromBob, bobLog.state, verify)).toEqual({ ok: false, reason: `it deletes content of ${ALICE}, and an author deletes only its own` });
        }
        // A reader handed them anyway reads no deletion from them: not of Alice's post, and not of Bob's own at that key.
        const bobsPost: Version = { id: "03".repeat(32), author: BOB, at: at(1), record: post };
        const strays: readonly Version[] = [
            { id: "01".repeat(32), author: BOB, at: at(9), record: byKey },
            { id: "02".repeat(32), author: BOB, at: at(9), record: byId },
        ];
        const state = stateOf([mine, bobsPost, ...strays]);
        expect([...state.live.values()].map((live) => live.id).toSorted()).toEqual([mine.id, bobsPost.id].toSorted());
        expect(state.deleted.size).toBe(0);
    });

    it("does not undo a deletion by deleting it: the record comes back only when it is signed again", async () => {
        const first = await version(sign(post, 1, 1));
        const deletion = await version(sign(deleting(recordRef(POST_KEY)), 2, 2));
        const undo = await version(sign(deleting(envelopeRef(deletion.id)), 3, 3));
        const state = stateOf([first, deletion, undo]);
        expect(state.live.size).toBe(0);
        expect(state.deleted).toEqual(new Map([[first.id, deletion.id]]));
    });
});

describe("approval", () => {
    it("digests what a person approves without the key, count and clock the device takes at signing, and keeps a cosign inside what is signed", async () => {
        const first = await sign(post, 1, 1);
        const later = await fromLaptop(post, 9, 60);
        expect(approvalDigest(later.head)).toBe(approvalDigest(first.head));
        const edited = await sign({ ...post, text: "edited" }, 1, 1);
        expect(approvalDigest(edited.head)).not.toBe(approvalDigest(first.head));
        expect(approvalDigest({ ...first.head, lane: "sealed" })).not.toBe(approvalDigest(first.head));
        expect(approvalDigest({ ...first.head, author: BOB })).not.toBe(approvalDigest(first.head));
        const cosigned = { ...first.head, cosign: { v: 1, digest: approvalDigest(first.head) } };
        expect(approvalDigest(cosigned)).toBe(approvalDigest(first.head));
        const carried = EnvelopeSchema.parse({ head: cosigned, sig: await signerFor(alice)("envelope", cosigned), record: post });
        expect(checkEnvelope(carried, aliceState, verify).ok).toBe(true);
    });
});
