import type { ApprovedAction } from "@intentic/extension-api";
import { fakeExtensionApi } from "@intentic/extension-api/testing";
import { AUTHOR_ID, CatalogAnswerSchema, checkCatalogPage, checkEnvelope, checkKeySet, IndexPageSchema, KeysAnswerSchema, keyIdOf } from "@intentic/network-protocol";
import { ApprovalSummarySchema } from "@intentic/sandbox-contract/schemas/approvals";
import { z } from "zod";
import { manifest } from "../manifest.js";
import * as server from "../server/server.js";
import { suiteVerify } from "./suite-verify.js";

/* THE NODE AS THE BACKEND SERVES IT, on the real activation against a fake daemon: its doors answer under v4/ (the v2
   ones are gone), its tools are listed beside the feed's, a reaction filed by the agent waits in the approvals queue,
   and the person's yes publishes it as an envelope the sandbox's own s2s/2 key signed, which a far reader verifies
   against the key set the node serves, under the author id its catalog is signed by. */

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

describe(`the intentic-network/4 node in the backend`, () => {
    it(`serves its doors and tools, and publishes a reaction only on a yes`, async () => {
        const { fake, filed } = await setup();
        // The v2 doors are no longer declared: the daemon's door answers 404 before the backend hears of them.
        expect(manifest.contributes?.publicRoutes?.some((route) => route.path.startsWith(`v2/`))).toBe(false);
        const names = (await fake.tools()).map((tool) => tool.name);
        expect(names).toEqual(expect.arrayContaining([`network_search`, `network_publish`, `network_react`, `network_comment`, `network_thread`]));

        // The catalog names this sandbox's author: the id its inception derives, the inception bringing in its s2s/2 key.
        const signer = keyIdOf(z.object({ hsig: z.string() }).parse(fake.identity.document().keys).hsig) ?? ``;
        const page = CatalogAnswerSchema.parse(await (await fake.publicRoute(`v4/catalog`)).json()).page;
        const author = page.catalog.holder;
        expect(author).toMatch(AUTHOR_ID);
        expect(page.catalog).toMatchObject({ roles: [`registry`] });
        const keys = KeysAnswerSchema.parse(await (await fake.publicRoute(`v4/keys?author=${author}`)).json());
        const set = checkKeySet(author, keys.statements, suiteVerify);
        if (!set.ok) {
            throw new Error(set.reason);
        }
        expect(set.value.state.keys.has(signer)).toBe(true);
        expect(checkCatalogPage(page, set.value.state, suiteVerify).ok).toBe(true);

        const target = `https://example.com/a-post`;
        const answer = z.string().parse(await fake.callTool(`network_react`, { action: `like`, target }));
        expect(answer).toContain(`filed for the owner's approval`);
        const [item] = [...filed.values()];
        if (item?.kind !== `action` || item.performer === undefined) {
            throw new Error(`the reaction was not filed as a performer action`);
        }
        expect(item).toMatchObject({ status: `proposed`, cosign: `offered`, performer: { extension: `intentic.network` } });
        expect(await (await fake.publicRoute(`v4/index/counts?target=${encodeURIComponent(target)}`)).json()).toEqual({ target, counts: {} });

        const yes: ApprovedAction = { id: item.id, digest: item.performer.digest, summary: ``, details: ``, approvedAt: Date.now(), actionRules: {} };
        expect(await fake.perform(yes)).toMatchObject({ outcome: `done`, result: expect.stringMatching(/^envelope [0-9a-f]{64}$/u) });
        expect(await (await fake.publicRoute(`v4/index/counts?target=${encodeURIComponent(target)}`)).json()).toEqual({ target, counts: { "LikeAction.object": 1 } });
        const refs = IndexPageSchema.parse(await (await fake.publicRoute(`v4/index/refs?target=${encodeURIComponent(target)}`)).json());
        const [like] = refs.items;
        expect(like?.head).toMatchObject({ v: 4, author, signer, n: 1 });
        expect(like === undefined ? false : checkEnvelope(like, set.value.state, suiteVerify).ok).toBe(true);
        // The v1 log is untouched.
        expect((await fake.publicRoute(`log/checkpoint`)).status).toBe(404);
    });

    it(`lets reactions through by themselves when the owner says so, and refuses an altered approval`, async () => {
        const { fake, filed } = await setup({ interactions: `auto` });
        expect(z.string().parse(await fake.callTool(`network_react`, { action: `share`, target: `https://example.com/b` }))).toContain(`published as this sandbox's intentic-network/4 author`);
        expect(z.string().parse(await fake.callTool(`network_comment`, { text: `Agreed.`, parentItem: `https://example.com/b` }))).toContain(`filed for the owner's approval`);
        const [item] = [...filed.values()];
        const yes: ApprovedAction = { id: item?.id ?? ``, digest: `0`.repeat(64), summary: ``, details: ``, approvedAt: Date.now(), actionRules: {} };
        expect(await fake.perform(yes)).toMatchObject({ outcome: `refused`, error: `what was approved is not what this draft would write` });
    });
});
