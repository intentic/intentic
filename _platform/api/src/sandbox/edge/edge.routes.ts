import type { PrismaClient } from "@intentic/prisma";
import { Hono } from "hono";
import type { Config } from "../../config.js";
import { ingressServer } from "../../ingress.js";
import { edgeDomainsFor } from "../domain/sandbox-domain.js";
import { edgeCertificateFor } from "./edge-certificate.js";

// What an edge machine fetches presenting the platform token: the certificate of its own zone (edge-certificate.ts) and
// the sandboxes' own domains, each with its certificate (domain/sandbox-domain.ts).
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

    return app;
};
