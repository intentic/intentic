import type { PrismaClient } from "@intentic/prisma";
import { sha256Hex } from "@intentic/sandbox-contract/tunnel-ids";
import { Hono } from "hono";
import type { Logger } from "pino";
import type { Config } from "../config.js";
import { type IngressHandler, ingressServer, withToken } from "../ingress.js";
import type { WakeSignals, WakeWaitEnd } from "../sandbox/local-wake/wake-signals.js";
import { mailAdmins, recordAsk } from "./org-asks.js";
import { orgPolicyForToken, orgSignal } from "./org-policy.js";

/* THE TWO ROUTES A SANDBOX'S DAEMON HAS WITH ITS ORGANISATION, over its connect token, the same door as announce.
 *
 * `POST /sandbox/org-policy`: which policy it is held to. A personal sandbox is answered `{ policy: null }`, which is
 * also how one an admin released learns it. (2026-12-26) An ask naming `waitMs` is held while the answer is still the one
 * the daemon has, and answered the moment anything in the organisation moves: an admin's yes used to take up to five
 * minutes to arrive. A lost signal costs one hold, since every ask reads the database first.
 *
 * `POST /sandbox/org-ask`: something its people or its agent ask the admins for, or take back. */

// Under the idle timeouts of the proxies between a sandbox and here, as a held wake ask is (sandbox/host-report.ts).
const HOLD_MAX_MS = 25_000;
const HOLD_IDLE_MARGIN_S = 10;

interface OrgEnv {
    readonly Bindings: { readonly timeout?: (request: Request, seconds: number) => void } | undefined;
    readonly Variables: { logger: Logger };
}

interface Deps {
    readonly prisma: PrismaClient;
    readonly config: Config;
    readonly wakeSignals: WakeSignals;
}

const orgPolicy = ({ prisma, wakeSignals }: Deps): IngressHandler<OrgEnv, `orgPolicy`> =>
    withToken(async (c, kit, token) => {
        const body = await kit.body();
        const digest = sha256Hex(token);
        const read = () => orgPolicyForToken(prisma, digest, body?.applied, body?.joined);
        const deadline = Date.now() + Math.min(body?.waitMs ?? 0, HOLD_MAX_MS);
        let answer = await read();
        const orgId = answer?.policy?.orgId;
        if (orgId !== undefined && body?.tag === answer?.tag && deadline > Date.now()) {
            c.env?.timeout?.(c.req.raw, Math.ceil(HOLD_MAX_MS / 1000) + HOLD_IDLE_MARGIN_S);
            let ended: WakeWaitEnd = `signal`;
            while (ended === `signal` && answer?.tag === body?.tag) {
                // Each pass listens, then reads: what moved before it listened is in the read, what moves after is heard.
                const pass = new AbortController();
                const wait = wakeSignals.wait([orgSignal(orgId)], deadline - Date.now(), AbortSignal.any([c.req.raw.signal, pass.signal]));
                answer = await read();
                if (answer?.tag !== body?.tag) {
                    pass.abort();
                }
                ended = await wait;
            }
        }
        return answer === undefined ? kit.refuse(404, `unknown sandbox`) : kit.answer(answer);
    });

const orgAsk = ({ prisma, config, wakeSignals }: Deps): IngressHandler<OrgEnv, `orgAsk`> =>
    withToken(async (c, kit, token) => {
        const body = await kit.body();
        if (body === undefined) {
            return kit.refuse(400, `malformed ask`);
        }
        const sandbox = await prisma.sandbox.findUnique({ where: { tokenDigest: sha256Hex(token) }, select: { id: true, orgId: true } });
        if (sandbox === null) {
            return kit.refuse(404, `unknown sandbox`);
        }
        const { outcome, fresh } = await recordAsk(prisma, sandbox, body);
        if (outcome === `personal` || sandbox.orgId === null) {
            return kit.refuse(409, `this sandbox belongs to no organisation`);
        }
        if (outcome === `too-many`) {
            return kit.refuse(429, `too many requests already wait for an answer`);
        }
        await wakeSignals.notify(orgSignal(sandbox.orgId));
        if (fresh) {
            const logger = c.get(`logger`);
            // The ask stands and shows on the console whether or not a mail goes.
            void mailAdmins({ prisma, config, logger }, sandbox.orgId, new Date()).catch((error: Error) => logger.warn({ err: error }, `org asks: the admins were not mailed`));
        }
        return kit.answer({ ok: true });
    });

export const orgPolicyHttpRoutes = (deps: Deps) => {
    const app = new Hono<OrgEnv>();
    const ingress = ingressServer(app);
    ingress(`orgPolicy`, orgPolicy(deps));
    ingress(`orgAsk`, orgAsk(deps));
    return app;
};
