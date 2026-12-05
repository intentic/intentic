import { checkEnvelope, checkKeyLog, CountsSchema, IndexPageSchema, KeysAnswerSchema } from "@intentic/network-protocol";
import { DOOR, fakeInternet, type Host } from "./fake-door.testing.js";
import { approve, cleanUp, clock, followIn, itemsOf, readSource, sandboxAt } from "./sandbox.testing.js";
import { suiteVerify } from "./suite-verify.js";

/* TWO intentic-network/3 NODES ON ONE FAKE INTERNET (fake-door.testing.ts: only the routes the manifest declares get
   through). A posts on a person's yes. B follows A by its host: the locator's catalog, key log and identity document
   check out, A's post is in B's feed with a proof that names the envelope check. B comments (on a yes) and likes (B lets
   reactions through); B's outbox delivers both to A's own node, which verifies them against B's key log and indexes
   them, so both nodes' thread tools see one reply and one like, checked item by item. A withdraws the post on another
   yes: B's next read takes it out of its feed and erases its copy. And a delivery A's door refuses for a while is tried
   again when its Retry-After says, until it lands. */

afterAll(cleanUp);

const setup = () => {
    const hosts = new Map<string, Host>();
    const internet = fakeInternet(hosts);
    const a = sandboxAt(`a.test`, hosts, internet.net);
    const b = sandboxAt(`b.test`, hosts, internet.net, { interactions: `auto` });
    return { internet, net: internet.net, a, b };
};

describe(`two intentic-network/3 nodes`, () => {
    it(`publish on a yes, follow, comment and like, and erase a withdrawal at the follower`, async () => {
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
        expect(item?.proof).toMatchObject({ status: `verified`, scheme: `intentic-envelope`, binding: { kind: `key`, value: authorA, verified: true }, checks: [{ check: `signature`, ok: true }, { check: `key-log`, ok: true }] });
        expect(item?.original).toMatchObject({ head: { author: authorA, n: 1, op: `put` } });
        expect(b.follows.followed(source.id)).toMatchObject({ author: authorA, host: `a.test`, problem: null, holders: [`https://a.test${DOOR}/v3/`] });

        // B comments (a comment always waits for a yes) and likes (B lets reactions through by themselves).
        await approve(b, await b.node.service.comment(`Nice post, A`, post));
        expect(await b.node.service.react(`like`, post, false)).toMatchObject({ kind: `written` });
        await b.node.outbox.run();
        expect(b.node.queue.outbox().map((row) => row.outcome)).toEqual([`delivered to https://a.test${DOOR}/v3/`, `delivered to https://a.test${DOOR}/v3/`]);

        // A took both, verified, and counts them; what its index hands out verifies against B's key log.
        const reader = (path: string) => net.get(`a.test`, `${DOOR}/v3/${path}`, AbortSignal.timeout(5000));
        expect(CountsSchema.parse((await reader(`index/counts?target=${encodeURIComponent(post)}`)).body)).toEqual({ target: post, counts: { "Comment.parentItem": 1, "LikeAction.object": 1 } });
        const refs = IndexPageSchema.parse((await reader(`index/refs?target=${encodeURIComponent(post)}&rel=Comment.parentItem`)).body);
        const authorB = b.node.self.author() ?? ``;
        const keysB = KeysAnswerSchema.parse((await net.get(`b.test`, `${DOOR}/v3/keys?author=${authorB}`, AbortSignal.timeout(5000))).body);
        const logB = checkKeyLog(authorB, keysB.statements, suiteVerify);
        const [comment] = refs.items;
        expect(comment?.record).toMatchObject({ "@type": `Comment`, text: `Nice post, A`, parentItem: { "@id": post } });
        expect(logB.ok && comment !== undefined && checkEnvelope(comment, logB.value.state, suiteVerify).ok).toBe(true);

        // Both thread tools see the same: A from its own index, B at A's node, checking each item there.
        expect(await a.node.service.thread(post, undefined, 10, AbortSignal.timeout(5000))).toMatchObject({ where: `this sandbox`, counts: { "Comment.parentItem": 1, "LikeAction.object": 1 } });
        const atA = await b.node.service.thread(post, undefined, 10, AbortSignal.timeout(5000));
        expect(atA).toMatchObject({ where: `https://a.test${DOOR}/v3/`, leftOut: [] });
        expect(atA.items.map((each) => each.rels[0]).toSorted()).toEqual([`Comment.parentItem`, `LikeAction.object`]);

        // A withdraws the post on a yes: B's next read drops it from the feed and erases its copy.
        await approve(a, await a.node.service.retract(postId));
        expect(a.node.store.held(postId)?.envelope).toBeUndefined();
        const after = await readSource(b, net, source);
        expect(after.removed).toContain(post);
        expect(itemsOf(b, source.id)).toEqual([]);
        expect(b.node.store.held(postId)).toMatchObject({ author: authorA, n: 1 });
        expect(b.node.store.held(postId)?.envelope).toBeUndefined();
        expect(b.node.store.byIds([postId])).toEqual([{ erased: { author: authorA, signer: authorA, n: 1 }, by: expect.stringMatching(/^[0-9a-f]{64}$/u) }]);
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
            if (request.method === `POST` && new URL(request.url).pathname.endsWith(`/v3/deliver`) && refusals < 1) {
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
        expect(b.node.queue.outbox()[0]).toMatchObject({ attempts: 2, outcome: `delivered to https://a.test${DOOR}/v3/` });
        expect(refusals).toBe(1);
        const counts = CountsSchema.parse((await net.get(`a.test`, `${DOOR}/v3/index/counts?target=${encodeURIComponent(item?.nativeId ?? ``)}`, AbortSignal.timeout(5000))).body);
        expect(counts.counts).toEqual({ "LikeAction.object": 1 });
    });
});
