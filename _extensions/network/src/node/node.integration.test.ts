import { checkEnvelope, checkKeySet, CountsSchema, IndexPageSchema, KeysAnswerSchema } from "@intentic/network-protocol";
import { DOOR, fakeInternet, type Host } from "./fake-door.testing.js";
import { approve, cleanUp, clock, followIn, itemsOf, readSource, sandboxAt } from "./sandbox.testing.js";
import { suiteVerify } from "./suite-verify.js";

/* TWO intentic-network/4 NODES ON ONE FAKE INTERNET (fake-door.testing.ts: only the routes the manifest declares get
   through). A posts on a person's yes. B follows A by its host: the locator's catalog, key set and identity document
   check out, A's post is in B's feed with a proof that names the envelope check. A edits the post at its identifier: B's
   next read replaces the feed item in place. B comments (on a yes), its sandbox rotates its s2s key, and B likes (B lets
   reactions through); B's outbox delivers both to A's own node, which holds none of B's key set and verifies them from
   the statements each delivery carries (B's inception, and for the like its new key's handover), and indexes them, so both
   nodes' thread tools see one reply and one like, checked item by item. B undoes the like: A's count drops it. A
   withdraws the post on another yes (a DeleteAction of its key): A keeps only husks of it, and B's next read takes it out
   of its feed and keeps the husks too, still counted as held. And a delivery A's door refuses for a while is tried again
   when its Retry-After says, until it lands. */

afterAll(cleanUp);

const setup = () => {
    const hosts = new Map<string, Host>();
    const internet = fakeInternet(hosts);
    const a = sandboxAt(`a.test`, hosts, internet.net);
    const b = sandboxAt(`b.test`, hosts, internet.net, { interactions: `auto` });
    return { internet, net: internet.net, a, b };
};

describe(`two intentic-network/4 nodes`, () => {
    it(`publish on a yes, follow, edit, comment, like and undo it, and drop a withdrawal at the follower`, async () => {
        const { net, a, b } = setup();
        const postId = await approve(a, await a.node.service.post(`Hello from A`));
        const authorA = a.node.self.author() ?? ``;
        expect([...a.filed.values()][0]).toMatchObject({ status: `proposed`, cosign: `offered`, performer: { extension: `intentic.network` } });
        expect(a.node.store.currentRecord(authorA, `DataCatalog/self`)?.record).toMatchObject({ dataset: [{ "@type": `Dataset`, name: `SocialMediaPosting` }] });

        // B follows A by its host; the post is in B's feed, under the author id, with the envelope as its original.
        const source = followIn(b, `a.test`);
        const read = await readSource(b, net, source);
        expect(read.items).toHaveLength(1);
        const [item] = itemsOf(b, source.id);
        const post = item?.nativeId ?? ``;
        expect(post).toMatch(new RegExp(`^inp://${authorA}/SocialMediaPosting/`, `u`));
        expect(item?.proof).toMatchObject({ status: `verified`, scheme: `intentic-envelope`, binding: { kind: `key`, value: authorA, verified: true }, checks: [{ check: `signature`, ok: true }, { check: `key-set`, ok: true }] });
        expect(item?.original).toMatchObject({ head: { v: 4, author: authorA, n: 1 }, record: { "@type": `SocialMediaPosting`, text: `Hello from A` } });
        expect(b.follows.followed(source.id)).toMatchObject({ author: authorA, host: `a.test`, problem: null, holders: [`https://a.test${DOOR}/v4/`] });

        // A edits the post at its identifier: the new version replaces the feed item at B, under the same native id.
        const identifier = post.split(`/`).at(-1) ?? ``;
        const editId = await approve(a, await a.node.service.publish({ type: `SocialMediaPosting`, text: `Hello again from A`, identifier }));
        expect(a.node.store.held(postId)).toMatchObject({ husk: true, deletedBy: undefined });
        const edited = await readSource(b, net, source);
        expect(edited.items.map((each) => each.nativeId)).toEqual([post]);
        expect(itemsOf(b, source.id).map((each) => [each.nativeId, each.record[`text`]])).toEqual([[post, `Hello again from A`]]);
        expect(b.node.store.held(postId)?.husk).toBe(true);

        // B comments (a comment always waits for a yes); then B's sandbox rotates its s2s key, and B likes (B lets
        // reactions through by themselves) under the new key.
        await approve(b, await b.node.service.comment(`Nice post, A`, post));
        const authorB = b.node.self.author() ?? ``;
        b.identity.rotate();
        expect(await b.node.service.react(`like`, post, false)).toMatchObject({ kind: `written` });
        expect(a.node.store.statements(authorB)).toEqual([]);
        await b.node.outbox.run();
        expect(b.node.queue.outbox().map((row) => row.outcome)).toEqual([`delivered to https://a.test${DOOR}/v4/`, `delivered to https://a.test${DOOR}/v4/`]);
        // A held none of B's set: it read the new key in from the path each delivery carried, and keeps it.
        expect(a.node.store.statements(authorB).map((each) => each.statement.op)).toEqual([`inception`, `handover`]);

        // A took both, verified, and counts them; what its index hands out verifies against B's key set.
        const reader = (path: string) => net.get(`a.test`, `${DOOR}/v4/${path}`, AbortSignal.timeout(5000));
        expect(CountsSchema.parse((await reader(`index/counts?target=${encodeURIComponent(post)}`)).body)).toEqual({ target: post, counts: { "Comment.parentItem": 1, "LikeAction.object": 1 } });
        const refs = IndexPageSchema.parse((await reader(`index/refs?target=${encodeURIComponent(post)}&rel=Comment.parentItem`)).body);
        const keysB = KeysAnswerSchema.parse((await net.get(`b.test`, `${DOOR}/v4/keys?author=${authorB}`, AbortSignal.timeout(5000))).body);
        const setB = checkKeySet(authorB, keysB.statements, suiteVerify);
        const [comment] = refs.items;
        expect(comment?.record).toMatchObject({ "@type": `Comment`, text: `Nice post, A`, parentItem: { "@id": post } });
        expect(setB.ok && comment !== undefined && checkEnvelope(comment, setB.value.state, suiteVerify).ok).toBe(true);

        // Both thread tools see the same: A from its own index, B at A's node, checking each item there.
        expect(await a.node.service.thread(post, undefined, 10, AbortSignal.timeout(5000))).toMatchObject({ where: `this sandbox`, counts: { "Comment.parentItem": 1, "LikeAction.object": 1 } });
        const atA = await b.node.service.thread(post, undefined, 10, AbortSignal.timeout(5000));
        expect(atA).toMatchObject({ where: `https://a.test${DOOR}/v4/`, leftOut: [] });
        expect(atA.items.map((each) => each.rels[0]).toSorted()).toEqual([`Comment.parentItem`, `LikeAction.object`]);

        // B undoes the like: a DeleteAction of its key, delivered to A, whose count drops it.
        expect(await b.node.service.react(`like`, post, true)).toMatchObject({ kind: `written` });
        expect(await b.node.service.react(`like`, post, true)).toMatchObject({ kind: `unchanged` });
        await b.node.outbox.run();
        expect(CountsSchema.parse((await reader(`index/counts?target=${encodeURIComponent(post)}`)).body)).toEqual({ target: post, counts: { "Comment.parentItem": 1 } });

        // A withdraws the post on a yes: a DeleteAction of its key. A keeps husks of both versions; B's next read drops
        // the item from the feed and keeps the husks too, counted as held.
        await approve(a, await a.node.service.retract(editId));
        expect(a.node.store.held(editId)).toMatchObject({ husk: true, deletedBy: expect.stringMatching(/^[0-9a-f]{64}$/u) });
        expect(a.node.store.held(editId)?.envelope).toBeUndefined();
        const after = await readSource(b, net, source);
        expect(after.removed).toContain(post);
        expect(itemsOf(b, source.id)).toEqual([]);
        expect(b.node.store.held(editId)).toMatchObject({ author: authorA, husk: true, deletedBy: expect.stringMatching(/^[0-9a-f]{64}$/u) });
        expect(b.node.store.byIds([postId, editId]).map((each) => Object.keys(each).toSorted())).toEqual([
            [`head`, `sig`],
            [`head`, `sig`],
        ]);
        const coverage = b.follows.followed(source.id)?.coverage ?? [];
        expect(coverage.map((key) => key.held === key.max && key.max > 0)).toEqual(coverage.map(() => true));
    });

    it(`tries a delivery again when the holder says, until it is accepted`, async () => {
        const { internet, net, a, b } = setup();
        await approve(a, await a.node.service.post(`Busy A`));
        const source = followIn(b, `a.test`);
        await readSource(b, net, source);
        const [item] = itemsOf(b, source.id);

        // A's door is busy for the first delivery: 503 with Retry-After.
        let refusals = 0;
        internet.overrides.set(`a.test`, (request) => {
            if (request.method === `POST` && new URL(request.url).pathname.endsWith(`/v4/deliver`) && refusals < 1) {
                refusals += 1;
                return Response.json({ error: `busy` }, { status: 503, headers: { "retry-after": `120` } });
            }
            return undefined;
        });
        expect(await b.node.service.react(`like`, item?.nativeId ?? ``, false)).toMatchObject({ kind: `written` });
        await b.node.outbox.run();
        const [waiting] = b.node.queue.outbox();
        expect(waiting).toMatchObject({ attempts: 1, doneAt: null, lastError: expect.stringContaining(`busy`) });
        expect((waiting?.nextAt ?? 0) - clock.at).toBeGreaterThan(100_000);

        // Not due yet: nothing is tried. Once Retry-After has passed, it lands.
        await b.node.outbox.run();
        expect(b.node.queue.outbox()[0]?.attempts).toBe(1);
        clock.at += 130_000;
        await b.node.outbox.run();
        expect(b.node.queue.outbox()[0]).toMatchObject({ attempts: 2, outcome: `delivered to https://a.test${DOOR}/v4/` });
        expect(refusals).toBe(1);
        const counts = CountsSchema.parse((await net.get(`a.test`, `${DOOR}/v4/index/counts?target=${encodeURIComponent(item?.nativeId ?? ``)}`, AbortSignal.timeout(5000))).body);
        expect(counts.counts).toEqual({ "LikeAction.object": 1 });
    });
});
