import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkCheckpoint, checkRange, type Json, parseCheckpointBody, SCHEMA_ORG, SIGNING } from "@intentic/network-protocol";
import { z } from "zod";
import { testIdentity } from "../server/identity.testing.js";
import { NetworkStore } from "../server/store.js";
import { verifierFor } from "./authors.js";
import { reactionChoice } from "./build.js";
import { NodeStore } from "./node-store.js";
import { createWriter } from "./writer.js";

/* THE NODE'S LOG WRITER AND ITS STORE: an entry that erases an earlier one leaves that position's leaf and nothing of its
   words, the log still verifies as a range a newcomer reads, and the erased record's edges and words leave the index; a
   signer that fails, or a record that breaks its profile, writes nothing; and one author's key is one record in the
   index however often it is put. */

const asJson = <T>(value: T): Json => z.json().parse(JSON.parse(JSON.stringify(value)));
const dirs: string[] = [];
afterAll(() => {
    for (const dir of dirs) {
        rmSync(dir, { recursive: true, force: true });
    }
});

const setup = (failSigning = false) => {
    const dir = mkdtempSync(join(tmpdir(), `network-writer-`));
    dirs.push(dir);
    const database = new NetworkStore(join(dir, `network.sqlite`));
    const store = new NodeStore(database.db, database.fullText);
    const identity = testIdentity(`w.test`, `w`);
    let clock = Date.parse(`2026-12-04T10:00:00Z`);
    const writer = createWriter({
        store,
        address: async () => `w.test`,
        now: () => (clock += 1000),
        sign: async ({ body }) => {
            if (failSigning) {
                throw new Error(`the daemon refused to sign`);
            }
            const signed = await identity.sign(SIGNING.purpose, { body });
            return { sig: asJson(signed.sig), fingerprint: signed.fingerprint };
        },
    });
    return { database, store, identity, writer };
};

describe(`the node's log writer`, () => {
    it(`erases what an entry names: the leaf stays, the words and their index go, and the log still verifies`, async () => {
        const { database, store, identity, writer } = setup();
        await writer.append({ op: `put`, key: `SocialMediaPosting/3mabc2222222a`, record: { "@context": SCHEMA_ORG, "@type": `SocialMediaPosting`, text: `A post` } });
        const post = `inp://w.test/0/${store.own(0)?.leaf ?? ``}`;
        const comment = { "@context": SCHEMA_ORG, "@type": `Comment`, text: `Regrettable words`, parentItem: { "@id": post } } as const;
        await writer.append({ op: `put`, key: `Comment/3mabc3333333a`, record: comment });
        expect(store.refs(post, `Comment.parentItem`, undefined, 10).map((row) => row.seq)).toEqual([1]);
        expect(store.search(`regrettable`, {}, undefined, 10).map((row) => row.seq)).toEqual([1]);

        const erased = await writer.append({ op: `del`, key: `Comment/3mabc3333333a`, erases: [1] });
        expect(erased.replaced).toEqual([{ rel: `Comment.parentItem`, target: post }]);
        expect(store.own(1)).toEqual({ seq: 1, leaf: expect.stringMatching(/^[0-9a-f]{64}$/u), entry: undefined });
        const served = store.served(0, 3);
        expect(served.map((entry) => (`erased` in entry ? `erased` : entry.entry.op))).toEqual([`put`, `erased`, `del`]);
        expect(JSON.stringify(database.db.prepare(`SELECT * FROM node_entries`).all())).not.toContain(`Regrettable`);
        expect(store.refs(post, undefined, undefined, 10)).toEqual([]);
        expect(store.search(`regrettable`, {}, undefined, 10)).toEqual([]);

        const checkpoint = store.checkpoint();
        if (checkpoint === undefined) {
            throw new Error(`no checkpoint was signed`);
        }
        const head = await checkCheckpoint([`w.test`], checkpoint, verifierFor(identity.current()));
        expect(head.ok).toBe(true);
        const facts = parseCheckpointBody(checkpoint.body);
        const range = facts === undefined ? undefined : checkRange(facts, [], served);
        expect(range).toMatchObject({ ok: true, value: { erased: [1] } });
    });

    it(`writes nothing when the signer fails or the record breaks its profile`, async () => {
        const failing = setup(true);
        await expect(failing.writer.append({ op: `put`, key: `SocialMediaPosting/3mabc2222222a`, record: { "@context": SCHEMA_ORG, "@type": `SocialMediaPosting`, text: `x` } })).rejects.toThrow(`the daemon refused to sign`);
        expect(failing.store.size()).toBe(0);
        expect(failing.store.checkpoint()).toBeUndefined();

        const { store, writer } = setup();
        const like = reactionChoice(`like`, { kind: `web`, url: `https://example.com/a` });
        await expect(writer.append({ ...like, key: `LikeAction/${`0`.repeat(32)}` })).rejects.toThrow(/lives at the key its target derives/u);
        await expect(writer.append({ op: `put`, key: `Comment/3mabc3333333a`, record: { "@context": SCHEMA_ORG, "@type": `Comment`, text: `no parent` } })).rejects.toThrow(/profile/u);
        expect(store.size()).toBe(0);
    });

    it(`indexes one record per author and key, however often it is put`, async () => {
        const { store, writer } = setup();
        await writer.append({ op: `put`, key: `SocialMediaPosting/3mabc2222222a`, record: { "@context": SCHEMA_ORG, "@type": `SocialMediaPosting`, text: `A post` } });
        const post = `inp://w.test/0/${store.own(0)?.leaf ?? ``}`;
        const like = reactionChoice(`like`, { kind: `entry`, address: `w.test`, seq: 0, leaf: store.own(0)?.leaf ?? `` });
        const checkpoint = store.checkpoint();
        if (checkpoint === undefined || like.record === undefined) {
            throw new Error(`no checkpoint was signed`);
        }
        for (const seq of [4, 9]) {
            const entry = { v: 2 as const, seq, at: `2026-12-04T11:00:0${seq}Z`, op: `put` as const, key: like.key, record: like.record };
            store.acceptForeign(entry, { address: `x.test`, leaf: `0`.repeat(64), checkpoint, proof: [], at: 0, latest: true, indexing: { edges: [{ rel: `LikeAction.object`, target: post }] } });
        }
        expect(store.counts(post)).toEqual({ "LikeAction.object": 1 });
        expect(store.refs(post, `LikeAction.object`, undefined, 10).map((row) => row.seq)).toEqual([9]);
    });
});
