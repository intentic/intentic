import { apiContract } from "@intentic/api-contract";
import type { PrismaClient } from "@intentic/prisma";
import { Prisma } from "@intentic/prisma";
import { implement, ORPCError } from "@orpc/server";
import { Hono } from "hono";
import type { Config } from "../../config.js";
import type { OrpcContext } from "../../context.js";
import { requireOwnedSandbox } from "../../guards.js";
import { ingressServer } from "../../ingress.js";
import { activeHostOf } from "../active/active-host.js";
import { provesReportKey } from "../host-report.js";
import { edgesNow } from "../silence/edge-watch.js";
import { heardSecond, isHere, isTaking, isWorthWriting, pressLives, secondHostOf, spokeLately } from "./second-host.js";

/* TAKING OVER ON A SECOND COMPUTER (2026-12-31), the platform's half: it knows which computer is named from that
 * computer's own asks, carries its owner's press to it, and nothing more. What takes over is `ic` there, which restores
 * the newest backup and leaves the takeover its daemon announces (active-host.ts), so the copy lost with the first
 * computer finds itself on standby whenever it comes back. */

// Whether an edge holds the sandbox's tunnel now. Undefined while no edge was heard lately.
const isHeld = async (prisma: PrismaClient, tunnelId: string): Promise<boolean | undefined> => (await edgesNow(prisma, new Date()))?.held.has(tunnelId);

export const secondHttpRoutes = ({ config, prisma }: { readonly config: Config; readonly prisma: PrismaClient }): Hono => {
    const app = new Hono();
    const ingress = ingressServer(app);

    // An ask whose key does not match is passed over without a word, like a wakes ask's.
    ingress(`hostSecond`, async (_c, kit) => {
        const body = await kit.body();
        if (body === undefined) {
            return kit.refuse(400, `malformed ask of a second computer`);
        }
        const askOf = new Map(body.asks.map((ask) => [ask.sandbox, ask]));
        const rows = await prisma.sandbox.findMany({
            where: { tunnelId: { in: [...askOf.keys()] }, removedAt: null, hosted: null },
            select: { id: true, tunnelId: true, token: true, activeHost: true, secondHost: true, secondDroppedAt: true, takeOverAskedAt: true, lastSeenAt: true },
        });
        const take: string[] = [];
        const forget: string[] = [];
        const held: string[] = [];
        const now = Date.now();
        for (const row of rows) {
            const one = askOf.get(row.tunnelId);
            if (one === undefined || !provesReportKey(config, row.token, one.key)) {
                continue;
            }
            const named = secondHostOf(row.secondHost);
            const next = heardSecond({ second: named, droppedAt: row.secondDroppedAt, active: activeHostOf(row.activeHost) ?? undefined }, body, one, now);
            if (next === `forget`) {
                forget.push(row.tunnelId);
                continue;
            }
            if (isWorthWriting(named, next)) {
                await prisma.sandbox.update({ where: { id: row.id }, data: { secondHost: next } });
            }
            const reached = (await isHeld(prisma, row.tunnelId)) === true;
            const spoke = spokeLately(row.lastSeenAt, now);
            if (reached || spoke) {
                held.push(row.tunnelId);
            }
            // A press that comes too soon after its last word waits for the next ask.
            if (row.takeOverAskedAt === null || (spoke && !reached)) {
                continue;
            }
            // Handed out once, pinned to the press that was read. One the first computer answered meanwhile is dropped: two
            // copies of a sandbox that works is what nobody pressed for.
            const cleared = await prisma.sandbox.updateMany({ where: { id: row.id, takeOverAskedAt: row.takeOverAskedAt }, data: { takeOverAskedAt: null } });
            if (cleared.count > 0 && pressLives(row.takeOverAskedAt, now) && !reached) {
                take.push(row.tunnelId);
            }
        }
        return kit.answer({ take, forget, held });
    });

    return app;
};

const os = implement(apiContract).$context<OrpcContext>();
const refuse = (message: string): never => {
    throw new ORPCError(`CONFLICT`, { message });
};

export const secondRoutes = {
    takeOver: os.sandbox.takeOver.handler(async ({ context, input }) => {
        const sandbox = await requireOwnedSandbox(context, input.sandboxId);
        const second = secondHostOf(sandbox.secondHost);
        if (second === undefined) {
            return refuse(`No second computer is named for this sandbox.`);
        }
        if (await isHeld(context.prisma, sandbox.tunnelId)) {
            return refuse(`This sandbox can be reached, so there is nothing to take over. Move it instead.`);
        }
        if (isTaking(second, Date.now())) {
            return refuse(`${second.host} is already taking this sandbox over.`);
        }
        if (!isHere(second, Date.now())) {
            return refuse(`${second.host} has not been heard from lately. Switch it on, or run "ic sandbox take-over" there.`);
        }
        if (second.backupAt === undefined) {
            return refuse(second.problem ?? `${second.host} has no backup of this sandbox that it can restore.`);
        }
        await context.prisma.sandbox.update({ where: { id: sandbox.id }, data: { takeOverAskedAt: new Date() } });
        context.logger.info({ sandboxId: sandbox.id, second: second.host }, `take over: the owner pressed`);
        return { ok: true } as const;
    }),
    dropSecond: os.sandbox.dropSecond.handler(async ({ context, input }) => {
        const sandbox = await requireOwnedSandbox(context, input.sandboxId);
        await context.prisma.sandbox.update({
            where: { id: sandbox.id },
            data: { secondHost: Prisma.DbNull, secondDroppedAt: new Date(), takeOverAskedAt: null },
        });
        return { ok: true } as const;
    }),
};
