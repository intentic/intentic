import type { PrismaClient } from "@intentic/prisma";
import type { Config } from "../../config.js";
import { testIngressConfig } from "../../testing.js";
import { edgeHttpRoutes } from "./edge.routes.js";

// What an edge machine is answered over HTTP; what each answer holds is tested beside the code that makes it.

const config = {
    secrets: { key: `` },
    intenticCloudflare: { apiToken: `cf`, zone: `test-platform.test` },
    ingress: { ...testIngressConfig, platformToken: `edge-token`, acmeDirectory: `https://ca.test/directory` },
} as unknown as Config;

const issued = {
    domain: `dev.acme.test`,
    sandbox: { tunnelId: `abcdef012345` },
    certificate: `the chain`,
    privateKey: `the key`,
    issuedAt: new Date(0),
};
const prisma = {
    sandboxDomain: { findMany: async () => [issued], aggregate: async () => ({ _count: { sandboxId: 1 }, _max: { issuedAt: issued.issuedAt } }) },
} as unknown as PrismaClient;

const ask = (headers: Record<string, string>) => edgeHttpRoutes({ config, prisma }).request(`/api/ingress/domains`, { headers });

describe(`GET /api/ingress/domains`, () => {
    it(`hands an edge the domains once, and nothing again until they change`, async () => {
        const first = await ask({ authorization: `Bearer edge-token` });
        expect(first.status).toBe(200);
        expect(first.headers.get(`cache-control`)).toBe(`no-store`);
        expect(await first.json()).toMatchObject({ domains: [{ domain: `dev.acme.test`, certificate: `the chain`, privateKey: `the key` }] });
        const again = await ask({ authorization: `Bearer edge-token`, "if-none-match": first.headers.get(`etag`)! });
        expect(again.status).toBe(304);
        expect(await again.text()).toBe(``);
    });

    it(`tells nobody without the platform token`, async () => {
        expect((await ask({})).status).toBe(401);
        expect((await ask({ authorization: `Bearer another` })).status).toBe(401);
    });
});
