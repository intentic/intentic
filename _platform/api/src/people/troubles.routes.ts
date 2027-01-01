import type { PrismaClient } from "@intentic/prisma";
import { sha256Hex } from "@intentic/sandbox-contract/tunnel-ids";
import { Hono } from "hono";
import type { Logger } from "pino";
import { ingressServer, withToken } from "../ingress.js";
import { type HeldTrouble, keepTroubles } from "./troubles.js";

/* WHAT WENT WRONG IN A SANDBOX, KEPT (`POST /sandbox/troubles`, 2027-01-01; api-contract trouble-schemas.ts). Filed under
 * the sandbox's owner as it is now; what the people who run the platform are told of it is troubles.ts. */

type TroubleEnv = { Variables: { logger: Logger } };

// The rows one sandbox may hold. Each is a different problem, and a year of them is a handful: past this it is a daemon
// gone wrong, or somebody's own program holding its token.
const ROWS_PER_SANDBOX = 500;

export const troubleHttpRoutes = (prisma: PrismaClient) => {
    const app = new Hono<TroubleEnv>();
    ingressServer(app)(
        `sandboxTroubles`,
        withToken(async (c, kit, token) => {
            const sandbox = await prisma.sandbox.findUnique({ where: { tokenDigest: sha256Hex(token) }, select: { id: true, ownerId: true } });
            if (sandbox === null) {
                return kit.refuse(404, `unknown sandbox`);
            }
            const body = await kit.body();
            if (body === undefined) {
                return kit.refuse(400, `a trouble is a kind and a code, counted and dated, with nothing a person wrote`);
            }
            if ((await prisma.trouble.count({ where: { sandboxId: sandbox.id } })) > ROWS_PER_SANDBOX) {
                c.get(`logger`).warn({ sandboxId: sandbox.id }, `troubles: a sandbox reports more problems than it may hold; not kept`);
                return kit.refuse(400, `this sandbox reported more problems than are kept of one`);
            }
            const now = Date.now();
            // A daemon whose clock runs ahead dates nothing in the future, where it would stand for good.
            const moment = (at: number): Date => new Date(Math.min(at, now));
            const held = body.troubles.map(
                ({ firstAt, lastAt, pastAt, ...trouble }): HeldTrouble => ({
                    ...trouble,
                    firstAt: moment(firstAt),
                    lastAt: moment(lastAt),
                    pastAt: pastAt === undefined ? null : moment(pastAt),
                }),
            );
            await keepTroubles(prisma, sandbox, held);
            return kit.answer({ ok: true });
        }),
    );
    return app;
};
