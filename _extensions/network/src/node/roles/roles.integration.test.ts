import { randomBytes } from "node:crypto";
import { announceSubject, buildCatalogPage, buildRequest, CatalogAnswerSchema, catalogHeads, gapsOf, GuideSearchAnswerSchema, type Json, sizeOf, solvePow } from "@intentic/network-protocol";
import { z } from "zod";
import { DOOR, fakeInternet, type Host } from "../fake-door.testing.js";
import { approve, cleanUp, clock, followIn, itemsOf, readSource, type Sandbox, sandboxAt } from "../sandbox.testing.js";
import { checkPageAt } from "../client/holders.js";
import { mergeKeySet } from "../key-sets.js";
import { deviceSigner } from "../self.js";

/* THE THREE HOLDER ROLES AND THE CLIENT SIDE, on one fake internet (fake-door.testing.ts): an author pushes to its shelter
   and sleeps, and a follower reads it there; a delivery waits in the shelter's inbox until the author pulls it, and
   leaves it when its sender withdraws it; a
   registry syncs two authors, filling a gap at a shelter from another registry the guide names, and its catalog shows
   the heads and gaps it holds; a guide ranks two registries by coverage, and a reader catches a third that overclaims by
   spot-checking it; and a shelter refuses a push from an author it does not admit, and a request unsigned, altered,
   stale or replayed. */

afterAll(cleanUp);

const ROOT = `${DOOR}/v4/`;
const urlOf = (host: string): string => `https://${host}${ROOT}`;
const signal = (): AbortSignal => AbortSignal.timeout(30_000);
const authorOf = (sandbox: Sandbox): string => sandbox.node.self.author() ?? ``;
// The device key a sandbox signs with now, as it last checked.
const signerOf = (sandbox: Sandbox): string => sandbox.node.self.known()?.signer ?? ``;

const internetOf = () => {
    const hosts = new Map<string, Host>();
    const internet = fakeInternet(hosts);
    return { internet, net: internet.net, at: (host: string, settings: Record<string, string | boolean> = {}) => sandboxAt(host, hosts, internet.net, settings) };
};

// The author names its shelters, a person says yes, and what the shelters lack is pushed.
const shelterAt = async (author: Sandbox, ...shelters: string[]): Promise<void> => {
    await author.node.self.ensure();
    await approve(author, await author.node.access.setShelters(shelters.map(urlOf)));
    await author.node.idle();
};

const post = async (author: Sandbox, text: string): Promise<string> => {
    const id = await approve(author, await author.node.service.post(text));
    await author.node.idle();
    return id;
};

// A node's own doors, but with one count of its author left out of every page of envelopes it serves.
const withholding = (sandbox: Sandbox, n: number) => async (request: Request) => {
    if (new URL(request.url).pathname !== `/v4/envelopes`) {
        return undefined;
    }
    const answer = await sandbox.node.door(request, { route: `v4/envelopes`, at: Date.now(), proofOfWork: undefined });
    const page = z.object({ envelopes: z.array(z.looseObject({ head: z.looseObject({ n: z.number() }).optional() })) }).parse(await answer?.json());
    return Response.json({ envelopes: page.envelopes.filter((each) => each.head?.n !== n) });
};

const catalogOf = async (net: ReturnType<typeof internetOf>[`net`], host: string) => {
    const answer = await net.get(host, `${ROOT}catalog`, signal());
    return CatalogAnswerSchema.parse(answer.body).page.catalog;
};

describe(`a shelter`, () => {
    it(`takes an author's pushes, so a follower reads it while it sleeps`, async () => {
        const { internet, net, at } = internetOf();
        const shelter = at(`s.test`, { roleShelter: true, shelterAuthors: `a.test` });
        const [a, b] = [at(`a.test`), at(`b.test`)];
        await shelterAt(a, `s.test`);
        await post(a, `Before the follower came`);
        const author = authorOf(a);
        expect(a.node.roles.client.links()).toMatchObject([{ url: urlOf(`s.test`), holder: authorOf(shelter), error: null }]);
        expect(shelter.node.store.heldCounts(author, signerOf(a))).toEqual(a.node.store.heldCounts(author, signerOf(a)));

        // B follows A while it is awake, and so learns its shelter from its profile.
        const source = followIn(b, `a.test`);
        await readSource(b, net, source);
        const second = await post(a, `Written just before sleep`);
        internet.down.add(`a.test`);

        const read = await readSource(b, net, source);
        expect(read.items.map((item) => item.record[`text`])).toContain(`Written just before sleep`);
        expect(b.node.store.held(second)).toMatchObject({ via: urlOf(`s.test`) });
        expect(b.follows.followed(source.id)?.ranked).toEqual(
            expect.arrayContaining([expect.objectContaining({ url: urlOf(`s.test`), role: `shelter`, answered: true, used: true }), expect.objectContaining({ url: urlOf(`a.test`), role: `own`, answered: false })]),
        );
        expect(itemsOf(b, source.id)).toHaveLength(2);
        const catalog = await catalogOf(net, `s.test`);
        expect(catalog.roles).toEqual([`shelter`, `registry`]);
        expect(catalog.authors.find((entry) => entry.author === author)).toMatchObject({ shelter: true });
    });

    it(`holds a delivery in the author's inbox until the author pulls it`, async () => {
        const { internet, net, at } = internetOf();
        const shelter = at(`s.test`, { roleShelter: true, shelterAuthors: `a.test` });
        const [a, b] = [at(`a.test`), at(`b.test`)];
        await shelterAt(a, `s.test`);
        const target = await post(a, `Answer me while I sleep`);
        const author = authorOf(a);
        await readSource(b, net, followIn(b, `a.test`));
        internet.down.add(`a.test`);

        const comment = await approve(b, await b.node.service.comment(`Answered while you slept`, `inp://${author}/${a.node.store.held(target)?.key ?? ``}`));
        await b.node.outbox.run();
        expect(b.node.queue.outbox()[0]?.outcome).toBe(`delivered to ${urlOf(`s.test`)}`);
        expect(shelter.node.roles.roles.inboxSize(author).count).toBe(1);
        expect(a.node.store.held(comment)).toBeUndefined();

        internet.down.delete(`a.test`);
        await a.node.access.rolesPoll(signal());
        expect(a.node.store.held(comment)).toMatchObject({ via: urlOf(`s.test`) });
        expect(shelter.node.roles.roles.inboxSize(author).count).toBe(0);
        expect(a.node.roles.client.links()[0]).toMatchObject({ pulled: 1, error: null });
    });

    it(`drops a delivery's words from the inbox once its sender withdraws it, and holds none that come after`, async () => {
        const { internet, net, at } = internetOf();
        const shelter = at(`s.test`, { roleShelter: true, shelterAuthors: `a.test` });
        const [a, b] = [at(`a.test`), at(`b.test`)];
        await shelterAt(a, `s.test`);
        const target = await post(a, `Answer me while I sleep`);
        const author = authorOf(a);
        await readSource(b, net, followIn(b, `a.test`));
        internet.down.add(`a.test`);
        const deliveries: Json[] = [];
        internet.overrides.set(`s.test`, async (request) => {
            if (new URL(request.url).pathname === `/v4/deliver`) {
                deliveries.push(z.json().parse(await request.json()));
            }
            return undefined;
        });
        const inbox = (): string => JSON.stringify(shelter.node.roles.roles.inboxPage(author, 0, 100));

        const comment = await approve(b, await b.node.service.comment(`Said and taken back`, `inp://${author}/${a.node.store.held(target)?.key ?? ``}`));
        await b.node.outbox.run();
        expect(inbox()).toContain(`Said and taken back`);
        const [delivery] = deliveries;

        await approve(b, await b.node.service.retract(comment));
        await b.node.outbox.run();
        expect(b.node.queue.outbox().map((each) => each.outcome)).toEqual([`delivered to ${urlOf(`s.test`)}`, `delivered to ${urlOf(`s.test`)}`]);
        expect(inbox()).not.toContain(`Said and taken back`);

        // The same delivery coming again after its DeleteAction: the shelter holds it as deleted, so its words are not held.
        expect(await net.post(`s.test`, `${ROOT}deliver`, delivery ?? null, signal())).toMatchObject({ status: 200 });
        expect(inbox()).not.toContain(`Said and taken back`);
    });

    it(`refuses an author it does not admit, and a request unsigned, altered, stale or replayed`, async () => {
        const { net, at } = internetOf();
        const shelter = at(`s.test`, { roleShelter: true, shelterAuthors: `a.test` });
        const [a, x] = [at(`a.test`), at(`x.test`)];
        await post(a, `Mine`);
        await post(x, `Not admitted`);
        const { author: holder } = await shelter.node.self.ensure();

        const pushOf = async (from: Sandbox, change: { readonly at?: number; readonly nonce?: string; readonly alter?: boolean } = {}): Promise<Record<string, Json>> => {
            const self = await from.node.self.ensure();
            const envelopes = z.array(z.json()).parse(JSON.parse(JSON.stringify(from.node.store.served(self.author, self.signer, `public`, 1, 10))));
            const rest = { envelopes, statements: z.array(z.json()).parse(JSON.parse(JSON.stringify(from.node.store.statements(self.author)))) };
            const nonce = change.nonce ?? randomBytes(16).toString(`hex`);
            const request = await buildRequest({ method: `POST`, path: `push`, holder, author: self.author, signer: self.signer, at: new Date(change.at ?? clock.at).toISOString(), nonce, rest }, deviceSigner(from.identity, self.signer));
            // An altered body is one the signature was not made over.
            const sent = change.alter === true ? { ...rest, envelopes: envelopes.slice(1) } : rest;
            return { request: z.json().parse(JSON.parse(JSON.stringify(request))), ...sent };
        };
        const push = async (body: Json) => net.post(`s.test`, `${ROOT}push`, body, signal());

        expect(await push(await pushOf(x))).toMatchObject({ status: 403, body: { error: expect.stringContaining(`does not admit`) } });
        expect((await push({ envelopes: [] })).status).toBe(400);
        expect(await push(await pushOf(a, { alter: true }))).toMatchObject({ status: 401 });
        expect(await push(await pushOf(a, { at: clock.at - 10 * 60_000 }))).toMatchObject({ status: 401 });
        const nonce = randomBytes(16).toString(`hex`);
        expect(await push(await pushOf(a, { nonce }))).toMatchObject({ status: 200, body: { refused: [] } });
        expect(await push(await pushOf(a, { nonce }))).toMatchObject({ status: 401 });
        expect((await net.post(`s.test`, `${ROOT}inbox`, { limit: 10 }, signal())).status).toBe(400);
        expect(shelter.node.store.heldCounts(authorOf(x), signerOf(x))).toEqual([]);

        // With the role off, the doors say this sandbox is no shelter.
        shelter.settings[`roleShelter`] = false;
        expect((await push(await pushOf(a))).status).toBe(404);
    });
});

describe(`a registry`, () => {
    it(`syncs two authors, fills a shelter's gap from another registry, and signs heads and gaps`, async () => {
        const { internet, net, at } = internetOf();
        const s1 = at(`s1.test`, { roleShelter: true, shelterAuthors: `a1.test` });
        const [a1, a2] = [at(`a1.test`), at(`a2.test`)];
        await shelterAt(a1, `s1.test`);
        const lost = await post(a1, `The shelter loses this one`);
        await post(a1, `And keeps this one`);
        const first = await post(a2, `Withheld by its own node`);
        await post(a2, `Served`);
        const [author1, author2] = [authorOf(a1), authorOf(a2)];
        // Another registry keeps A1 whole; a guide reads its catalog and the shelter's.
        const q = at(`q.test`, { roleRegistry: true, registryAuthors: `a1.test` });
        await q.node.access.rolesPoll(signal());
        expect(q.node.store.heldCounts(author1, signerOf(a1))).toEqual(a1.node.store.heldCounts(author1, signerOf(a1)));
        const guide = at(`g.test`, { roleGuide: true, guideSeeds: `q.test s1.test` });
        await guide.node.access.rolesPoll(signal());

        // A1 sleeps, its shelter lost a count, and A2's node leaves its first post out of every page.
        internet.down.add(`a1.test`);
        const lostN = a1.node.store.held(lost)?.n ?? 0;
        s1.store.db.prepare(`DELETE FROM node4_envelopes WHERE author = ? AND n = ?`).run(author1, lostN);
        const firstN = a2.node.store.held(first)?.n ?? 0;
        internet.overrides.set(`a2.test`, withholding(a2, firstN));

        const registry = at(`r.test`, { roleRegistry: true, registryAuthors: `${author1}\na2.test`, guides: `g.test` });
        await registry.node.access.rolesPoll(signal());
        const roles = await registry.node.access.roles();
        expect(roles.registry.authors.map((each) => [each.author, each.why])).toEqual(expect.arrayContaining([[author1, `named`], [author2, `named`]]));
        expect(registry.node.store.heldCounts(author1, signerOf(a1))).toEqual(a1.node.store.heldCounts(author1, signerOf(a1)));
        expect(registry.node.store.held(lost)).toMatchObject({ via: urlOf(`q.test`) });
        const synced1 = roles.registry.authors.find((each) => each.author === author1);
        expect(synced1?.holders.map((each) => [each.url, each.role, each.via])).toEqual(
            expect.arrayContaining([
                [urlOf(`q.test`), `registry`, urlOf(`g.test`)],
                [urlOf(`s1.test`), `shelter`, urlOf(`g.test`)],
            ]),
        );
        expect(synced1?.gaps).toEqual([]);

        const catalog = await catalogOf(net, `r.test`);
        const heads = new Map(catalogHeads(catalog).map((each) => [each.author, each.keys]));
        const [key1] = heads.get(author1) ?? [];
        expect(key1).toMatchObject({ key: signerOf(a1), held: [[1, key1?.max ?? 0]] });
        const [key2] = heads.get(author2) ?? [];
        expect(gapsOf(key2?.held ?? [], key2?.max ?? 0)).toEqual([[firstN, firstN]]);
        expect(roles.registry.authors.find((each) => each.author === author2)?.gaps).toEqual([{ key: signerOf(a2), ranges: [[firstN, firstN]] }]);
        expect(catalog.peers).toEqual(expect.arrayContaining([urlOf(`q.test`)]));
        // The shelter's own catalog shows the count it lost.
        const shelterKeys = (await catalogOf(net, `s1.test`)).authors.find((entry) => entry.author === author1)?.keys[0];
        expect(gapsOf(shelterKeys?.held ?? [], shelterKeys?.max ?? 0)).toEqual([[lostN, lostN]]);
    });
});

describe(`a guide`, () => {
    it(`ranks registries by coverage, and a reader catches one that overclaims`, async () => {
        const { internet, net, at } = internetOf();
        const a = at(`a.test`);
        const posts = [await post(a, `One`), await post(a, `Two`), await post(a, `Three`)];
        const author = authorOf(a);
        const full = at(`q1.test`, { roleRegistry: true, registryAuthors: `a.test` });
        await full.node.access.rolesPoll(signal());
        // Q2 reads A while A's node leaves its last post out of every page, so it holds less.
        const lastN = a.node.store.held(posts[2] ?? ``)?.n ?? 0;
        internet.overrides.set(`a.test`, withholding(a, lastN));
        const partial = at(`q2.test`, { roleRegistry: true, registryAuthors: `a.test` });
        await partial.node.access.rolesPoll(signal());
        internet.overrides.delete(`a.test`);
        expect(sizeOf((await catalogOf(net, `q2.test`)).authors.find((entry) => entry.author === author)?.keys[0]?.held ?? [])).toBeLessThan(lastN);

        // Q3 signs a catalog claiming all of A, and holds none of it.
        const liar = at(`q3.test`, { roleRegistry: true });
        const liarSelf = await liar.node.self.ensure();
        const claim = catalogHeads(await catalogOf(net, `q1.test`)).filter((each) => each.author === author);
        internet.overrides.set(`q3.test`, async (request) => {
            if (new URL(request.url).pathname !== `/v4/catalog`) {
                return undefined;
            }
            const page = await buildCatalogPage(
                { v: 4, holder: liarSelf.author, signer: liarSelf.signer, url: urlOf(`q3.test`), roles: [`registry`], at: new Date(clock.at).toISOString(), authors: claim.map((each) => ({ author: each.author, keys: [...each.keys] })) },
                deviceSigner(liar.identity, liarSelf.signer),
            );
            return Response.json({ page });
        });

        const guide = at(`g.test`, { roleGuide: true, guideSeeds: `q2.test q1.test q3.test` });
        await guide.node.access.rolesPoll(signal());
        const answer = GuideSearchAnswerSchema.parse((await net.get(`g.test`, `${ROOT}guide/search?author=${author}`, signal())).body);
        const order = answer.pages.map((page) => page.catalog.url);
        expect(order.indexOf(urlOf(`q1.test`))).toBeLessThan(order.indexOf(urlOf(`q2.test`)));
        expect(order.indexOf(urlOf(`q3.test`))).toBeLessThan(order.indexOf(urlOf(`q2.test`)));
        const guideView = (await guide.node.access.roles()).guide;
        expect(guideView.on).toBe(true);
        expect(guideView.holders.map((each) => each.problem)).toEqual([null, null, null]);

        // B asks the guide while A sleeps: the liar's claim fails its spot check and it ranks last.
        internet.down.add(`a.test`);
        const b = at(`b.test`, { guides: `g.test` });
        const source = followIn(b, author);
        const read = await readSource(b, net, source);
        expect(read.items).toHaveLength(3);
        const ranked = b.follows.followed(source.id)?.ranked ?? [];
        expect(ranked.at(-1)).toMatchObject({ url: urlOf(`q3.test`), check: `failed`, used: false });
        expect(ranked.find((each) => each.url === urlOf(`q1.test`))).toMatchObject({ check: `passed`, used: true, via: urlOf(`g.test`) });
        expect(ranked.find((each) => each.url === urlOf(`q3.test`))?.missed?.length).toBeGreaterThan(0);
        expect(b.node.roles.roles.failed().has(urlOf(`q3.test`))).toBe(true);
    });

    it(`refuses a page signed by one holder that names another's address, so its claims cannot fail that holder's spot checks`, async () => {
        const { net, at } = internetOf();
        const a = at(`a.test`);
        await post(a, `One`);
        const author = authorOf(a);
        const honest = at(`q1.test`, { roleRegistry: true, registryAuthors: `a.test` });
        await honest.node.access.rolesPoll(signal());
        // The liar's key set reaches the honest registry (as any delivery from it would bring it), so the registry serves it.
        const liar = at(`q3.test`);
        const liarSelf = await liar.node.self.ensure();
        expect(mergeKeySet(honest.node.store, liarSelf.author, liarSelf.ancestry, clock.at).ok).toBe(true);
        const held: [number, number][] = [[1, 500]];
        const claim = { author, keys: [{ key: signerOf(a), max: 500, held }] };
        const forged = await buildCatalogPage(
            { v: 4, holder: liarSelf.author, signer: liarSelf.signer, url: urlOf(`q1.test`), roles: [`registry`], at: new Date(clock.at).toISOString(), authors: [claim] },
            deviceSigner(liar.identity, liarSelf.signer),
        );
        const b = at(`b.test`);
        const checked = await checkPageAt({ node: b.node.store, net }, forged, signal());
        expect(checked).toMatchObject({ ok: false });
        // The honest registry's own page still checks out.
        const own = CatalogAnswerSchema.parse((await net.get(`q1.test`, `${ROOT}catalog`, signal())).body).page;
        expect(await checkPageAt({ node: b.node.store, net }, own, signal())).toMatchObject({ ok: true });
    });

    it(`hears of a holder by an announcement that paid its work, and of more by gossip`, async () => {
        const { net, at } = internetOf();
        const a = at(`a.test`);
        await post(a, `Hello`);
        const q = at(`q.test`, { roleRegistry: true, registryAuthors: `a.test` });
        await q.node.access.rolesPoll(signal());
        const guide = at(`g.test`, { roleGuide: true });
        const { author: guideAuthor } = await guide.node.self.ensure();
        const url = urlOf(`q.test`);
        expect(await net.post(`g.test`, `${ROOT}guide/announce`, { url, pow: { nonce: `0` } }, signal())).toMatchObject({ status: 403, body: { pow: 8 } });
        const pow = solvePow(announceSubject({ holder: guideAuthor, url }), 8);
        expect(await net.post(`g.test`, `${ROOT}guide/announce`, { url, pow }, signal())).toMatchObject({ status: 200, body: { ok: true } });
        expect((await guide.node.access.roles()).guide.holders).toMatchObject([{ url, via: `announce`, holder: authorOf(q), problem: null, authors: 2 }]);
        const guideCatalog = await catalogOf(net, `g.test`);
        expect(guideCatalog).toMatchObject({ roles: [`registry`, `guide`], peers: [url], pow: { announce: 8 } });

        // Another guide, seeded with the first only, reads its peers and so hears of Q.
        const other = at(`h.test`, { roleGuide: true, guideSeeds: `g.test` });
        await other.node.access.rolesPoll(signal());
        await other.node.access.rolesPoll(signal());
        expect((await other.node.access.roles()).guide.holders.map((each) => [each.url, each.via, each.problem])).toEqual([
            [urlOf(`g.test`), `seed`, null],
            [url, `gossip`, null],
        ]);
        const found = GuideSearchAnswerSchema.parse((await net.get(`h.test`, `${ROOT}guide/search?author=${authorOf(a)}`, signal())).body);
        expect(found.pages.map((page) => page.catalog.url)).toContain(url);
    });

    it(`hears of no holder past the most it keeps, so announcements cannot grow it without end`, async () => {
        const { net, at } = internetOf();
        const guide = at(`g.test`, { roleGuide: true });
        const { author: guideAuthor } = await guide.node.self.ensure();
        for (let index = 0; index < 1000; index += 1) {
            guide.node.roles.roles.heard(`https://h${index}.test${ROOT}`, `gossip`, clock.at);
        }
        const announce = async (url: string) => net.post(`g.test`, `${ROOT}guide/announce`, { url, pow: solvePow(announceSubject({ holder: guideAuthor, url }), 8) }, signal());
        expect(await announce(urlOf(`new.test`))).toMatchObject({ status: 503 });
        expect(guide.node.roles.roles.guideCounts().holders).toBe(1000);
        // One it knows already is read again.
        expect(await announce(`https://h1.test${ROOT}`)).toMatchObject({ status: 200 });
    });
});
