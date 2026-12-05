import { createHash, randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ApprovedAction, PublicRouteHandler, PublicRouteVerification } from "@intentic/extension-api";
import { publicRouteFor } from "@intentic/extension-manifest";
import { checkBundle, CheckpointSchema, CountsSchema, IndexPageSchema, STREAM_EVENT } from "@intentic/network-protocol";
import { resolveAddress } from "@intentic/sandbox-contract/s2s";
import { z } from "zod";
import { manifest } from "../manifest.js";
import type { PeerAnswer } from "../peers/net.js";
import { testIdentity } from "../server/identity.testing.js";
import type { ApprovalItem } from "../server/publisher.js";
import { NetworkStore } from "../server/store.js";
import { verifierFor } from "./authors.js";
import { type NodeNet, postNotify } from "./node-net.js";
import { createNode, type Node } from "./node.js";
import { nodeSettingsOf } from "./policy.js";
import type { Filed } from "./publishing.js";

/* TWO NODES ON ONE FAKE INTERNET, each answering at its own host through its real public doors, behind a door that
   lets through only the routes the manifest declares and a notify only with a solved proof of work, as the sandbox's
   door does. A posts; B comments on A's post with a strong reference to A's entry and likes it, and B's node notifies
   A's. A verifies both from B's own doors and indexes them, hands B's comment out as a bundle any reader verifies, and
   counts one reply and one like; a second like is still one like, an unlike drops it, and a notify with the wrong leaf
   or for an entry that references nothing of A's is refused with nothing stored. */

type Json = z.core.util.JSONType;
const asJson = <T>(value: T): Json => z.json().parse(JSON.parse(JSON.stringify(value)));
const DOOR = `/door/intentic.network`;
const DIFFICULTY = 8;

interface Host {
    readonly identity: ReturnType<typeof testIdentity>;
    readonly handler: PublicRouteHandler;
}

const leadingZeroBits = (digest: Uint8Array): number => {
    let bits = 0;
    for (const byte of digest) {
        if (byte !== 0) {
            return bits + Math.clz32(byte) - 24;
        }
        bits += 8;
    }
    return bits;
};

// The sandbox's door, as far as these routes need it: declared routes only, and a proof of work where one is declared.
const doorOf = (hosts: ReadonlyMap<string, Host>, salts: Set<string>) => async (host: string, path: string, init: RequestInit): Promise<PeerAnswer> => {
    const target = hosts.get(host);
    if (target === undefined) {
        throw new Error(`${host} did not answer`);
    }
    const url = new URL(`https://${host}${path}`);
    if (url.pathname === `/s2s/identity`) {
        return { status: 200, body: asJson(target.identity.current()) };
    }
    if (url.pathname === `${DOOR}/~challenge`) {
        const salt = randomBytes(8).toString(`hex`);
        salts.add(salt);
        return { status: 200, body: { salt, difficulty: DIFFICULTY } };
    }
    const segments = url.pathname.slice(DOOR.length + 1).split(`/`);
    const route = url.pathname.startsWith(`${DOOR}/`) ? publicRouteFor(manifest.contributes?.publicRoutes ?? [], init.method ?? `GET`, segments) : undefined;
    if (route === undefined) {
        return { status: 404, body: { error: `no such door` } };
    }
    const headers = new Headers(init.headers);
    const [salt = ``, nonce] = (headers.get(`x-intentic-pow`) ?? ``).split(`:`);
    const solved = salts.has(salt) && nonce !== undefined && leadingZeroBits(createHash(`sha256`).update(`${salt}:${nonce}`).digest()) >= DIFFICULTY;
    if (route.proofOfWork === true && !solved) {
        return { status: 403, body: { error: `bot check failed` } };
    }
    const caller = headers.get(`x-intentic-pow-caller`);
    const verified: PublicRouteVerification = { route: route.path, at: Date.now(), proofOfWork: solved && caller !== null ? { caller } : undefined };
    const response = await target.handler(new Request(`https://${host}/${segments.join(`/`)}${url.search}`, init), verified);
    if (response === undefined) {
        return { status: 404, body: undefined };
    }
    const text = await response.text();
    return { status: response.status, body: text === `` ? undefined : z.json().parse(JSON.parse(text)) };
};

const fakeNet = (hosts: ReadonlyMap<string, Host>): NodeNet => {
    const door = doorOf(hosts, new Set());
    return {
        resolve: (address) =>
            resolveAddress(address, {
                resolveTxt: async () => ({ kind: `missing` }),
                fetchIdentity: async (host) => {
                    const found = hosts.get(host);
                    return found === undefined ? { ok: false, error: `unreachable` } : { ok: true, body: asJson(found.identity.current()) };
                },
            }),
        get: (host, path) => door(host, path, { method: `GET` }),
        post: (host, path, body, headers) => door(host, path, { method: `POST`, headers: { ...headers, "content-type": `application/json` }, body: JSON.stringify(body) }),
    };
};

const dirs: string[] = [];
afterAll(() => {
    for (const dir of dirs) {
        rmSync(dir, { recursive: true, force: true });
    }
});

interface TestNode {
    readonly node: Node;
    readonly identity: ReturnType<typeof testIdentity>;
    readonly filed: Map<string, ApprovalItem>;
    readonly logs: string[];
    readonly settings: Record<string, string | boolean>;
    readonly db: NetworkStore;
}

let clock = Date.parse(`2026-12-04T09:00:00Z`);
const nodeAt = (host: string, hosts: Map<string, Host>, net: NodeNet, settings: Record<string, string | boolean> = {}): TestNode => {
    const dir = mkdtempSync(join(tmpdir(), `network-node-`));
    dirs.push(dir);
    const db = new NetworkStore(join(dir, `network.sqlite`));
    const identity = testIdentity(host, host.split(`.`)[0]);
    const filed = new Map<string, ApprovalItem>();
    const logs: string[] = [];
    const node = createNode({
        db: db.db,
        fullText: db.fullText,
        identity,
        settings: async () => nodeSettingsOf(settings),
        fileApproval: async (item) => {
            filed.set(item.id, item);
        },
        net,
        now: () => (clock += 1000),
        log: (message) => logs.push(message),
    });
    hosts.set(host, { identity, handler: node.door });
    return { node, identity, filed, logs, settings, db };
};

// A person's yes on a filed v2 draft, carried out as the approvals queue hands it over.
const approve = async (at: TestNode, filed: Filed): Promise<void> => {
    if (filed.kind !== `filed`) {
        throw new Error(`expected a draft filed for approval, got ${JSON.stringify(filed)}`);
    }
    const yes: ApprovedAction = { id: filed.id, digest: filed.digest, summary: ``, details: ``, approvedAt: clock, actionRules: {} };
    expect(await at.node.perform(yes)).toMatchObject({ outcome: `done` });
};

const counts = (db: NetworkStore, sql: string): number => z.object({ n: z.number() }).parse(db.db.prepare(sql).get()).n;

describe(`two intentic-network/2 nodes`, () => {
    it(`gathers a comment and a like at the post's author, verifiably, and refuses what does not concern it`, async () => {
        const hosts = new Map<string, Host>();
        const net = fakeNet(hosts);
        const a = nodeAt(`a.test`, hosts, net);
        const b = nodeAt(`b.test`, hosts, net, { interactions: `auto` });

        // A posts, on a person's yes; the node keeps its catalog itself.
        await approve(a, await a.node.service.post(`Hello from A`));
        expect([...a.filed.values()][0]).toMatchObject({ status: `proposed`, cosign: `offered`, performer: { extension: `intentic.network` } });
        const postLeaf = a.node.store.own(0)?.leaf ?? ``;
        const post = `inp://a.test/0/${postLeaf}`;
        expect(a.node.store.current(`DataCatalog/self`)?.entry.record).toMatchObject({ dataset: [{ "@type": `Dataset`, name: `SocialMediaPosting` }] });

        // B comments (a comment always waits for a yes) and likes (B lets reactions through by themselves).
        const comment = await b.node.service.comment(`Nice post, A`, post);
        expect(comment.kind).toBe(`filed`);
        await approve(b, comment);
        const liked = await b.node.service.react(`like`, post, false);
        expect(liked).toMatchObject({ kind: `written` });
        await b.node.idle();
        expect(b.logs).toEqual([]);

        // A took both, from B's own doors, verified.
        expect(counts(a.db, `SELECT COUNT(*) AS n FROM node_foreign`)).toBe(2);
        const reader = (path: string) => net.get(`a.test`, `${DOOR}/v2/${path}`, AbortSignal.timeout(5000));
        const refs = IndexPageSchema.parse((await reader(`index/refs?target=${encodeURIComponent(post)}&rel=Comment.parentItem`)).body);
        expect(refs.items).toHaveLength(1);
        const [bundle] = refs.items;
        expect(bundle).toMatchObject({ address: `b.test`, entry: { op: `put`, record: { "@type": `Comment`, text: `Nice post, A`, parentItem: { "@id": post } } } });
        const verdict = bundle === undefined ? undefined : await checkBundle(bundle, verifierFor(b.identity.current()));
        expect(verdict?.ok).toBe(true);
        expect(CountsSchema.parse((await reader(`index/counts?target=${encodeURIComponent(post)}`)).body)).toEqual({ target: post, counts: { "Comment.parentItem": 1, "LikeAction.object": 1 } });

        // A's thread tool reads its own index; B's reads it at A, checking each item against its author.
        expect(await a.node.service.thread(post, undefined, 10, AbortSignal.timeout(5000))).toMatchObject({ where: `this sandbox`, counts: { "Comment.parentItem": 1, "LikeAction.object": 1 }, items: [{ address: `b.test` }, { address: `b.test` }] });
        const thread = await b.node.service.thread(post, undefined, 10, AbortSignal.timeout(5000));
        expect(thread).toMatchObject({ where: `a.test`, counts: { "Comment.parentItem": 1, "LikeAction.object": 1 }, leftOut: [] });
        expect(thread.items.map((item) => item.rels)).toEqual([[`Comment.parentItem`], [`LikeAction.object`]]);

        // A second like is the same key: nothing new is written, and A still counts one.
        const size = b.node.store.size();
        expect(await b.node.service.react(`like`, post, false)).toMatchObject({ kind: `unchanged` });
        expect(b.node.store.size()).toBe(size);

        // Unliking: a del that erases the like; A drops it from its count and erases its copy.
        expect(await b.node.service.react(`like`, post, true)).toMatchObject({ kind: `written` });
        await b.node.idle();
        expect(CountsSchema.parse((await reader(`index/counts?target=${encodeURIComponent(post)}`)).body).counts).toEqual({ "Comment.parentItem": 1 });
        expect(counts(a.db, `SELECT COUNT(*) AS n FROM node_foreign WHERE key LIKE 'LikeAction/%' AND op = 'put' AND entry IS NOT NULL`)).toBe(0);
        expect(counts(a.db, `SELECT COUNT(*) AS n FROM node_foreign WHERE key LIKE 'LikeAction/%' AND op = 'del'`)).toBe(1);

        // A post of B's own references nothing of A's: a notify for it, with the wrong leaf or the right one, stores nothing.
        await approve(b, await b.node.service.post(`B on its own`));
        const own = b.node.store.size() - 2;
        const leaf = b.node.store.own(own)?.leaf ?? ``;
        expect(b.node.store.own(own)?.entry?.key).toMatch(/^SocialMediaPosting\//u);
        const stored = counts(a.db, `SELECT COUNT(*) AS n FROM node_foreign`);
        const edges = counts(a.db, `SELECT COUNT(*) AS n FROM node_edges`);
        const notify = (body: Json) => net.post(`a.test`, `${DOOR}/v2/notify`, body, {}, AbortSignal.timeout(5000));
        const challenge = z.object({ salt: z.string() }).parse((await net.get(`a.test`, `${DOOR}/~challenge?caller=b.test`, AbortSignal.timeout(5000))).body);
        expect((await notify({ from: `b.test`, seq: own, leaf })).status).toBe(403);
        const wrong = await postNotify(net, `a.test`, { from: `b.test`, seq: own, leaf: `0`.repeat(64) }, AbortSignal.timeout(5000));
        expect(wrong).toMatchObject({ status: 409, body: { error: expect.stringContaining(`not the one notified`) } });
        const unrelated = await postNotify(net, `a.test`, { from: `b.test`, seq: own, leaf }, AbortSignal.timeout(5000));
        expect(unrelated).toMatchObject({ status: 422, body: { error: `it references none of this node's records` } });
        // The comment, notified again with another leaf, is refused too.
        expect(await postNotify(net, `a.test`, { from: `b.test`, seq: 0, leaf: `1`.repeat(64) }, AbortSignal.timeout(5000))).toMatchObject({ status: 409 });
        // A stranger's notify that concerns A in nothing leaves no trace, not even a pinned identity.
        const c = nodeAt(`c.test`, hosts, net);
        await approve(c, await c.node.service.post(`C, unrelated`));
        expect(await postNotify(net, `a.test`, { from: `c.test`, seq: 0, leaf: c.node.store.own(0)?.leaf ?? `` }, AbortSignal.timeout(5000))).toMatchObject({ status: 422 });
        expect(counts(a.db, `SELECT COUNT(*) AS n FROM node_authors WHERE address = 'c.test'`)).toBe(0);
        expect(counts(a.db, `SELECT COUNT(*) AS n FROM node_foreign`)).toBe(stored);
        expect(counts(a.db, `SELECT COUNT(*) AS n FROM node_edges`)).toBe(edges);
        expect(challenge.salt).not.toBe(``);
    });

    it(`serves its log, proofs, one record and a stream of checkpoints in the protocol's shapes`, async () => {
        const hosts = new Map<string, Host>();
        const net = fakeNet(hosts);
        const a = nodeAt(`d.test`, hosts, net);
        const get = (path: string) => net.get(`d.test`, `${DOOR}/v2/${path}`, AbortSignal.timeout(5000));
        expect((await get(`log/checkpoint`)).status).toBe(404);
        await approve(a, await a.node.service.post(`Searchable words about tidal energy`));

        const checkpoint = CheckpointSchema.parse((await get(`log/checkpoint`)).body);
        expect(checkpoint.body.startsWith(`d.test/intentic.network/2\n2\n`)).toBe(true);
        expect(await get(`log/entries?start=0&end=999`)).toMatchObject({ status: 400 });
        expect((await get(`log/entries?start=0&end=2`)).body).toMatchObject({ entries: [{ seq: 0 }, { seq: 1, entry: { key: `DataCatalog/self` } }] });
        expect(z.object({ proof: z.array(z.string()) }).parse((await get(`log/proof/inclusion?index=0&size=2`)).body).proof).toHaveLength(1);
        const record = await get(`record?key=DataCatalog/self`);
        expect(record).toMatchObject({ status: 200, body: { address: `d.test`, seq: 1 } });
        const search = IndexPageSchema.parse((await get(`index/search?q=tidal`)).body);
        expect(search.items.map((item) => item.seq)).toEqual([0]);

        // The stream opens on the latest checkpoint, then tells the next one.
        const response = await a.node.door(new Request(`https://d.test/v2/log/stream`), { route: `v2/log/stream`, at: clock });
        const stream = response?.body?.getReader();
        const first = new TextDecoder().decode((await stream?.read())?.value);
        expect(first).toContain(`event: ${STREAM_EVENT}\ndata: ${JSON.stringify(checkpoint)}`);
        await approve(a, await a.node.service.post(`Second`));
        const next = new TextDecoder().decode((await stream?.read())?.value);
        expect(next).toContain(`"body":"d.test/intentic.network/2\\n3\\n`);
        await stream?.cancel();
    });
});
