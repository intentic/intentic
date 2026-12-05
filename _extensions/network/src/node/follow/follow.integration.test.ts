import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ApprovedAction, ToolCallContext } from "@intentic/extension-api";
import { BundleSchema, checkBundle, checkCheckpoint, CheckpointSchema, SIGNING } from "@intentic/network-protocol";
import { z } from "zod";
import type { PeerNet } from "../../peers/net.js";
import { peerDoorOf } from "../../peers/peer-doors.js";
import { PeerStore } from "../../peers/peer-store.js";
import { askWitnesses } from "../../peers/sync.js";
import { testIdentity } from "../../server/identity.testing.js";
import { LogStore } from "../../server/log-store.js";
import { createPoller } from "../../server/poller.js";
import { type ApprovalItem, createPublisher } from "../../server/publisher.js";
import { createService, type NetworkService } from "../../server/service.js";
import { NetworkStore } from "../../server/store.js";
import { toolsOf } from "../../server/tools.js";
import { reverify } from "../../server/verify/reverify.js";
import { type Item, SettingsSchema, type Source } from "../../wire.js";
import { verifierFor } from "../authors.js";
import { DOOR, fakeNet, type Host } from "../fake-door.testing.js";
import type { NodeNet } from "../node-net.js";
import { createNode, type Node } from "../node.js";
import { nodeSettingsOf } from "../policy.js";
import type { Filed } from "../publishing.js";
import { createWriter } from "../writer.js";
import { followAuthor } from "./follow.js";
import { FollowStore } from "./follow-store.js";

/* TWO intentic-network/2 NODES AND A WITNESS ON ONE FAKE INTERNET (fake-door.testing.ts: only the routes the manifest
   declares get through). A's agent proposes a post with `network_publish`; a person's yes writes it to A's v2 log. B
   follows A as a source of kind `intentic2`, reads it through its poller from A's own doors, verifies it, and the post
   is in B's feed with a proof that verifies again from its original, cosigned by the witness. A withdraws the post on
   another yes; B's next read takes it out of its feed and erases its copy. Then A's address serves a log with a
   rewritten history, signed with A's own key: B holds A with both signed checkpoints kept as evidence, and the witness
   refuses to cosign it. */

const dirs: string[] = [];
afterAll(() => {
    for (const dir of dirs) {
        rmSync(dir, { recursive: true, force: true });
    }
});

let clock = Date.parse(`2026-12-05T09:00:00Z`);
const now = (): number => (clock += 1000);
const context: ToolCallContext = { signal: new AbortController().signal };

interface Sandbox {
    readonly identity: ReturnType<typeof testIdentity>;
    readonly store: NetworkStore;
    readonly node: Node;
    readonly service: NetworkService;
    readonly follows: FollowStore;
    readonly filed: Map<string, ApprovalItem>;
}

// The fake internet as a v1 peer's network: the witness's reads and a reader's cosign requests go through it.
const peerNetOf = (net: NodeNet): PeerNet => ({ resolve: net.resolve, get: net.get, post: (host, path, body, signal) => net.post(host, path, body, {}, signal) });

// A sandbox as the backend builds it, on the fake internet: its node, its v1 publisher, a poller that reads an
// `intentic2` source with the follower (asking the witness at w.test), and the service the tools and views share.
const sandboxAt = (host: string, hosts: Map<string, Host>, net: NodeNet, identity = testIdentity(host, host.split(`.`)[0])): Sandbox => {
    const dir = mkdtempSync(join(tmpdir(), `network-follow-`));
    dirs.push(dir);
    const store = new NetworkStore(join(dir, `network.sqlite`));
    const filed = new Map<string, ApprovalItem>();
    const fileApproval = async (item: ApprovalItem): Promise<void> => {
        filed.set(item.id, item);
    };
    const settings = async () => SettingsSchema.parse({ witnesses: `w.test` });
    const node = createNode({ db: store.db, fullText: store.fullText, identity, settings: async () => nodeSettingsOf({}), fileApproval, net, now, log: () => undefined });
    const follows = new FollowStore(store.db);
    const witnessNet = peerNetOf(net);
    const read = (source: Source, signal: AbortSignal) =>
        followAuthor(
            {
                store,
                follows,
                net,
                witnesses: async (address, checkpoint, facts, asked) => ({ kept: await askWitnesses({ net: witnessNet, witnesses: async () => [`w.test`] }, address, checkpoint, facts, asked), of: 1 }),
                now,
            },
            source,
            signal,
        );
    const noTransport = { http: async () => { throw new Error(`no feeds here`); }, nostr: async () => [] };
    const poller = createPoller(store, noTransport, settings, now, read);
    const publisher = createPublisher({ logs: new LogStore(store.db), identity, fileApproval, cosignMode: async () => `offered`, authorName: async () => host, now });
    const service = createService({
        store,
        poller,
        publisher,
        node: node.service,
        peers: { views: () => [], release: (sourceId) => follows.release(sourceId), discover: async () => [] },
        settings,
        startCurator: async () => `network-curate-x`,
        now,
        log: () => undefined,
    });
    hosts.set(host, { identity, handler: node.door });
    return { identity, store, node, service, follows, filed };
};

// A person's yes on a filed v2 draft, carried out as the approvals queue hands it over.
const approve = async (sandbox: Sandbox, filed: Filed): Promise<void> => {
    if (filed.kind !== `filed`) {
        throw new Error(`expected a draft filed for approval, got ${JSON.stringify(filed)}`);
    }
    const yes: ApprovedAction = { id: filed.id, digest: filed.digest, summary: ``, details: ``, approvedAt: clock, actionRules: {} };
    expect(await sandbox.node.perform(yes)).toMatchObject({ outcome: `done` });
};

const feedOf = (sandbox: Sandbox): Item[] => sandbox.store.feed({ order: `latest` }).items;

describe(`following an intentic-network/2 author`, () => {
    it(`reads, verifies and witnesses A's posts in B's feed, drops what A withdraws, and holds a rewritten history with its evidence`, async () => {
        const hosts = new Map<string, Host>();
        const net = fakeNet(hosts);
        const a = sandboxAt(`a.test`, hosts, net);
        const b = sandboxAt(`b.test`, hosts, net);
        const wIdentity = testIdentity(`w.test`, `w`);
        const wPeers = new PeerStore(sandboxAt(`w-store.test`, hosts, net).store.db);
        const witness = peerDoorOf({ peers: wPeers, witness: { net: peerNetOf(net), peers: wPeers, identity: wIdentity, enabled: async () => true, now }, mirror: async () => false, guide: async () => false });
        hosts.set(`w.test`, { identity: wIdentity, handler: witness });

        // A's agent proposes a post; nothing is written until a person says yes in Approvals.
        const publish = toolsOf(a.service).find((tool) => tool.name === `network_publish`);
        const answer = z.string().parse(await publish?.call({ text: `Tidal power, measured\nA year of readings.` }, context));
        const [item] = [...a.filed.values()];
        expect(answer).toContain(`Filed for the owner's approval as ${item?.id}`);
        expect(a.node.store.size()).toBe(0);
        expect(item).toMatchObject({ status: `proposed`, cosign: `offered`, performer: { extension: `intentic.network` } });
        await approve(a, { kind: `filed`, id: item?.id ?? ``, digest: item?.kind === `action` ? (item.performer?.digest ?? ``) : `` });
        expect(a.node.store.own(0)?.entry).toMatchObject({ op: `put`, key: expect.stringMatching(/^SocialMediaPosting\//u), record: { text: `Tidal power, measured\nA year of readings.` } });
        // The v1 log stays as it was: the post went to v2.
        // The tab counts what it lists: the post, not the catalog entry the node wrote beside it.
        expect(a.node.store.size()).toBe(2);
        expect((await a.service.snapshot()).publishing).toMatchObject({ size: 1, earlier: { size: 0 }, published: [{ seq: 0, current: true, headline: `Tidal power, measured` }] });

        // B follows A's v2 log and reads it through its poller.
        const source = b.store.add({ kind: `intentic2`, address: `a.test` }, clock);
        await b.service.refresh(source.id);
        expect(b.store.source(source.id)).toMatchObject({ failures: 0, lastError: null });
        expect(b.follows.followed(source.id)).toMatchObject({ state: `ok`, size: 2, address: `a.test` });
        const [shown] = feedOf(b);
        expect(feedOf(b)).toHaveLength(1);
        expect(shown).toMatchObject({
            record: { "@type": `SocialMediaPosting`, headline: `Tidal power, measured`, text: `Tidal power, measured\nA year of readings.`, sdPublisher: { name: `intentic.network/2` }, author: { name: `Sandbox a` } },
            proof: { status: `verified`, scheme: `intentic-log`, signer: a.identity.current().fingerprint, binding: { kind: `sandbox`, value: `a.test` }, via: `a.test` },
        });
        expect(shown?.proof.checks).toEqual([
            { check: `signature`, ok: true, value: a.identity.current().fingerprint },
            { check: `log-inclusion`, ok: true, value: `2` },
            { check: `witnesses`, ok: true, value: `1/1` },
        ]);
        // Its original is the entry's bundle, which any reader checks against A's identity, and Verify again agrees.
        const stored = b.store.item(shown?.id ?? ``);
        const bundle = BundleSchema.parse(stored?.original);
        expect((await checkBundle(bundle, verifierFor(a.identity.current()))).ok).toBe(true);
        const noAtproto = { get: async (): Promise<never> => { throw new Error(`no network here`); }, txt: async () => ({ kind: `missing` as const }), cache: b.store, now, signal: AbortSignal.timeout(5000) };
        const again = stored === undefined ? undefined : await reverify(stored, { atproto: noAtproto, pinnedIdentity: (id) => b.follows.followed(id)?.document, now });
        expect(again).toMatchObject({ status: `verified`, checks: [{ check: `signature`, ok: true }, { check: `log-inclusion`, ok: true, value: `2` }, { check: `witnesses`, ok: true }] });

        // A writes an article and withdraws the post, each on a yes; B's next read shows the one and drops the other.
        await approve(a, await a.service.draftPublish({ type: `Article`, headline: `Second thoughts`, text: `On tidal power, a year on.` }));
        await approve(a, await a.service.draftRetract(0));
        expect(a.node.store.own(0)?.entry).toBeUndefined();
        await b.service.refresh(source.id);
        expect(b.store.source(source.id)).toMatchObject({ lastError: null });
        expect(feedOf(b).map((each) => each.record.headline)).toEqual([`Second thoughts`]);
        expect(b.store.item(shown?.id ?? ``)).toBeUndefined();
        expect(z.object({ entry: z.string().nullable() }).parse(b.store.db.prepare(`SELECT entry FROM follow_entries WHERE sourceId = ? AND seq = 0`).get(source.id)).entry).toBeNull();
        const verified = b.follows.followed(source.id);
        expect(verified).toMatchObject({ state: `ok`, size: a.node.store.size(), witnessed: [{ witness: `w.test`, size: a.node.store.size() }] });

        // A's address now serves another history, signed with A's own key: longer, but not an extension of what B verified.
        const forged = sandboxAt(`a.test`, hosts, net, a.identity);
        for (const text of [`Rewritten one`, `Rewritten two`, `Rewritten three`, `Rewritten four`, `Rewritten five`, `Rewritten six`, `Rewritten seven`]) {
            await approve(forged, await forged.node.service.post(text));
        }
        expect(forged.node.store.size()).toBeGreaterThan(a.node.store.size());
        await b.service.refresh(source.id);
        const held = b.follows.followed(source.id);
        expect(held).toMatchObject({ state: `equivocation`, problem: expect.stringContaining(`rewritten`), size: verified?.size });
        expect(held?.evidence?.earlier.body).toBe(verified?.checkpoint?.body);
        expect(held?.evidence?.later.body).toBe(forged.node.store.checkpoint()?.body);
        // Both checkpoints are A's signature: the evidence stands on its own.
        for (const checkpoint of [held?.evidence?.earlier, held?.evidence?.later]) {
            expect((await checkCheckpoint([`a.test`], CheckpointSchema.parse(checkpoint), verifierFor(a.identity.current()))).ok).toBe(true);
        }
        // Nothing of the forged log reached B's feed, and a held source is not read again until a person trusts it.
        expect(feedOf(b).map((each) => each.record.headline)).toEqual([`Second thoughts`]);
        await b.service.refresh(source.id);
        expect(b.follows.followed(source.id)?.checkpoint?.body).toBe(verified?.checkpoint?.body);
        // The witness, which cosigned A's real log, will not cosign the rewritten one.
        const refused = await net.post(`w.test`, `${DOOR}/witness/cosign`, { address: `a.test`, checkpoint: forged.node.store.checkpoint() ?? null }, {}, AbortSignal.timeout(5000));
        expect(refused).toMatchObject({ status: 409, body: { error: `this log does not extend the history this witness cosigned` } });
    });

    it(`holds an author that signs another log of the same size`, async () => {
        const hosts = new Map<string, Host>();
        const net = fakeNet(hosts);
        const a = sandboxAt(`c.test`, hosts, net);
        const b = sandboxAt(`d.test`, hosts, net);
        await approve(a, await a.service.draftPublish({ text: `The one true post` }));
        const source = b.store.add({ kind: `intentic2`, address: `c.test` }, clock);
        await b.service.refresh(source.id);
        expect(b.follows.followed(source.id)).toMatchObject({ state: `ok`, size: 2 });

        const forged = sandboxAt(`c.test`, hosts, net, a.identity);
        await approve(forged, await forged.service.draftPublish({ text: `Another post at the same place` }));
        expect(forged.node.store.size()).toBe(2);
        await b.service.refresh(source.id);
        expect(b.follows.followed(source.id)).toMatchObject({ state: `equivocation`, problem: `it signed two different logs of 2 entries` });
        expect(feedOf(b).map((each) => each.record.text)).toEqual([`The one true post`]);
    });

    it(`reads on, rather than holding the author, when an entry is erased between its checkpoint and its entries`, async () => {
        const hosts = new Map<string, Host>();
        const net = fakeNet(hosts);
        const a = sandboxAt(`e.test`, hosts, net);
        await approve(a, await a.service.draftPublish({ text: `Kept` }));
        await approve(a, await a.service.draftPublish({ text: `Gone` }));
        const gone = a.node.store.size() - 1;
        expect(a.node.store.own(gone)?.entry).toMatchObject({ op: `put`, record: { text: `Gone` } });
        // B reads A's checkpoint; before it asks for the entries, A withdraws the second post (a del past that checkpoint
        // erasing a position inside it).
        let raced = false;
        const racing: NodeNet = {
            ...net,
            get: async (host, path, signal) => {
                if (!raced && path.includes(`/v2/log/entries`)) {
                    raced = true;
                    await approve(a, await a.service.draftRetract(gone));
                }
                return net.get(host, path, signal);
            },
        };
        const b = sandboxAt(`f.test`, hosts, racing);
        const source = b.store.add({ kind: `intentic2`, address: `e.test` }, clock);
        await b.service.refresh(source.id);
        expect(raced).toBe(true);
        expect(b.follows.followed(source.id)).toMatchObject({ state: `ok`, problem: null, size: a.node.store.size() });
        expect(feedOf(b).map((each) => each.record.text)).toEqual([`Kept`]);
        expect(z.object({ entry: z.string().nullable() }).parse(b.store.db.prepare(`SELECT entry FROM follow_entries WHERE sourceId = ? AND seq = ?`).get(source.id, gone)).entry).toBeNull();
    });

    it(`drops a record from the feed when its author replaces it with a version the feed does not draw`, async () => {
        const hosts = new Map<string, Host>();
        const net = fakeNet(hosts);
        const a = sandboxAt(`g.test`, hosts, net);
        const b = sandboxAt(`h.test`, hosts, net);
        await approve(a, await a.service.draftPublish({ text: `Words I take back` }));
        const source = b.store.add({ kind: `intentic2`, address: `g.test` }, clock);
        await b.service.refresh(source.id);
        const [shown] = feedOf(b);
        expect(shown?.record.text).toBe(`Words I take back`);

        // A blanks the post in place and erases the version before: the profile takes blank words, the feed draws none.
        const first = a.node.store.own(0)?.entry;
        if (first?.op !== `put` || first.record === undefined) {
            throw new Error(`entry 0 is not the post`);
        }
        const writer = createWriter({
            store: a.node.store,
            address: async () => `g.test`,
            now,
            sign: async ({ body }) => {
                const signed = await a.identity.sign(SIGNING.purpose, { body });
                return { sig: z.json().parse(JSON.parse(JSON.stringify(signed.sig))), fingerprint: signed.fingerprint };
            },
        });
        await writer.append({ op: `put`, key: first.key, record: { ...first.record, text: ` ` }, erases: [0] });
        await b.service.refresh(source.id);
        expect(b.follows.followed(source.id)).toMatchObject({ state: `ok`, size: a.node.store.size() });
        expect(b.store.item(shown?.id ?? ``)).toBeUndefined();
        expect(feedOf(b)).toEqual([]);
        expect(JSON.stringify(b.store.db.prepare(`SELECT record, original FROM items`).all())).not.toContain(`Words I take back`);
    });
});
