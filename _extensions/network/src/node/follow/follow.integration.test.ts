import { checkEnvelope, checkKeySet, envelopeHead, EnvelopeSchema, EnvelopesPageSchema, type NetworkRecord, SCHEMA_ORG, SIGN_PURPOSES } from "@intentic/network-protocol";
import { createFollowing } from "../../server/following.js";
import { memoryIdentityCache } from "../../server/verify/identity-cache.js";
import { reverify } from "../../server/verify/reverify.js";
import { SettingsSchema } from "../../wire.js";
import { holderAt } from "../authors.js";
import { heldKeySet } from "../key-sets.js";
import { DOOR, fakeInternet, type Host } from "../fake-door.testing.js";
import { approve, cleanUp, clock, followIn, itemsOf, readSource, type Sandbox, sandboxAt } from "../sandbox.testing.js";
import { deviceSigner } from "../self.js";
import { suiteVerify } from "../suite-verify.js";

/* FOLLOWING AN intentic-network/4 AUTHOR ACROSS HOLDERS, on one fake internet (fake-door.testing.ts). A is the author, C
   another node that holds A's envelopes (it followed A), B the reader. A's own node withholds a count: B fills the gap
   from C. C serves a second envelope at a count B already holds, signed with A's key: B's spot check keeps it beside the
   first and flags the key, and the source is not held. A's sandbox rotates its s2s key: its next post is signed by the
   new key, which takes the old one's place by a handover, and B follows the same author through both. Two rotations in
   a row are followed when a pass of the roles sees the first before the second; two that no pass saw cannot be, and
   the write says why. A's owner recovers the sandbox through its recovery key, which A's inception names by
   fingerprint: the same author again, B verifying the envelopes of the lost key and of the new one. And a source of
   kind `intentic2` or `intentic3` moves to `intentic4` under its id when its locator proves an author, or stays, saying
   why, when it does not. */

afterAll(cleanUp);

const ROOT = `${DOOR}/v4/`;
const internetOf = () => {
    const hosts = new Map<string, Host>();
    const internet = fakeInternet(hosts);
    return { hosts, internet, net: internet.net, at: (host: string) => sandboxAt(host, hosts, internet.net) };
};

const authorOf = (sandbox: Sandbox): string => sandbox.node.self.author() ?? ``;
// The device key a sandbox signs with now, as it last checked.
const signerOf = (sandbox: Sandbox): string => sandbox.node.self.known()?.signer ?? ``;

// The envelope a sandbox holds at a count of one of its author's keys.
const atCount = (sandbox: Sandbox, author: string, signer: string, n: number) => {
    const [served] = sandbox.node.store.served(author, signer, `public`, n, n);
    return EnvelopeSchema.parse(served);
};

describe(`following an intentic-network/4 author across holders`, () => {
    it(`fills a count the author's own node withholds from another holder`, async () => {
        const { internet, net, at } = internetOf();
        const [a, b, c] = [at(`a.test`), at(`b.test`), at(`c.test`)];
        await approve(a, await a.node.service.post(`First`));
        const second = await approve(a, await a.node.service.post(`Second`));
        const author = authorOf(a);
        const signer = signerOf(a);
        // Counts 1 and 3 are the posts, 2 the catalog that names their type.
        expect(a.node.store.held(second)).toMatchObject({ author, signer, n: 3 });
        await readSource(c, net, followIn(c, `a.test`));
        expect(c.node.store.heldCounts(author, signer)).toEqual([1, 2, 3]);

        // A's node says it holds 1..3 but leaves count 3 out of every page it serves.
        internet.overrides.set(`a.test`, async (request) => {
            if (new URL(request.url).pathname !== `/v4/envelopes`) {
                return undefined;
            }
            const answer = await a.node.door(request, { route: `v4/envelopes`, at: Date.now(), proofOfWork: undefined });
            const page = EnvelopesPageSchema.parse(await answer?.json());
            return Response.json({ envelopes: page.envelopes.filter((each) => each.head.n !== 3) });
        });
        const source = followIn(b, `a.test`);
        const read = await readSource(b, net, source, [holderAt(`c.test`)]);
        expect(read.items).toHaveLength(2);
        expect(b.node.store.held(second)).toMatchObject({ n: 3, via: `https://c.test${ROOT}` });
        expect(b.follows.followed(source.id)).toMatchObject({
            author,
            problem: null,
            holders: [`https://a.test${ROOT}`, `https://c.test${ROOT}`],
            coverage: [{ key: signer, held: 3, max: 3, flagged: false }],
        });
        expect(itemsOf(b, source.id).map((item) => item.record[`text`] ?? item.record[`articleBody`]).length).toBe(2);
    });

    it(`flags a key a duplicate count shows, and does not hold the source`, async () => {
        const { net, at } = internetOf();
        const [a, b, c] = [at(`a.test`), at(`b.test`), at(`c.test`)];
        await approve(a, await a.node.service.post(`The real one`));
        const author = authorOf(a);
        const signer = signerOf(a);
        await readSource(c, net, followIn(c, `a.test`));

        // A second envelope at count 1, signed with A's own key (a device that reused its count), reaches C.
        const genuine = atCount(a, author, signer, 1);
        const record = { ...genuine.record, "@context": SCHEMA_ORG, "@type": `SocialMediaPosting`, text: `Another one at the same count` } satisfies NetworkRecord;
        const head = envelopeHead({ author, signer, n: 1, at: new Date(clock.at).toISOString(), record });
        const forged = { head, sig: await deviceSigner(a.identity, signer)(SIGN_PURPOSES.envelope, head), record };
        const set = checkKeySet(author, a.node.store.statements(author), suiteVerify);
        const checked = set.ok ? checkEnvelope(forged, set.value.state, suiteVerify) : set;
        if (!checked.ok) {
            throw new Error(checked.reason);
        }
        expect(c.node.store.accept(checked.value, { via: `test`, receivedAt: clock.at }).stored).toBe(true);
        expect(c.node.store.served(author, signer, `public`, 1, 1)).toHaveLength(2);

        // B reads A first (one envelope at count 1), then C: the spot check asks count 1 again and C serves both.
        const source = followIn(b, `a.test`);
        await readSource(b, net, source, [holderAt(`c.test`)]);
        expect(b.node.store.duplicates(author)).toEqual([expect.objectContaining({ signer, n: 1 })]);
        expect(b.follows.followed(source.id)?.coverage).toEqual([{ key: signer, held: 2, max: 2, flagged: true }]);
        // Nothing holds the source: it stays on, its feed keeps the post, and it is read again as before.
        expect(b.store.source(source.id)?.enabled).toBe(true);
        expect(itemsOf(b, source.id)).toHaveLength(1);
        await readSource(b, net, source, [holderAt(`c.test`)]);
        expect(b.follows.followed(source.id)).toMatchObject({ problem: null, coverage: [{ key: signer, flagged: true }] });
    });

    it(`keeps the author when its sandbox rotates its s2s key`, async () => {
        const { net, at } = internetOf();
        const [a, b] = [at(`a.test`), at(`b.test`)];
        await approve(a, await a.node.service.post(`Before the rotation`));
        const author = authorOf(a);
        const first = signerOf(a);
        const source = followIn(b, `a.test`);
        await readSource(b, net, source);

        // The sandbox moves to a new s2s key the old one vouches for; the next envelope is signed by the new key.
        a.identity.rotate();
        const after = await approve(a, await a.node.service.post(`After the rotation`));
        expect(authorOf(a)).toBe(author);
        const statements = a.node.store.statements(author);
        expect(statements.map((each) => each.statement)).toMatchObject([{ op: `inception` }, { op: `handover`, vouch: { by: `key` }, retires: { upTo: 2, sealedUpTo: 0, keysUpTo: 0 } }]);
        const signer = a.node.store.held(after)?.signer ?? ``;
        expect(signer).not.toBe(first);
        expect(a.node.store.held(after)).toMatchObject({ author, n: 1 });

        // B checks the handover and takes the new key's envelope under the same author.
        const read = await readSource(b, net, source);
        expect(read.items).toHaveLength(1);
        expect(read.items[0]?.record).toMatchObject({ text: `After the rotation` });
        expect(b.follows.followed(source.id)).toMatchObject({ author, problem: null });
        expect(b.follows.followed(source.id)?.coverage).toEqual([
            { key: first, held: 2, max: 2, flagged: false },
            { key: signer, held: 1, max: 1, flagged: false },
        ]);
        expect(itemsOf(b, source.id).map((item) => item.proof[`status`])).toEqual([`verified`, `verified`]);

        // Verify again checks each item's envelope against the key set as B holds it now, both keys in it.
        const offline = async (): Promise<never> => {
            throw new Error(`nothing here is read from ATProto`);
        };
        const again = { atproto: { get: offline, txt: offline, cache: memoryIdentityCache() }, pinnedIdentity: () => undefined, keySet: (who: string) => heldKeySet(b.node.store, who) };
        for (const { id } of itemsOf(b, source.id)) {
            const item = b.store.item(id);
            expect(item === undefined ? undefined : await reverify(item, again)).toMatchObject({ status: `verified`, checks: [{ check: `signature`, ok: true }, { check: `key-set`, ok: true, value: `2` }] });
        }
    });

    it(`follows two rotations in a row that a pass saw one by one, and says why it cannot follow two no pass saw`, async () => {
        const { net, at } = internetOf();
        const [a, b, d] = [at(`a.test`), at(`b.test`), at(`d.test`)];
        await approve(a, await a.node.service.post(`Before the rotations`));
        const author = authorOf(a);
        const source = followIn(b, `a.test`);
        await readSource(b, net, source);

        // The first rotation is seen by a pass of the roles, which hands it over at once; the second comes before the
        // next write, which hands it over in turn.
        a.identity.rotate();
        await a.node.access.rolesPoll(AbortSignal.timeout(20_000));
        expect(a.node.store.statements(author).map((each) => each.statement.op)).toEqual([`inception`, `handover`]);
        a.identity.rotate();
        const after = await approve(a, await a.node.service.post(`After two rotations`));
        expect(a.node.store.statements(author).map((each) => each.statement.op)).toEqual([`inception`, `handover`, `handover`]);
        expect(authorOf(a)).toBe(author);
        const read = await readSource(b, net, source);
        expect(read.items.map((item) => item.record)).toEqual([expect.objectContaining({ text: `After two rotations` })]);
        expect(b.node.store.held(after)).toMatchObject({ author, signer: signerOf(a), n: 1 });
        expect(b.follows.followed(source.id)?.coverage.map((key) => key.held)).toEqual([2, 0, 1]);

        // D's two rotations fall between two of its checks: the second vouch names a key its set never took in.
        await approve(d, await d.node.service.post(`Before`));
        d.identity.rotate();
        d.identity.rotate();
        await expect(approve(d, await d.node.service.post(`After`))).rejects.toThrow(/changed more than once/u);
        expect(d.node.self.problem()).toMatch(/only a recovery of the sandbox can bring its key back in/u);
    });

    it(`keeps the author when the owner recovers its sandbox through its recovery key`, async () => {
        const { hosts, net, at } = internetOf();
        const a = sandboxAt(`a.test`, hosts, net, {}, { recovery: true });
        const b = at(`b.test`);
        const before = await approve(a, await a.node.service.post(`Before the recovery`));
        const author = authorOf(a);
        const lost = signerOf(a);
        // A's inception names the recovery key by the fingerprint its s2s document publishes, all the document says of it.
        const fingerprint = a.identity.current().recovery;
        expect(fingerprint).toMatch(/^isr2:/u);
        expect(a.node.store.statements(author)[0]?.statement).toMatchObject({ op: `inception`, recovery: fingerprint });
        const source = followIn(b, `a.test`);
        await readSource(b, net, source);

        // The sandbox's key is lost; the owner pastes the recovery secret and the daemon moves to a new key set the
        // recovery key vouches for. A's node carries the author onto it and retires the lost key at its last count.
        a.identity.recover();
        const after = await approve(a, await a.node.service.post(`After the recovery`));
        expect(authorOf(a)).toBe(author);
        const statements = a.node.store.statements(author);
        expect(statements.map((each) => each.statement.op)).toEqual([`inception`, `handover`]);
        expect(statements[1]?.statement).toMatchObject({ vouch: { by: `recovery`, fingerprint }, removes: [{ key: lost, upTo: 2 }] });
        const signer = a.node.store.held(after)?.signer ?? ``;
        expect(signer).not.toBe(lost);

        // B follows the same author through the recovery, and checks both keys' envelopes against the key set it holds.
        const read = await readSource(b, net, source);
        expect(read.items.map((item) => item.record)).toEqual([expect.objectContaining({ text: `After the recovery` })]);
        expect(b.follows.followed(source.id)).toMatchObject({ author, problem: null });
        expect(itemsOf(b, source.id).map((item) => item.proof[`status`])).toEqual([`verified`, `verified`]);
        const set = checkKeySet(author, b.node.store.statements(author), suiteVerify);
        expect(set.ok && set.value.state.recovery?.fingerprint).toBe(fingerprint);
        for (const id of [before, after]) {
            const envelope = EnvelopeSchema.parse(b.node.store.held(id)?.envelope);
            expect(set.ok && checkEnvelope(envelope, set.value.state, suiteVerify).ok).toBe(true);
        }
        // The recovery key's vouch is an hsig-root/1 signature: seconds of work.
    }, 60_000);

    it(`moves an intentic-network/2 or /3 source to intentic-network/4, or keeps it saying why`, async () => {
        const { net, at } = internetOf();
        const [a, b, c] = [at(`a.test`), at(`b.test`), at(`c.test`)];
        await approve(a, await a.node.service.post(`Still here after the move`));
        const following = createFollowing(b.store, async () => SettingsSchema.parse({}), { node: b.node.store, net });

        // A source added when A served intentic-network/2: same id, now of kind intentic4, its feed read the v4 way.
        const old = b.store.add({ kind: `intentic2`, address: `a.test`, label: `A` }, clock.at);
        const read = await following.read(old, AbortSignal.timeout(20_000));
        expect(read.items).toHaveLength(1);
        expect(b.store.source(old.id)).toMatchObject({ id: old.id, kind: `intentic4`, address: `a.test`, label: `A` });
        expect(b.follows.followed(old.id)).toMatchObject({ author: authorOf(a), problem: null });
        expect(itemsOf(b, old.id)).toHaveLength(1);

        // An address that proves no author stays an intentic2 source, its read failing with why.
        const gone = b.store.add({ kind: `intentic2`, address: `gone.test`, label: `` }, clock.at);
        await expect(following.read(gone, AbortSignal.timeout(20_000))).rejects.toThrow(/cannot move to intentic-network\/4 yet/u);
        expect(b.store.source(gone.id)?.kind).toBe(`intentic2`);

        // So does one whose author this sandbox already follows under the new kind.
        const twice = b.store.add({ kind: `intentic2`, address: `a.test`, label: `` }, clock.at);
        await expect(following.read(twice, AbortSignal.timeout(20_000))).rejects.toThrow(/already follows a\.test/u);
        expect(b.store.source(twice.id)?.kind).toBe(`intentic2`);

        // An intentic-network/3 source followed by its v3 author id moves by the host its row says it was found at.
        const atC = createFollowing(c.store, async () => SettingsSchema.parse({}), { node: c.node.store, net });
        const v3Id = `ik${`q`.repeat(52)}`;
        const byId = c.store.add({ kind: `intentic3`, address: v3Id, label: `A as v3` }, clock.at);
        c.store.db.prepare(`INSERT INTO follow3_authors(sourceId, author, host) VALUES (?, ?, ?)`).run(byId.id, v3Id, `a.test`);
        expect(atC.access.views(SettingsSchema.parse({}))).toEqual([expect.objectContaining({ sourceId: byId.id, protocol: 3, fingerprint: v3Id })]);
        const moved = await atC.read(byId, AbortSignal.timeout(20_000));
        expect(moved.items).toHaveLength(1);
        expect(c.store.source(byId.id)).toMatchObject({ kind: `intentic4`, address: `a.test`, label: `A as v3` });
        expect(atC.access.views(SettingsSchema.parse({}))).toEqual([expect.objectContaining({ sourceId: byId.id, protocol: 4, fingerprint: authorOf(a) })]);

        // One with nothing but its v3 author id cannot move: the id names nothing in v4.
        const lost = c.store.add({ kind: `intentic3`, address: `ik${`r`.repeat(52)}`, label: `` }, clock.at);
        await expect(atC.read(lost, AbortSignal.timeout(20_000))).rejects.toThrow(/no host or domain is known to find it by/u);
        expect(c.store.source(lost.id)?.kind).toBe(`intentic3`);
    });
});
