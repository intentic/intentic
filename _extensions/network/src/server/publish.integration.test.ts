import type { ApprovedAction } from "@intentic/extension-api";
import { fakeExtensionApi } from "@intentic/extension-api/testing";
import {
    CatalogAnswerSchema,
    checkEnvelope,
    checkKeySet,
    checkServed,
    EnvelopeSchema,
    EnvelopesPageSchema,
    HeadsAnswerSchema,
    isHusk,
    keyOf,
    KeysAnswerSchema,
    RecordAnswerSchema,
    type ServedEnvelope,
} from "@intentic/network-protocol";
import { type ApprovalSchema, ApprovalSummarySchema } from "@intentic/sandbox-contract/schemas/approvals";
import { z } from "zod";
import { manifest } from "../manifest.js";
import { suiteVerify } from "../node/suite-verify.js";
import * as server from "./server.js";

/* THE PUBLISHING ROUND TRIP, on the real API against a fake daemon whose `api.identity` signs with a real key set: the
   composer's draft goes to the approvals queue, a person's yes reaches `perform`, the record is written as an
   intentic-network/4 envelope the sandbox's s2s/2 key signed, and a far reader verifies everything this author holds
   from the public doors alone: its key set, its heads, every envelope and every husk. Then an edit by identifier, a
   withdrawal, the catalog, an altered approval, a forged co-signature and a required passkey. The v1 log is no longer written from the composer;
   peers/peers.integration.test.ts covers its publisher, doors and readers. */

// What the backend filed in the approvals queue (POST /approvals on the fake daemon), by item id.
type Filed = Map<string, z.infer<typeof ApprovalSchema>>;
const digestOf = (filed: Filed, id: string): string => {
    const item = filed.get(id);
    if (item?.kind !== `action` || item.performer === undefined) {
        throw new Error(`${id} was not filed as a performer action`);
    }
    return item.performer.digest;
};

const yes = (id: string, digest: string, extra: Partial<ApprovedAction> = {}): ApprovedAction => ({ id, digest, summary: ``, details: ``, approvedAt: Date.now(), actionRules: {}, ...extra });

const ApprovalAnswerSchema = z.object({ approval: z.string() });
const ENVELOPE_RESULT = /^envelope ([0-9a-f]{64})$/u;

const setup = async () => {
    const filed: Filed = new Map();
    const fake = await fakeExtensionApi({
        manifest,
        daemon: async (request) => {
            if (request.method !== `POST` || new URL(request.url).pathname !== `/approvals`) {
                return undefined;
            }
            const item = ApprovalSummarySchema.parse(await request.json());
            filed.set(item.id, item);
            return Response.json({ ok: true });
        },
    });
    await fake.activate(server);
    const door = async <T extends z.ZodType>(path: string, schema: T): Promise<z.infer<T>> => schema.parse(await (await fake.publicRoute(`v4/${path}`)).json());
    const author = (await door(`catalog`, CatalogAnswerSchema)).page.catalog.holder;
    const publish = async (text: string, identifier?: string): Promise<string> => {
        const answer = await fake.route(`/publish`, { method: `POST`, headers: { "content-type": `application/json` }, body: JSON.stringify({ text, keywords: [`ai`], identifier }) });
        expect(answer.status).toBe(200);
        return ApprovalAnswerSchema.parse(await answer.json()).approval;
    };
    // A draft approved as filed; the envelope it wrote.
    const approve = async (id: string): Promise<string> => {
        const outcome = await fake.perform(yes(id, digestOf(filed, id)));
        return ENVELOPE_RESULT.exec(outcome?.outcome === `done` ? (outcome.result ?? ``) : ``)?.[1] ?? ``;
    };
    // Everything this author holds, as a far reader reads it from the public doors, each item checked against the key set.
    const readAll = async () => {
        const keys = await door(`keys?author=${author}`, KeysAnswerSchema);
        const set = checkKeySet(author, keys.statements, suiteVerify);
        if (!set.ok) {
            throw new Error(set.reason);
        }
        const heads = (await door(`heads?authors=${author}`, HeadsAnswerSchema)).heads.find((each) => each.author === author)?.keys ?? [];
        const served: ServedEnvelope[] = [];
        for (const head of heads) {
            served.push(...(await door(`envelopes?author=${author}&key=${head.key}&from=1&to=${head.max}`, EnvelopesPageSchema)).envelopes);
        }
        const whole = served.flatMap((each) => (each.record === undefined ? [] : [{ ...each, record: each.record }]));
        // A husk verifies on its own: its head is signed whether or not the content is still there.
        const verified = served.every((each) => checkServed(each, set.value.state, suiteVerify).ok);
        return { served, whole, verified };
    };
    return { fake, filed, author, door, publish, approve, readAll };
};

describe(`publishing as an intentic-network/4 author`, () => {
    it(`publishes only on a yes, and a far reader verifies all of it from the public doors`, async () => {
        const { fake, filed, author, door, publish, approve, readAll } = await setup();
        const id = await publish(`Hello, Network.`);
        expect(filed.get(id)).toMatchObject({ status: `proposed`, cosign: `offered`, performer: { extension: `intentic.network` } });
        expect((await readAll()).served).toEqual([]);

        const envelope = await approve(id);
        expect(envelope).toMatch(/^[0-9a-f]{64}$/u);
        // Carrying the same yes out again changes nothing.
        expect(await fake.perform(yes(id, digestOf(filed, id)))).toEqual({ outcome: `done`, result: `envelope ${envelope}` });

        const { whole, verified } = await readAll();
        expect(verified).toBe(true);
        expect(whole.map((each) => [each.head.n, each.record[`@type`]])).toEqual([
            [1, `SocialMediaPosting`],
            [2, `DataCatalog`],
        ]);
        expect(whole[0]).toMatchObject({ head: { v: 4, author, n: 1 }, record: { "@type": `SocialMediaPosting`, text: `Hello, Network.`, keywords: [`ai`] } });
        // A new work's identifier is a time id, the rkey of its key.
        expect(whole[0]?.record[`identifier`]).toMatch(/^[2-7a-z]{13}$/u);
        expect(whole[0]?.head.signer).not.toBe(author);
        // The same envelope by its id, and as the record at its key.
        const [post] = whole;
        if (post === undefined) {
            throw new Error(`the post was not served`);
        }
        expect((await door(`envelopes/ids?ids=${envelope}`, EnvelopesPageSchema)).envelopes).toEqual([post]);
        expect((await door(`record?author=${author}&key=${keyOf(post.record) ?? ``}`, RecordAnswerSchema)).envelope).toEqual(post);
        // Nothing went to the v1 log.
        expect((await fake.publicRoute(`log/checkpoint`)).status).toBe(404);
    });

    it(`edits a post by its identifier: the record at its key is the new one, and the old one is a husk`, async () => {
        const { author, door, publish, approve, readAll } = await setup();
        await approve(await publish(`Frist`));
        const [first] = (await readAll()).whole;
        const identifier = z.string().parse(first?.record[`identifier`]);
        await approve(await publish(`First`, identifier));

        const { served, whole, verified } = await readAll();
        expect(verified).toBe(true);
        expect(served.map((each) => (isHusk(each) ? `husk` : each.record?.[`@type`]))).toEqual([`husk`, `DataCatalog`, `SocialMediaPosting`]);
        expect(whole.find((each) => each.record[`@type`] === `SocialMediaPosting`)?.record).toMatchObject({ text: `First`, identifier });
        const { envelope } = await door(`record?author=${author}&key=SocialMediaPosting/${identifier}`, RecordAnswerSchema);
        expect(envelope.record).toMatchObject({ text: `First` });
    });

    it(`withdraws a record: its words leave, its husk stays at its count, and it all still verifies`, async () => {
        const { fake, author, door, publish, approve, readAll } = await setup();
        const first = await approve(await publish(`First`));
        const [held] = (await readAll()).whole;
        const key = held === undefined ? `` : (keyOf(held.record) ?? ``);
        await approve(await publish(`Second`));
        const withdraw = ApprovalAnswerSchema.parse(await (await fake.route(`/retract/${first}`, { method: `POST` })).json()).approval;
        expect(await approve(withdraw)).toMatch(/^[0-9a-f]{64}$/u);

        const { served, whole, verified } = await readAll();
        expect(served.map((each) => (isHusk(each) ? `husk` : each.record?.[`@type`]))).toEqual([`husk`, `DataCatalog`, `SocialMediaPosting`, `DeleteAction`]);
        expect(whole.at(-1)?.record).toMatchObject({ "@type": `DeleteAction`, object: { "@id": expect.stringContaining(`${author}/${key}`) } });
        expect(JSON.stringify(served)).not.toContain(`First`);
        expect(verified).toBe(true);
        // The record at its key is now the DeleteAction that took it down.
        expect((await door(`record?author=${author}&key=${key}`, RecordAnswerSchema)).envelope.record).toMatchObject({ "@type": `DeleteAction` });
        // Only what this author holds now can be withdrawn.
        expect((await fake.route(`/retract/${first}`, { method: `POST` })).status).toBe(500);
    });

    it(`refuses an approval for other words, and a co-signature that does not verify`, async () => {
        const { fake, filed, publish, readAll } = await setup();
        const id = await publish(`Exact words`);
        const digest = digestOf(filed, id);
        expect(await fake.perform(yes(id, `0`.repeat(64)))).toMatchObject({ outcome: `refused` });
        const forged = {
            v: 1 as const,
            challenge: { v: 1 as const, sandbox: `fake`, item: id, digest },
            credentialId: `AAAA`,
            publicKey: { alg: -7 as const, jwk: { kty: `EC`, crv: `P-256`, x: `AAAA`, y: `AAAA` } },
            rpId: `example.com`,
            authenticatorData: `AAAA`,
            clientDataJSON: `AAAA`,
            signature: `AAAA`,
        };
        expect(await fake.perform(yes(id, digest, { cosign: forged }))).toMatchObject({ outcome: `refused` });
        expect((await readAll()).served).toEqual([]);
    });

    it(`requires a passkey when the owner says so`, async () => {
        const { fake, filed, publish } = await setup();
        fake.setSettings({ requirePasskey: true });
        const id = await publish(`Needs a passkey`);
        expect(filed.get(id)).toMatchObject({ cosign: `required` });
        expect(await fake.perform(yes(id, digestOf(filed, id)))).toMatchObject({ outcome: `refused`, error: `this needs approving with a passkey` });
    });

    it(`keeps a catalog record of what this author holds, which a reader verifies on its own`, async () => {
        const { fake, author, door, publish, approve } = await setup();
        fake.setSettings({ catalogKeywords: `ai, energy`, catalogLanguages: `pl` });
        await approve(await publish(`Catalogued`));
        const { envelope } = await door(`record?author=${author}&key=DataCatalog/self`, RecordAnswerSchema);
        expect(envelope.record).toMatchObject({ "@type": `DataCatalog`, keywords: [`ai`, `energy`], inLanguage: [`pl`], dataset: [{ name: `SocialMediaPosting` }] });
        const set = checkKeySet(author, (await door(`keys?author=${author}`, KeysAnswerSchema)).statements, suiteVerify);
        expect(set.ok && checkEnvelope(EnvelopeSchema.parse(envelope), set.value.state, suiteVerify).ok).toBe(true);
    });
});
