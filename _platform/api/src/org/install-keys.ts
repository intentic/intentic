import type { Prisma, PrismaClient } from "@intentic/prisma";
import { sha256Hex } from "@intentic/sandbox-contract/tunnel-ids";
import { Hono } from "hono";
import type { Logger } from "pino";
import type { Config } from "../config.js";
import { ingressServer } from "../ingress.js";
import { argvSafeSecret, mintSandbox } from "../sandbox/mint-sandbox.js";
import { mintSetupCodeFor, ReachabilityUnavailable } from "../sandbox/setup-code.js";
import { bearerOf } from "../tokens/api-tokens.js";
import { lockOrganisation } from "./org-policy.js";

/* AN ORGANISATION'S INSTALL STICK (2026-12-26). An admin saves a key file, puts it on an Intentic OS stick, and every
 * computer installed from that stick runs a sandbox of the organisation from its first start: bound, so held to its
 * policy, before anybody opened it. The key makes sandboxes, and gives a computer back the one it had to whoever can name
 * that computer by its serial numbers. It reads nothing else, and stops with the admin who made it. */

const INSTALL_KEY_PREFIX = `iok_`;

// A stick handed around an office is a hundred computers in an afternoon; one that was copied is a loop.
const NEW_PER_WINDOW = 200;
const WINDOW_MS = 60 * 60 * 1000;

/** A new key for `orgId`, whose sandboxes `userId` owns. The raw key is returned once, here. */
export const mintInstallKey = async (tx: Prisma.TransactionClient, orgId: string, userId: string): Promise<string> => {
    const key = `${INSTALL_KEY_PREFIX}${argvSafeSecret(32)}`;
    await tx.orgInstallKey.create({ data: { orgId, userId, digest: sha256Hex(key) } });
    return key;
};

const KEY_COLUMNS = { id: true, orgId: true, userId: true, user: { select: { email: true } } } satisfies Prisma.OrgInstallKeySelect;

// The key as presented, while its maker still administers the organisation: a sandbox's owner has to, to have bound it.
const liveKey = async (tx: Prisma.TransactionClient, presented: string) => {
    const key = await tx.orgInstallKey.findUnique({ where: { digest: sha256Hex(presented) }, select: KEY_COLUMNS });
    if (key === null) {
        return undefined;
    }
    const seat = await tx.orgMember.findUnique({ where: { orgId_email: { orgId: key.orgId, email: key.user.email.toLowerCase() } }, select: { role: true } });
    return seat?.role === `admin` ? key : undefined;
};

const SANDBOX_COLUMNS = {
    id: true,
    name: true,
    token: true,
    setupCode: true,
    setupCodeExpiresAt: true,
    setupPayload: true,
    owner: { select: { email: true } },
} satisfies Prisma.SandboxSelect;

/* The sandbox `computer` runs in the key's organisation: the one it had, or a new one. Under the organisation's row lock,
 * which a revoke, a leaver and an unbind take too, so none of them is passed by a computer that asked a moment earlier. */
const sandboxFor = async (prisma: PrismaClient, config: Config, presented: string, said: { readonly computer: string; readonly name: string }) =>
    prisma.$transaction(async (tx) => {
        const named = await liveKey(tx, presented);
        if (named === undefined) {
            return undefined;
        }
        await lockOrganisation(tx, named.orgId);
        const key = await liveKey(tx, presented);
        if (key === undefined) {
            return undefined;
        }
        const where = { orgId_installComputer: { orgId: key.orgId, installComputer: said.computer } };
        const held = await tx.sandbox.findUnique({ where, select: SANDBOX_COLUMNS });
        const recent =
            held === null ? await tx.sandbox.count({ where: { orgId: key.orgId, installKeyId: key.id, createdAt: { gt: new Date(Date.now() - WINDOW_MS) } } }) : 0;
        if (recent >= NEW_PER_WINDOW) {
            return { key, held: undefined };
        }
        if (held === null) {
            await mintSandbox(tx, config, { name: said.name, ownerId: key.userId, orgId: key.orgId, installComputer: said.computer, installKeyId: key.id });
        }
        await tx.orgInstallKey.update({ where: { id: key.id }, data: { lastUsedAt: new Date() } });
        return { key, held: held ?? (await tx.sandbox.findUniqueOrThrow({ where, select: SANDBOX_COLUMNS })) };
    });

/* `POST /org-computer`, mounted by app.ts at the root: a freshly installed computer asking which sandbox it is to run. It
 * is answered with a setup code, which it redeems as any computer does, and asks again until that worked. */
export const orgComputerHttpRoutes = ({ config, prisma }: { readonly config: Config; readonly prisma: PrismaClient }) => {
    const app = new Hono<{ Variables: { logger: Logger } }>();
    ingressServer(app)(`orgComputer`, async (c, kit) => {
        const said = await kit.body();
        if (said === undefined) {
            return kit.refuse(400, `the body must be {"computer":"<64 hexadecimal digits>","name":"…"}`);
        }
        const found = await sandboxFor(prisma, config, bearerOf(c.req.header(`authorization`)), said);
        if (found === undefined) {
            return kit.refuse(401, `that install key was revoked, or whoever made it no longer administers the organisation`);
        }
        const { key, held: sandbox } = found;
        if (sandbox === undefined) {
            return kit.refuse(429, `this install key brought up ${NEW_PER_WINDOW} sandboxes in the last hour; ask again later`);
        }
        try {
            const minted = await mintSetupCodeFor(prisma, config, sandbox, { ownerEmail: sandbox.owner.email });
            c.get(`logger`).info({ orgId: key.orgId, keyId: key.id, sandboxId: sandbox.id }, `org: a computer was given its sandbox by an install key`);
            return kit.answer({ sandboxId: sandbox.id, name: sandbox.name, setupCode: minted.code, expiresAt: minted.expiresAt });
        } catch (error) {
            if (error instanceof ReachabilityUnavailable) {
                return kit.refuse(503, error.message);
            }
            throw error;
        }
    });
    return app;
};
