import type { PrismaClient } from "@intentic/prisma";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import type { Config } from "../../config.js";
import { ingressServer } from "../../ingress.js";
import { edgeDomainsFor } from "../domain/sandbox-domain.js";
import { hearEdge } from "../silence/edge-watch.js";
import { edgeCertificateFor, presentsPlatformToken } from "./edge-certificate.js";

// What an edge machine fetches presenting the platform token: the certificate of its own zone (edge-certificate.ts) and
// the sandboxes' own domains, each with its certificate (domain/sandbox-domain.ts). And what it says of itself each minute:
// the sandboxes whose tunnel it holds, which is how the platform sees one go silent (silence/).
export const edgeHttpRoutes = ({ config, prisma }: { readonly config: Config; readonly prisma: PrismaClient }): Hono => {
    const app = new Hono();
    const ingress = ingressServer(app);

    ingress(`edgeCertificate`, async (c, kit) => {
        const answer = await edgeCertificateFor(prisma, config, c.req.header(`authorization`));
        c.header(`cache-control`, `no-store`);
        return answer.status === 200 ? kit.answer(answer.body) : kit.refuse(answer.status, answer.error);
    });

    // An edge asks every half minute, and most answers are that nothing changed.
    ingress(`edgeDomains`, async (c, kit) => {
        const answer = await edgeDomainsFor(prisma, config, c.req.header(`authorization`), c.req.header(`if-none-match`));
        c.header(`cache-control`, `no-store`);
        if (`error` in answer) {
            return kit.refuse(answer.status, answer.error);
        }
        c.header(`etag`, answer.version);
        return answer.status === 304 ? c.body(null, 304) : kit.answer(answer.body);
    });

    ingress(
        `edgeTunnels`,
        async (c, kit) => {
            if (!presentsPlatformToken(config, c.req.header(`authorization`))) {
                return kit.refuse(401, `an edge presents the platform token`);
            }
            const word = await kit.body();
            if (word === undefined) {
                return kit.refuse(400, `malformed word of what an edge holds`);
            }
            await hearEdge(prisma, word);
            return kit.answer({ ok: true });
        },
        // A hundred thousand sandboxes' ids and room to spare.
        bodyLimit({ maxSize: 4 * 1024 * 1024 }),
    );

    return app;
};
