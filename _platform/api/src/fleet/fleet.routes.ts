import { errorMessage } from "@intentic/base/errors";
import type { PrismaClient } from "@intentic/prisma";
import type { IngressRouteName } from "@intentic/api-contract";
import { type Context, Hono } from "hono";
import type { Logger } from "pino";
import type { Config } from "../config.js";
import { type IngressHandler, type IngressKit, ingressServer } from "../ingress.js";
import { mintSandbox } from "../sandbox/mint-sandbox.js";
import { SandboxHeldByOrganisation, trashSandbox } from "../sandbox/sandbox-trash.js";
import { mintSetupCodeFor, ReachabilityUnavailable } from "../sandbox/setup-code.js";
import { bearerOf, verifyApiToken, type VerifiedToken } from "../tokens/api-tokens.js";

// THE PROVISIONING DOOR: what an agent inside one sandbox may do to the account that owns it. Authenticated by an
// account-scoped API token rather than a session, which is the whole point — every other account-level route needs a
// browser, and that is why an agent that needed a new sandbox could only ever ask a person to go and fetch a code.
//
// Four calls and no more. It creates rows and claims, and takes a row back to the trash; it never creates or deletes
// MACHINES. Hosted provisioning stays behind a session on purpose: that lane spends plan slots and real minutes, and a
// credential that lives in a container is the wrong thing to put in front of it. The daemon raises the owner's card
// before it calls either of the two that change anything.

// A session is a person clicking; a token is a loop. The browser's own create is deliberately unlimited, and this is
// not: a runaway agent, or a stolen token, buys an hour of rows rather than a database full of them.
const PROVISION_WINDOW_MS = 60 * 60 * 1000;
const PROVISION_PER_WINDOW = 10;

type FleetEnv = { Variables: { logger: Logger } };

export const fleetHttpRoutes = ({ config, prisma }: { readonly config: Config; readonly prisma: PrismaClient }) => {
    const app = new Hono<FleetEnv>();
    const ingress = ingressServer(app, `/fleet`);

    // 401 rather than 404: unlike a sandbox's connect token, the holder here knows it is presenting a credential and the
    // useful answer is "that one does not work", which is what sends them to the Tokens page.
    const forCaller =
        <K extends IngressRouteName>(
            handler: (c: Context<FleetEnv>, kit: IngressKit<K>, caller: VerifiedToken) => Response | Promise<Response>,
        ): IngressHandler<FleetEnv, K> =>
        async (c, kit) => {
            const caller = await verifyApiToken(prisma, bearerOf(c.req.header(`authorization`)), `provision`);
            return caller === undefined ? kit.refuse(401, `that provisioning token was revoked or never existed`) : await handler(c, kit, caller);
        };

    /* Whether the token still names an account. The probe behind the `fleet` capability's status row. */
    ingress(
        `fleetWhoami`,
        forCaller((_c, kit, caller) => kit.answer({ email: caller.email, label: caller.label })),
    );

    /* The account's sandboxes, addressing only: what an agent needs to say what exists and what has never come up. */
    ingress(
        `fleetSandboxes`,
        forCaller(async (_c, kit, caller) => {
            const rows = await prisma.sandbox.findMany({
                where: { ownerId: caller.userId, removedAt: null },
                select: { id: true, name: true, daemonUrl: true, lastSeenAt: true },
                orderBy: { createdAt: `asc` },
            });
            return kit.answer({
                sandboxes: rows.map((row) => ({
                    id: row.id,
                    name: row.name,
                    ...(row.daemonUrl === null ? {} : { url: row.daemonUrl }),
                    ...(row.lastSeenAt === null ? {} : { lastSeenAt: row.lastSeenAt.toISOString() }),
                })),
            });
        }),
    );

    /*
     * One sandbox's row and the claim that brings it up. The claim is spent by `ic sandbox connect` on a machine the
     * owner has connected, once, within the half hour the code lives — the same claim, byte for byte, that the setup
     * wizard mints, because both doors mint through sandbox/setup-code.ts.
     */
    ingress(
        `fleetProvision`,
        forCaller(async (c, kit, caller) => {
            const parsed = await kit.body();
            if (parsed === undefined) {
                return kit.refuse(400, `the provision body must be {"name":"…"} with an optional "definition" of TOML`);
            }
            const since = new Date(Date.now() - PROVISION_WINDOW_MS);
            const recent = await prisma.sandbox.count({ where: { ownerId: caller.userId, createdAt: { gt: since } } });
            if (recent >= PROVISION_PER_WINDOW) {
                return kit.refuse(429, `this account has created ${recent} sandboxes in the last hour; provisioning is paused until that window passes`);
            }
            const { sandbox } = await mintSandbox(prisma, config, { name: parsed.name, ownerId: caller.userId });
            try {
                // The body carries TOML; the seed is base64, the encoding the daemon decodes and the hands-off seed uses.
                const { definition } = parsed;
                const definitionSeed = definition === undefined ? undefined : Buffer.from(definition, `utf8`).toString(`base64`);
                const minted = await mintSetupCodeFor(prisma, config, sandbox, { ownerEmail: caller.email, definitionSeed });
                return kit.answer({ sandboxId: sandbox.id, name: sandbox.name, hostname: minted.hostname, setupCode: minted.code, expiresAt: minted.expiresAt });
            } catch (error) {
                // The row exists and cannot be claimed, which is worse than never having made it: take it back out rather
                // than leaving an unreachable name in the owner's switcher.
                await prisma.sandbox
                    .delete({ where: { id: sandbox.id } })
                    .catch((deleteError: unknown) =>
                        c.get(`logger`).error({ err: deleteError, sandboxId: sandbox.id }, `fleet provision: an unclaimable sandbox could not be taken back out`),
                    );
                if (error instanceof ReachabilityUnavailable) {
                    return kit.refuse(503, error.message);
                }
                c.get(`logger`).warn({ err: error, ownerId: caller.userId }, `fleet provision failed`);
                return kit.refuse(502, errorMessage(error));
            }
        }),
    );

    /*
     * One of the account's own-machine sandboxes to the trash, as the app's delete sends it: its name and address go, and
     * the owner restores it from Recently deleted within the recovery window. A hosted one is refused, as creating one
     * is: that machine is a plan's, removed by a person in the app. A container still running it on a machine is the
     * daemon's to remove there first; this is for the row alone, a sandbox that never came up included.
     */
    ingress(
        `fleetRemove`,
        forCaller(async (c, kit, caller) => {
            const parsed = await kit.body();
            if (parsed === undefined) {
                return kit.refuse(400, `the remove body must be {"sandboxId":"…"}, an id the sandbox list names`);
            }
            const sandbox = await prisma.sandbox.findFirst({
                where: { id: parsed.sandboxId, ownerId: caller.userId, removedAt: null },
                select: { id: true, name: true, hosted: { select: { appName: true } } },
            });
            if (sandbox === null) {
                return kit.refuse(404, `this account has no sandbox ${parsed.sandboxId}`);
            }
            if (sandbox.hosted !== null) {
                return kit.refuse(403, `"${sandbox.name}" is a hosted sandbox: only a person removes one, in the app`);
            }
            try {
                const { purgeAfter } = await trashSandbox(prisma, config, c.get(`logger`), sandbox.id);
                c.get(`logger`).info({ sandboxId: sandbox.id, ownerId: caller.userId }, `fleet: a sandbox was moved to the trash`);
                return kit.answer({ name: sandbox.name, recoverableUntil: purgeAfter.toISOString() });
            } catch (error) {
                if (error instanceof SandboxHeldByOrganisation) {
                    return kit.refuse(403, error.message);
                }
                throw error;
            }
        }),
    );

    /*
     * The presented token, revoked by itself (2026-11-11): what a sandbox calls when the fleet card holding a token the
     * editor minted for it is removed, or that token replaced, so a card taken away takes its access with it whoever
     * removed it (the owner in the app, or an approved ask in chat). Only ever the caller's own token: a token still
     * cannot touch another one, or mint one, so this needs no session.
     */
    ingress(
        `fleetRelease`,
        forCaller(async (c, kit, caller) => {
            const { count } = await prisma.apiToken.updateMany({ where: { id: caller.id, revokedAt: null }, data: { revokedAt: new Date() } });
            c.get(`logger`).info({ tokenId: caller.id, ownerId: caller.userId }, `fleet: a provisioning token was released by the sandbox holding it`);
            return kit.answer({ revoked: count > 0 });
        }),
    );

    return app;
};
