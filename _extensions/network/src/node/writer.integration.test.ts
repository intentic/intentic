import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { IdentityReach } from "@intentic/extension-api";
import { AuthorHeadsSchema, buildEnvelope, checkEnvelope, checkErased, checkKeyLog, type Envelope, EnvelopeSchema, ErasedSchema, nextStatement, SCHEMA_ORG, signStatement, statementId } from "@intentic/network-protocol";
import { testIdentity } from "../server/identity.testing.js";
import { NetworkStore } from "../server/store.js";
import { reactionChoice, recordUri } from "./build.js";
import { NodeStore } from "./node-store.js";
import { createSelf, deviceSigner } from "./self.js";
import { suiteVerify } from "./suite-verify.js";
import { createWriter, type EnvelopeChoice } from "./writer.js";

/* THE NODE'S ENVELOPE WRITER AND ITS STORE: a del that erases an earlier envelope leaves a stub at that count and nothing
   of its words, a reader checks the stub against the envelope that erased it, and the erased record's edges and words
   leave the index; a consensus-tier envelope stays whole at a reader in whichever order it and an eraser naming it
   come; a signer that fails, or a record that breaks its profile, writes nothing; and one author's key is one record in
   the index however often it is put. */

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
    // The daemon refusing to sign envelopes (the key log's genesis still signs, so the author exists).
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

const post = (text: string): EnvelopeChoice => ({ op: `put`, key: `SocialMediaPosting/3mabc2222222a`, record: { "@context": SCHEMA_ORG, "@type": `SocialMediaPosting`, text } });

describe(`the node's envelope writer`, () => {
    it(`erases what a del names: a stub stays, the words and their index go, and a reader checks the stub`, async () => {
        const { database, store, writer } = setup();
        const first = await writer.append(post(`A post`));
        const author = first.checked.envelope.head.author;
        const target = recordUri(author, first.checked.envelope.head.key);
        await writer.append({ op: `put`, key: `Comment/3mabc3333333a`, record: { "@context": SCHEMA_ORG, "@type": `Comment`, text: `Regrettable words`, parentItem: { "@id": target } } });
        expect(store.refs(target, `Comment.parentItem`, undefined, 10).map((row) => row.key)).toEqual([`Comment/3mabc3333333a`]);
        expect(store.search(`regrettable`, {}, undefined, 10).map((row) => row.key)).toEqual([`Comment/3mabc3333333a`]);

        const erased = await writer.append({ op: `del`, key: `Comment/3mabc3333333a`, erases: [{ signer: author, n: 2 }] });
        expect(erased.replaced).toEqual([{ rel: `Comment.parentItem`, target }]);
        const served = store.served(author, author, `public`, 1, 3);
        expect(served.map((each) => (`erased` in each ? `erased` : each.head.op))).toEqual([`put`, `erased`, `del`]);
        expect(JSON.stringify(database.db.prepare(`SELECT * FROM node3_envelopes`).all())).not.toContain(`Regrettable`);
        expect(store.refs(target, undefined, undefined, 10)).toEqual([]);
        expect(store.search(`regrettable`, {}, undefined, 10)).toEqual([]);

        // A reader with the key log alone checks every envelope served, and the stub against its eraser.
        const log = checkKeyLog(author, store.statements(author), suiteVerify);
        if (!log.ok) {
            throw new Error(log.reason);
        }
        const del = EnvelopeSchema.parse(served[2]);
        expect([served[0], del].map((each) => checkEnvelope(EnvelopeSchema.parse(each), log.value.state, suiteVerify).ok)).toEqual([true, true]);
        const checkedDel = checkEnvelope(del, log.value.state, suiteVerify);
        expect(checkedDel.ok && checkErased(ErasedSchema.parse(served[1]), checkedDel.value).ok).toBe(true);
    });

    it(`keeps its heads in the protocol's shape when an erasure names a count above any it holds`, async () => {
        const { store, writer } = setup();
        const first = await writer.append(post(`A post`));
        const author = first.checked.envelope.head.author;
        // An author may name any count of its own for erasure; the stub there is not a count this node verified.
        await writer.append({ op: `del`, key: `SocialMediaPosting/3mabc2222222a`, erases: [{ signer: author, n: 99 }] });
        const heads = store.heads(author);
        expect(AuthorHeadsSchema.safeParse(heads).success).toBe(true);
        expect(heads.keys).toEqual([{ key: author, max: 2, held: [[1, 2]] }]);
    });

    it(`keeps a consensus-tier envelope whole at a reader the eraser naming its count reached first`, async () => {
        const { store, self, writer, identity } = setup();
        await writer.append(post(`A post`));
        const burn = await writer.append({ op: `put`, key: `BurnAction/3mabc4444444a`, record: { "@context": SCHEMA_ORG, "@type": `BurnAction`, additionalType: `intentic-ledger/1`, amount: { value: 1 } } });
        const { author, signer } = await self.ensure();
        // Its own holder refuses this eraser (writer.ts checks it against the ledger entry it holds); a reader that has
        // not seen the entry yet has nothing to check it against.
        const eraser = await buildEnvelope({ author, signer, n: 3, at: new Date(Date.parse(burn.checked.envelope.head.at) + 1000).toISOString(), key: `BurnAction/3mabc4444444a`, op: `del`, erases: [{ signer, n: 2 }] }, deviceSigner(identity, signer));
        const log = checkKeyLog(author, store.statements(author), suiteVerify);
        const checked = (envelope: Envelope) => (log.ok ? checkEnvelope(envelope, log.value.state, suiteVerify) : log);
        // Either order, so the store itself never erases one, whatever a caller checked first.
        for (const order of [[eraser, burn.checked.envelope], [burn.checked.envelope, eraser]]) {
            const reader = setup().store;
            reader.addStatements(author, store.statements(author), Date.now());
            for (const envelope of order) {
                const verdict = checked(envelope);
                expect(verdict.ok).toBe(true);
                if (verdict.ok) {
                    reader.accept(verdict.value, { via: `test`, receivedAt: Date.now() });
                }
            }
            expect(reader.served(author, signer, `public`, 2, 2)).toEqual([burn.checked.envelope]);
        }
    });

    it(`writes nothing when the signer fails or the record breaks its profile`, async () => {
        const failing = setup(true);
        await expect(failing.writer.append(post(`x`))).rejects.toThrow(`the daemon refused to sign`);
        const author = failing.self.author() ?? ``;
        expect(failing.store.heldCounts(author, author)).toEqual([]);
        expect(failing.store.current(author, `SocialMediaPosting/3mabc2222222a`)).toBeUndefined();

        const { store, self, writer } = setup();
        const like = reactionChoice(`like`, { kind: `web`, url: `https://example.com/a` });
        await expect(writer.append({ ...like, key: `LikeAction/${`0`.repeat(32)}` })).rejects.toThrow(/lives at the key its target derives/u);
        await expect(writer.append({ op: `put`, key: `Comment/3mabc3333333a`, record: { "@context": SCHEMA_ORG, "@type": `Comment`, text: `no parent` } })).rejects.toThrow(/profile/u);
        const { author: own } = await self.ensure();
        expect(store.heldCounts(own, own)).toEqual([]);
    });

    it(`indexes one record per author and key, however often it is put`, async () => {
        const { store, writer } = setup();
        const first = await writer.append(post(`A post`));
        const target = recordUri(first.checked.envelope.head.author, first.checked.envelope.head.key);
        const like = reactionChoice(`like`, { kind: `record`, author: first.checked.envelope.head.author, key: first.checked.envelope.head.key });
        await writer.append(like);
        const again = await writer.append(like);
        expect(store.counts(target)).toEqual({ "LikeAction.object": 1 });
        expect(store.refs(target, `LikeAction.object`, undefined, 10).map((row) => row.envelope)).toEqual([again.checked.id]);
    });
});

describe(`the node's key logs`, () => {
    it(`keeps one chain of an author: a chain from genesis replaces the branch it settled against`, async () => {
        const { store, self, identity } = setup();
        const own = await self.ensure();
        const added = async (host: string) => {
            const other = await testIdentity(host, host).document();
            const hsig = `hsig` in other.keys ? other.keys.hsig : ``;
            return signStatement(nextStatement(own.state, `2026-12-04T11:00:00.000Z`, { op: `add`, key: { hsig }, signer: own.signer }), deviceSigner(identity, own.signer));
        };
        const [genesis] = own.chain;
        if (genesis === undefined) {
            throw new Error(`the author has a genesis`);
        }
        const laptop = await added(`laptop.test`);
        const phone = await added(`phone.test`);
        store.addStatements(own.author, [genesis, laptop], 1);
        store.addStatements(own.author, [genesis, phone], 2);
        expect(store.statements(own.author).map(statementId)).toEqual([genesis, phone].map(statementId));
        // A statement added on its own (the node's next one) adds to what is held.
        store.addStatements(own.author, [laptop], 3);
        expect(store.statements(own.author)).toHaveLength(3);
    });
});
