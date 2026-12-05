import type { ApprovedAction } from "@intentic/extension-api";
import { fakeExtensionApi } from "@intentic/extension-api/testing";
import { type ApprovalSchema, ApprovalSummarySchema } from "@intentic/sandbox-contract/schemas/approvals";
import { z } from "zod";
import { BundleSchema, checkBundle, checkCheckpoint, CheckpointSchema, checkRange, EntriesPageSchema, fromBase64, ProofSchema } from "@intentic/network-protocol";
import { manifest } from "../manifest.js";
import { verifierFor } from "../node/authors.js";
import * as server from "./server.js";

/* THE PUBLISHING ROUND TRIP, on the real API against a fake daemon whose `api.identity` signs with a real key set: the
   composer's draft goes to the approvals queue, a person's yes reaches `perform`, the entry is written to the
   intentic-network/2 log under a checkpoint the sandbox signed, and a far reader verifies the whole log from the public
   doors alone. Then a withdrawal, proofs, the catalog, an altered approval and a forged co-signature. The v1 log is no
   longer written from the composer; peers/peers.integration.test.ts covers its publisher, doors and readers. */

// What the backend filed in the approvals queue (POST /approvals on the fake daemon), by item id.
type Filed = Map<string, z.infer<typeof ApprovalSchema>>;
const approvalOf = async (filed: Filed, id: string) => {
    const item = filed.get(id);
    if (item === undefined) {
        throw new Error(`nothing was filed as ${id}`);
    }
    return item;
};

const yes = (id: string, digest: string, extra: Partial<ApprovedAction> = {}): ApprovedAction => ({ id, digest, summary: ``, details: ``, approvedAt: Date.now(), actionRules: {}, ...extra });

const ApprovalAnswerSchema = z.object({ approval: z.string() });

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
    const publish = async (text: string): Promise<string> => {
        const answer = await fake.route(`/publish`, { method: `POST`, headers: { "content-type": `application/json` }, body: JSON.stringify({ text, keywords: [`ai`] }) });
        expect(answer.status).toBe(200);
        return ApprovalAnswerSchema.parse(await answer.json()).approval;
    };
    // The v2 log as a far reader reads it from the public doors, checked against the sandbox's identity.
    const readLog = async () => {
        const checkpoint = CheckpointSchema.parse(await (await fake.publicRoute(`v2/log/checkpoint`)).json());
        const document = fake.identity.document();
        const head = await checkCheckpoint([document.host], checkpoint, verifierFor(document));
        if (!head.ok) {
            throw new Error(head.reason);
        }
        const { entries } = EntriesPageSchema.parse(await (await fake.publicRoute(`v2/log/entries?start=0&end=${head.value.size}`)).json());
        return { checkpoint, facts: head.value, entries, range: checkRange(head.value, [], entries) };
    };
    return { fake, publish, readLog, workspaceRoot: filed };
};

describe(`publishing to the Network log`, () => {
    it(`publishes only on a yes, and a far reader verifies the log from the public doors`, async () => {
        const { fake, publish, readLog, workspaceRoot } = await setup();
        const id = await publish(`Hello, Network.`);
        const approval = await approvalOf(workspaceRoot, id);
        if (approval.kind !== `action` || approval.performer === undefined) {
            throw new Error(`the draft was not filed as a performer action`);
        }
        expect(approval).toMatchObject({ status: `proposed`, cosign: `offered`, performer: { extension: `intentic.network` } });
        expect((await fake.publicRoute(`v2/log/checkpoint`)).status).toBe(404);

        expect(await fake.perform(yes(id, approval.performer.digest))).toEqual({ outcome: `done`, result: `v2 entry 0` });
        // Carrying the same yes out again changes nothing.
        expect(await fake.perform(yes(id, approval.performer.digest))).toEqual({ outcome: `done`, result: `v2 entry 0` });

        const { checkpoint, entries, range } = await readLog();
        expect(range.ok).toBe(true);
        expect(entries[0]).toMatchObject({ seq: 0, entry: { op: `put`, record: { "@type": `SocialMediaPosting`, text: `Hello, Network.`, keywords: [`ai`] } } });
        expect(checkpoint.body.startsWith(`sandbox-fake.sbx.test/intentic.network/2\n2\n`)).toBe(true);
        // Nothing went to the v1 log.
        expect((await fake.publicRoute(`log/checkpoint`)).status).toBe(404);
    });

    it(`withdraws an entry: its text leaves, its leaf stays, and the log still verifies`, async () => {
        const { fake, publish, readLog, workspaceRoot } = await setup();
        for (const text of [`First`, `Second`]) {
            const id = await publish(text);
            const approval = await approvalOf(workspaceRoot, id);
            await fake.perform(yes(id, approval.kind === `action` ? (approval.performer?.digest ?? ``) : ``));
        }
        const withdraw = ApprovalAnswerSchema.parse(await (await fake.route(`/retract/0`, { method: `POST` })).json()).approval;
        const approval = await approvalOf(workspaceRoot, withdraw);
        expect(await fake.perform(yes(withdraw, approval.kind === `action` ? (approval.performer?.digest ?? ``) : ``))).toEqual({ outcome: `done`, result: `v2 entry 3` });

        const { entries, range } = await readLog();
        expect(entries.map((served) => (`erased` in served ? `erased` : served.entry.op))).toEqual([`erased`, `put`, `put`, `del`]);
        expect(JSON.stringify(entries)).not.toContain(`First`);
        expect(range.ok).toBe(true);
        // Only what this log holds now can be withdrawn.
        expect((await fake.route(`/retract/0`, { method: `POST` })).status).toBe(500);
    });

    it(`serves proofs a reader checks against the signed root`, async () => {
        const { fake, publish, readLog, workspaceRoot } = await setup();
        for (const text of [`a`, `b`, `c`]) {
            const id = await publish(text);
            const approval = await approvalOf(workspaceRoot, id);
            await fake.perform(yes(id, approval.kind === `action` ? (approval.performer?.digest ?? ``) : ``));
        }
        const { checkpoint, facts, entries } = await readLog();
        expect(facts.size).toBe(4);
        const served = entries[2];
        const inclusion = ProofSchema.parse(await (await fake.publicRoute(`v2/log/proof/inclusion?index=2&size=4`)).json());
        if (served === undefined || !(`entry` in served)) {
            throw new Error(`entry 2 was not served whole`);
        }
        const bundle = { address: fake.identity.document().host, checkpoint, seq: 2, entry: served.entry, proof: inclusion.proof };
        expect((await checkBundle(bundle, verifierFor(fake.identity.document()))).ok).toBe(true);
        const consistency = ProofSchema.parse(await (await fake.publicRoute(`v2/log/proof/consistency?from=1&to=4`)).json());
        expect(consistency.proof.map((hash) => fromBase64(hash)?.length)).toEqual([32, 32]);
    });

    it(`refuses an approval for other words, and a co-signature that does not verify`, async () => {
        const { fake, publish, workspaceRoot } = await setup();
        const id = await publish(`Exact words`);
        const approval = await approvalOf(workspaceRoot, id);
        const digest = approval.kind === `action` ? (approval.performer?.digest ?? ``) : ``;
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
        expect((await fake.publicRoute(`v2/log/checkpoint`)).status).toBe(404);
    });

    it(`requires a passkey when the owner says so`, async () => {
        const { fake, publish, workspaceRoot } = await setup();
        fake.setSettings({ requirePasskey: true });
        const id = await publish(`Needs a passkey`);
        const approval = await approvalOf(workspaceRoot, id);
        expect(approval).toMatchObject({ cosign: `required` });
        expect(await fake.perform(yes(id, approval.kind === `action` ? (approval.performer?.digest ?? ``) : ``))).toMatchObject({ outcome: `refused`, error: `this needs approving with a passkey` });
    });

    it(`keeps a catalog of what the log holds, which a reader verifies on its own`, async () => {
        const { fake, publish, workspaceRoot } = await setup();
        fake.setSettings({ catalogKeywords: `ai, energy`, catalogLanguages: `pl` });
        const id = await publish(`Catalogued`);
        const approval = await approvalOf(workspaceRoot, id);
        await fake.perform(yes(id, approval.kind === `action` ? (approval.performer?.digest ?? ``) : ``));
        const bundle = BundleSchema.parse(await (await fake.publicRoute(`v2/record?key=DataCatalog/self`)).json());
        expect(bundle.entry.record).toMatchObject({ "@type": `DataCatalog`, keywords: [`ai`, `energy`], inLanguage: [`pl`], dataset: [{ name: `SocialMediaPosting` }] });
        expect((await checkBundle(bundle, verifierFor(fake.identity.document()))).ok).toBe(true);
    });
});
