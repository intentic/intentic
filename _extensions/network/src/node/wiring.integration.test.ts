import type { ApprovedAction } from "@intentic/extension-api";
import { fakeExtensionApi } from "@intentic/extension-api/testing";
import { checkCheckpoint, CheckpointSchema } from "@intentic/network-protocol";
import { ApprovalSummarySchema } from "@intentic/sandbox-contract/schemas/approvals";
import { z } from "zod";
import { manifest } from "../manifest.js";
import * as server from "../server/server.js";
import { verifierFor } from "./authors.js";

/* THE NODE AS THE BACKEND SERVES IT, on the real activation against a fake daemon: its doors answer under v2/ beside
   v1's, its tools are listed beside the feed's, a reaction filed by the agent waits in the approvals queue as a v2 draft,
   and the person's yes writes it to the v2 log under a checkpoint the sandbox's own key signed. */

const setup = async (settings: Record<string, string | boolean> = {}) => {
    const filed = new Map<string, z.infer<typeof ApprovalSummarySchema>>();
    const fake = await fakeExtensionApi({
        manifest,
        settings,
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
    return { fake, filed };
};

describe(`the v2 node in the backend`, () => {
    it(`serves its doors and tools beside v1's, and writes a reaction only on a yes`, async () => {
        const { fake, filed } = await setup();
        expect((await fake.publicRoute(`v2/log/checkpoint`)).status).toBe(404);
        expect((await fake.publicRoute(`log/checkpoint`)).status).toBe(404);
        const names = (await fake.tools()).map((tool) => tool.name);
        expect(names).toEqual(expect.arrayContaining([`network_search`, `network_publish`, `network_react`, `network_comment`, `network_thread`]));

        const target = `https://example.com/a-post`;
        const answer = z.string().parse(await fake.callTool(`network_react`, { action: `like`, target }));
        expect(answer).toContain(`filed for the owner's approval`);
        const [item] = [...filed.values()];
        if (item?.kind !== `action` || item.performer === undefined) {
            throw new Error(`the reaction was not filed as a performer action`);
        }
        expect(item).toMatchObject({ status: `proposed`, cosign: `offered`, performer: { extension: `intentic.network` } });
        expect((await fake.publicRoute(`v2/log/checkpoint`)).status).toBe(404);

        const yes: ApprovedAction = { id: item.id, digest: item.performer.digest, summary: ``, details: ``, approvedAt: Date.now(), actionRules: {} };
        expect(await fake.perform(yes)).toEqual({ outcome: `done`, result: `v2 entry 0` });
        const checkpoint = CheckpointSchema.parse(await (await fake.publicRoute(`v2/log/checkpoint`)).json());
        expect((await checkCheckpoint([fake.identity.document().host], checkpoint, verifierFor(fake.identity.document()))).ok).toBe(true);
        expect(await (await fake.publicRoute(`v2/index/counts?target=${encodeURIComponent(target)}`)).json()).toEqual({ target, counts: { "LikeAction.object": 1 } });
        // The v1 log is untouched.
        expect((await fake.publicRoute(`log/checkpoint`)).status).toBe(404);
    });

    it(`lets reactions through by themselves when the owner says so, and refuses an altered approval`, async () => {
        const { fake, filed } = await setup({ interactions: `auto` });
        expect(z.string().parse(await fake.callTool(`network_react`, { action: `share`, target: `https://example.com/b` }))).toContain(`written to this sandbox's intentic-network/2 log as entry 0`);
        expect(z.string().parse(await fake.callTool(`network_comment`, { text: `Agreed.`, parentItem: `https://example.com/b` }))).toContain(`filed for the owner's approval`);
        const [item] = [...filed.values()];
        const yes: ApprovedAction = { id: item?.id ?? ``, digest: `0`.repeat(64), summary: ``, details: ``, approvedAt: Date.now(), actionRules: {} };
        expect(await fake.perform(yes)).toMatchObject({ outcome: `refused`, error: `what was approved is not what this draft would write` });
    });
});
