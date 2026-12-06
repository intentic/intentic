import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { IdentityReach } from "@intentic/extension-api";
import {
    addStatement,
    authorOf,
    AuthorHeadsSchema,
    buildEnvelope,
    checkEnvelope,
    checkKeySet,
    checkServed,
    type Envelope,
    handoverStatement,
    inceptionStatement,
    isHusk,
    keyIdOf,
    keyOf,
    type KeyStatement,
    type NetworkRecord,
    NETWORK_EXTENSION,
    type PayloadSigner,
    referenceField,
    SCHEMA_ORG,
    signAccept,
    signStatement,
    statementId,
    vouchFromDocument,
} from "@intentic/network-protocol";
import { generateKeySet, type S2sKeySetV2, signExtensionPayload } from "@intentic/sandbox-contract/s2s";
import { testIdentity } from "../server/identity.testing.js";
import { NetworkStore } from "../server/store.js";
import { deleteChoice, reactionChoice, recordUri } from "./build.js";
import { mergeKeySet } from "./key-sets.js";
import { envelopeRef, NodeStore } from "./node-store.js";
import { createSelf, deviceSigner, v2Of } from "./self.js";
import { suiteVerify } from "./suite-verify.js";
import { createWriter, type EnvelopeChoice } from "./writer.js";

/* THE NODE'S ENVELOPE WRITER AND ITS STORE: a DeleteAction of a record by key leaves the husk of every version it covers
   and nothing of their words, whose edges and words leave the index, and a reader checks every husk on its own; a new
   version at an identifier replaces the old one, husked as replaced; a like undone and done again counts once; a
   consensus-tier envelope stays whole in whichever order it and a DeleteAction naming it arrive; a signer that fails, or
   a record that breaks its profile or its key rule, writes nothing; and a holder keeps what a key set rests on, the
   void and a few pending statements, never an invalid one, each as a copy whose signature verifies once one has. */

const dirs: string[] = [];
afterAll(() => {
    for (const dir of dirs) {
        rmSync(dir, { recursive: true, force: true });
    }
});

const setup = (failEnvelopes = false) => {
    const dir = mkdtempSync(join(tmpdir(), `network-writer-`));
    dirs.push(dir);
    const database = new NetworkStore(join(dir, `network.sqlite`));
    const store = new NodeStore(database.db, database.fullText);
    const real = testIdentity(`w.test`, `w`);
    // The daemon refusing to sign envelopes (the inception still signs, so the author exists).
    const identity: IdentityReach = {
        document: real.document,
        sign: async (purpose, payload) => {
            if (failEnvelopes && purpose === `envelope`) {
                throw new Error(`the daemon refused to sign`);
            }
            return real.sign(purpose, payload);
        },
    };
    let clock = Date.parse(`2026-12-04T10:00:00Z`);
    const now = () => (clock += 1000);
    const self = createSelf({ store, identity, now, log: () => undefined });
    const writer = createWriter({ store, self, identity, now });
    return { database, store, self, writer, identity };
};

const POST_ID = `3mabc2222222a`;
const post = (text: string, identifier = POST_ID): EnvelopeChoice => ({ record: { "@context": SCHEMA_ORG, "@type": `SocialMediaPosting`, identifier, text } });
const keyOfWritten = (written: { readonly checked: { readonly envelope: Envelope } }): string => {
    const { record } = written.checked.envelope;
    return (record === undefined ? undefined : keyOf(record)) ?? ``;
};

describe(`the node's envelope writer`, () => {
    it(`takes down what a DeleteAction names by key: husks stay, the words and their index go, and a reader checks each husk`, async () => {
        const { database, store, writer } = setup();
        const first = await writer.append(post(`A post`));
        const author = first.checked.envelope.head.author;
        const signer = first.checked.envelope.head.signer;
        const target = recordUri(author, keyOfWritten(first));
        const comment = await writer.append({ record: { "@context": SCHEMA_ORG, "@type": `Comment`, identifier: `3mabc3333333a`, text: `Regrettable words`, parentItem: { "@id": target } } });
        const commentRef = recordUri(author, `Comment/3mabc3333333a`);
        expect(store.refs(target, `Comment.parentItem`, undefined, 10).map((row) => row.ref)).toEqual([commentRef]);
        expect(store.search(`regrettable`, {}, undefined, 10).map((row) => row.ref)).toEqual([commentRef]);

        const deleted = await writer.append(deleteChoice(author, `Comment/3mabc3333333a`));
        expect(deleted.replaced).toEqual([{ rel: `Comment.parentItem`, target }]);
        expect(deleted.touched).toEqual([commentRef]);
        const served = store.served(author, signer, `public`, 1, 3);
        expect(served.map((each) => (isHusk(each) ? `husk` : each.record?.[`@type`]))).toEqual([`SocialMediaPosting`, `husk`, `DeleteAction`]);
        expect(store.held(comment.checked.id)).toMatchObject({ husk: true, deletedBy: deleted.checked.id });
        expect(JSON.stringify(database.db.prepare(`SELECT * FROM node4_envelopes`).all())).not.toContain(`Regrettable`);
        expect(store.refs(target, undefined, undefined, 10)).toEqual([]);
        expect(store.search(`regrettable`, {}, undefined, 10)).toEqual([]);
        expect(store.currentRecord(author, `Comment/3mabc3333333a`)).toBeUndefined();
        // The count stays accounted for: the husk is held.
        expect(store.heldCounts(author, signer)).toEqual([1, 2, 3]);

        // A reader with the key set alone checks every item served, the husk on its own.
        const set = checkKeySet(author, store.statements(author), suiteVerify);
        if (!set.ok) {
            throw new Error(set.reason);
        }
        expect(served.map((each) => checkServed(each, set.value.state, suiteVerify))).toMatchObject([{ ok: true, value: { kind: `envelope` } }, { ok: true, value: { kind: `husk`, id: comment.checked.id } }, { ok: true, value: { kind: `envelope` } }]);
    });

    it(`replaces a record by a new version at its identifier, the old one husked as replaced`, async () => {
        const { store, writer } = setup();
        const first = await writer.append(post(`First words`));
        const author = first.checked.envelope.head.author;
        const edited = await writer.append(post(`Better words`));
        expect(keyOfWritten(edited)).toBe(keyOfWritten(first));
        expect(edited.touched).toEqual([recordUri(author, `SocialMediaPosting/${POST_ID}`)]);
        expect(store.held(first.checked.id)).toMatchObject({ husk: true, deletedBy: undefined });
        expect(store.standing(recordUri(author, `SocialMediaPosting/${POST_ID}`))?.record).toMatchObject({ text: `Better words` });
        expect(store.search(`first`, {}, undefined, 10)).toEqual([]);
        expect(store.search(`better`, {}, undefined, 10).map((row) => row.envelope)).toEqual([edited.checked.id]);
        // The newest list says which is current.
        expect(store.newest(author, 10).map((row) => [row.id, row.current, row.husk])).toEqual([
            [edited.checked.id, true, false],
            [first.checked.id, false, true],
        ]);
    });

    it(`keeps its heads in the protocol's shape`, async () => {
        const { store, writer } = setup();
        const first = await writer.append(post(`A post`));
        const { author, signer } = first.checked.envelope.head;
        await writer.append(deleteChoice(author, `SocialMediaPosting/${POST_ID}`));
        const heads = store.heads(author);
        expect(AuthorHeadsSchema.safeParse(heads).success).toBe(true);
        expect(heads.keys).toEqual([{ key: signer, max: 2, held: [[1, 2]] }]);
    });

    it(`keeps a consensus-tier envelope whole at a reader, whichever of it and a DeleteAction naming it comes first`, async () => {
        const { store, self, writer, identity } = setup();
        await writer.append(post(`A post`));
        const burn = await writer.append({ record: { "@context": SCHEMA_ORG, "@type": `BurnAction`, additionalType: `intentic-ledger/1`, amount: { value: 1 } } });
        const { author, signer } = await self.ensure();
        const at = new Date(Date.parse(burn.checked.envelope.head.at) + 1000).toISOString();
        const deletion: NetworkRecord = { "@context": SCHEMA_ORG, "@type": `DeleteAction`, object: referenceField({ kind: `envelope`, author, id: burn.checked.id }) };
        const deleter = await buildEnvelope({ author, signer, n: 3, at, record: deletion }, deviceSigner(identity, signer));
        const set = checkKeySet(author, store.statements(author), suiteVerify);
        const checked = (envelope: Envelope) => (set.ok ? checkEnvelope(envelope, set.value.state, suiteVerify) : set);
        for (const order of [[deleter, burn.checked.envelope], [burn.checked.envelope, deleter]]) {
            const reader = setup().store;
            mergeKeySet(reader, author, store.statements(author), Date.now());
            for (const envelope of order) {
                const verdict = checked(envelope);
                expect(verdict.ok).toBe(true);
                if (verdict.ok) {
                    reader.accept(verdict.value, { via: `test`, receivedAt: Date.now() });
                }
            }
            expect(reader.served(author, signer, `public`, 2, 2)).toEqual([burn.checked.envelope]);
            // Hidden from the social tier: it no longer stands at its reference, nor is it indexed.
            expect(reader.standing(envelopeRef(author, burn.checked.id))).toBeUndefined();
        }
    });

    it(`writes nothing when the signer fails, or the record breaks its profile or its key rule`, async () => {
        const failing = setup(true);
        await expect(failing.writer.append(post(`x`))).rejects.toThrow(`the daemon refused to sign`);
        const author = failing.self.author() ?? ``;
        expect(failing.store.current(author, `SocialMediaPosting/${POST_ID}`)).toBeUndefined();

        const { store, self, writer } = setup();
        await expect(writer.append({ record: { "@context": SCHEMA_ORG, "@type": `SocialMediaPosting`, text: `no identifier` } })).rejects.toThrow(/identifier/u);
        await expect(writer.append({ record: { "@context": SCHEMA_ORG, "@type": `Comment`, identifier: `3mabc3333333a`, text: `no parent` } })).rejects.toThrow(/profile/u);
        const other = `ia${`a`.repeat(52)}`;
        await expect(writer.append(deleteChoice(other, `SocialMediaPosting/${POST_ID}`))).rejects.toThrow(/deletes only its own/u);
        const own = await self.ensure();
        expect(store.heldCounts(own.author, own.signer)).toEqual([]);
    });

    it(`indexes one like per target however often it is put, and an undone like counts no more until it is done again`, async () => {
        const { store, writer } = setup();
        const first = await writer.append(post(`A post`));
        const author = first.checked.envelope.head.author;
        const target = recordUri(author, keyOfWritten(first));
        const like = reactionChoice(`like`, { kind: `record`, author, key: keyOfWritten(first) });
        const liked = await writer.append(like);
        const again = await writer.append(like);
        expect(store.counts(target)).toEqual({ "LikeAction.object": 1 });
        expect(store.refs(target, `LikeAction.object`, undefined, 10).map((row) => row.envelope)).toEqual([again.checked.id]);

        const undone = await writer.append(deleteChoice(author, keyOfWritten(liked)));
        expect(undone.replaced).toEqual([{ rel: `LikeAction.object`, target }]);
        expect(store.counts(target)).toEqual({});
        expect(store.held(again.checked.id)).toMatchObject({ husk: true, deletedBy: undone.checked.id });
        expect(store.held(liked.checked.id)?.husk).toBe(true);

        const redone = await writer.append(like);
        expect(store.counts(target)).toEqual({ "LikeAction.object": 1 });
        expect(store.held(redone.checked.id)?.husk).toBe(false);
        // The DeleteAction stays whole: it is what keeps a late copy of the undone like from standing again.
        expect(store.held(undone.checked.id)?.husk).toBe(false);
    });
});

describe(`the node's key sets`, () => {
    it(`keeps what the set rests on and a pending statement, and never another author's`, async () => {
        const { store, self } = setup();
        const own = await self.ensure();
        const before = store.statements(own.author).map(statementId);
        // A sandbox that rotated twice: its handover wraps a vouch by a key this set never took in, so it waits.
        const twin = testIdentity(`twin.test`, `w`);
        twin.rotate();
        twin.rotate();
        const document = v2Of(twin.current());
        const vouched = document === undefined ? undefined : vouchFromDocument(document);
        const signer = (document === undefined ? undefined : keyIdOf(document.keys.hsig)) ?? ``;
        if (vouched === undefined) {
            throw new Error(`a rotated identity carries a vouch`);
        }
        const retires = { upTo: 0, sealedUpTo: 0, keysUpTo: 0 };
        const handover = (author: string) => signStatement(handoverStatement({ author, at: `2026-12-04T11:00:00.000Z`, key: vouched.key, vouch: vouched.vouch, retires }), deviceSigner(twin, signer));
        const pending = await handover(own.author);
        const foreign = await handover(`ia${`a`.repeat(52)}`);
        const merged = mergeKeySet(store, own.author, [pending, foreign], 1);
        expect(merged.ok && merged.value.dropped.map((each) => [each.id, each.kind])).toEqual(expect.arrayContaining([[statementId(pending), `pending`]]));
        expect(store.statements(own.author).map(statementId)).toEqual([...before, statementId(pending)]);
    });

    it(`keeps each statement under a signature that verifies, and never trades that copy for one that does not`, async () => {
        const { store } = setup();
        const [root, laptop, tablet, phone, watch] = Array.from({ length: 5 }, () => generateKeySet());
        if (root === undefined || laptop === undefined || tablet === undefined || phone === undefined || watch === undefined) {
            throw new Error(`five key sets`);
        }
        const signer =
            (keySet: S2sKeySetV2): PayloadSigner =>
            async (purpose, payload) =>
                signExtensionPayload(NETWORK_EXTENSION, purpose, payload, keySet).hsig;
        const idOf = (keySet: S2sKeySetV2): string => keyIdOf(keySet.public.hsig) ?? ``;
        const at = `2026-12-04T12:00:00.000Z`;
        const deviceKey = (keySet: S2sKeySetV2) => ({ hsig: keySet.public.hsig, hkem: keySet.public.hkem });
        const inception = await signStatement(inceptionStatement({ key: deviceKey(root), at }), signer(root));
        const author = authorOf(inception.statement);
        const add = async (by: S2sKeySetV2, n: number, added: S2sKeySetV2): Promise<KeyStatement> => {
            const accept = await signAccept({ author, key: idOf(added), parent: idOf(by) }, signer(added));
            return signStatement(addStatement({ author, signer: idOf(by), n, at, key: deviceKey(added), accept }), signer(by));
        };
        const sigHeld = (statement: KeyStatement): string | undefined => store.statements(author).find((each) => statementId(each) === statementId(statement))?.sig;

        // Two adds the root signed at one count are void, and kept as evidence: as the copy that verifies, even when a
        // copy under another signature arrives with it, or after it.
        const one = await add(root, 1, laptop);
        const other = await add(root, 1, tablet);
        const forged = { statement: one.statement, sig: other.sig };
        expect(mergeKeySet(store, author, [inception, one, other, forged], 1).ok).toBe(true);
        expect(sigHeld(one)).toBe(one.sig);
        mergeKeySet(store, author, [forged], 2);
        expect(sigHeld(one)).toBe(one.sig);

        // A statement by a key the set does not hold yet waits as the copy it came as, which nothing can check yet; the
        // copy that verifies takes its place once the key arrives, and keeps it.
        const byPhone = await add(phone, 1, watch);
        const unchecked = { statement: byPhone.statement, sig: other.sig };
        const waiting = mergeKeySet(store, author, [unchecked], 3);
        expect(waiting.ok && waiting.value.dropped.find((each) => each.id === statementId(byPhone))?.kind).toBe(`pending`);
        expect(sigHeld(byPhone)).toBe(unchecked.sig);
        const arrived = mergeKeySet(store, author, [await add(root, 2, phone), byPhone], 4);
        expect(arrived.ok && arrived.value.state.keys.has(idOf(watch))).toBe(true);
        expect(sigHeld(byPhone)).toBe(byPhone.sig);
        mergeKeySet(store, author, [unchecked], 5);
        expect(sigHeld(byPhone)).toBe(byPhone.sig);
        const reread = checkKeySet(author, store.statements(author), suiteVerify);
        expect(reread.ok && reread.value.state.keys.has(idOf(watch))).toBe(true);
    });
});
