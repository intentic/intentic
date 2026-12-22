import { Prisma, type PrismaClient } from "@intentic/prisma";
import { sha256Hex } from "@intentic/sandbox-contract/tunnel-ids";
import type { Logger } from "pino";
import type { Config } from "../../config.js";
import { encryptSecret } from "../../crypto.js";
import { RECOVERY_WINDOW_MS } from "../../durations.js";
import { connectTokenIdentity, mintConnectToken } from "../mint-sandbox.js";
import { appExists, deleteApp } from "./fly/fly.js";
import { withHostedAppLock } from "./hosted-app-lock.js";
import { dropHostedMachine } from "./hosted-usage.js";

export class HostedProvisionCancelled extends Error {
    constructor() {
        super(`hosted setup was cancelled`);
    }
}

export class HostedAlreadyProvisioned extends Error {}

// Identity rotation revokes both a provision in flight and the old daemon's announcements.
export const assertHostedIdentity = async (prisma: Prisma.TransactionClient, sandboxId: string, connectToken: string): Promise<void> => {
    const sandbox = await prisma.sandbox.findUnique({ where: { id: sandboxId }, select: { tokenDigest: true } });
    if (sandbox?.tokenDigest !== sha256Hex(connectToken)) {
        throw new HostedProvisionCancelled();
    }
};

// Release and the final machine handoff must agree on one sandbox identity atomically.
export const lockHostedSandbox = async (tx: Prisma.TransactionClient, sandboxId: string): Promise<void> => {
    await tx.$queryRaw`SELECT id FROM sandbox WHERE id = ${sandboxId} FOR UPDATE`;
};

export const cleanupApp = async (prisma: PrismaClient, config: Config, appName: string): Promise<void> => {
    // A committed handoff may outlive a lost transaction response.
    if ((await prisma.hostedCleanup.findUnique({ where: { appName } })) === null) {
        return;
    }
    await deleteApp(config.hosted.flyApiToken, appName);
    if (await appExists(config.hosted.flyApiToken, appName)) {
        throw new Error(`hosted app deletion is still pending`);
    }
    await prisma.hostedPoolMachine.deleteMany({ where: { appName, state: `claimed` } });
    await prisma.hostedCleanup.deleteMany({ where: { appName } });
};

// A cleanup record exists before any provider write and disappears only with a committed handoff or confirmed deletion.
export const withHostedApp = async <T>(
    prisma: PrismaClient,
    config: Config,
    logger: Logger,
    args: { sandboxId: string; connectToken: string },
    appName: string,
    work: () => Promise<T>,
): Promise<T> => {
    const result = await withHostedAppLock(config, appName, true, async () => {
        const existing = await prisma.hostedMachine.findUnique({ where: { appName } });
        if (existing !== null) {
            if (existing.sandboxId === args.sandboxId) {
                throw new HostedAlreadyProvisioned(`this sandbox already has a machine`);
            }
            throw new Error(`this app belongs to another sandbox`);
        }
        await prisma.hostedCleanup.create({ data: { appName } });
        try {
            await assertHostedIdentity(prisma, args.sandboxId, args.connectToken);
            return { value: await work() };
        } catch (error) {
            await cleanupApp(prisma, config, appName).catch((cleanupError: unknown) =>
                logger.error({ err: cleanupError, app: appName }, `hosted cleanup failed; durable retry pending`),
            );
            throw error;
        }
    });
    if (result === undefined) {
        throw new HostedProvisionCancelled();
    }
    return result.value;
};

export const releaseHosted = async (prisma: PrismaClient, config: Config, sandboxId: string): Promise<void> => {
    await prisma.$transaction(async (tx) => {
        await lockHostedSandbox(tx, sandboxId);
        const sandbox = await tx.sandbox.findUniqueOrThrow({ where: { id: sandboxId }, include: { hosted: true } });
        if (sandbox.hosted !== null) {
            // Dated a week out: releasing a machine also destroys the volume under it, and that disk is the one
            // thing here nobody can rebuild.
            const deleteAfter = new Date(Date.now() + RECOVERY_WINDOW_MS);
            await tx.hostedCleanup.upsert({
                where: { appName: sandbox.hosted.appName },
                create: { appName: sandbox.hosted.appName, deleteAfter },
                update: { deleteAfter },
            });
            await dropHostedMachine(tx, { ...sandbox.hosted, ownerId: sandbox.ownerId });
        }
        const token = mintConnectToken();
        await tx.sandbox.update({
            where: { id: sandboxId },
            data: {
                token: encryptSecret(config, token),
                ...connectTokenIdentity(token),
                daemonUrl: null,
                lastSeenAt: null,
                setupCode: null,
                setupCodeExpiresAt: null,
                setupCodeClaimedAt: null,
                setupClaimedBy: Prisma.DbNull,
                setupPayload: Prisma.DbNull,
                setupReport: Prisma.DbNull,
                bootReport: Prisma.DbNull,
                announceRefusal: Prisma.DbNull,
                // The report key is derived from the token rotated above, and the report described the old machine.
                fixCode: null,
                fixCodeExpiresAt: null,
                hostReport: Prisma.DbNull,
                // The copies that announced on the old token are not this sandbox's any more (announce-copies.ts).
                seenInstances: Prisma.DbNull,
                duplicateSince: null,
            },
        });
    });
};

/* AN ERASED ACCOUNT'S APPS, DUE NOW (account-erase.ts). Written in the erase's own transaction, so the teardown is on
 * record before the cascade takes every row that named these apps; a release's week-long hold is pulled forward too,
 * since the owner who could have taken the release back is the one being erased. */
export const queueHostedTeardown = async (tx: Prisma.TransactionClient, appNames: Iterable<string>, now: Date): Promise<void> => {
    for (const appName of new Set(appNames)) {
        // one small write per app inside one transaction
        await tx.hostedCleanup.upsert({ where: { appName }, create: { appName, deleteAfter: now }, update: { deleteAfter: now } });
    }
};

/* Destroys queued apps now, one at a time. Best-effort: an app an active provision holds is skipped (it cleans up its
 * own on the way out), and one Fly refuses keeps its row for the next pass. Answers the apps confirmed gone. */
export const destroyQueuedApps = async (prisma: PrismaClient, config: Config, logger: Logger, appNames: Iterable<string>): Promise<string[]> => {
    const destroyed: string[] = [];
    if (config.hosted.flyApiToken === ``) {
        return destroyed;
    }
    for (const appName of appNames) {
        // provider teardowns are sequential and skip active provisions
        const done = await withHostedAppLock(config, appName, false, async () => {
            await cleanupApp(prisma, config, appName);
            return true;
        }).catch((error: unknown) => {
            logger.error({ err: error, app: appName }, `hosted cleanup failed; durable retry pending`);
            return false;
        });
        if (done === true) {
            destroyed.push(appName);
        }
    }
    return destroyed;
};

// Every minute (startHostedCleanup), on every replica, and never under the orphan reaper's caps: a row here is a
// teardown somebody asked for, not a guess about litter.
export const reconcileHostedCleanup = async (prisma: PrismaClient, config: Config, logger: Logger): Promise<void> => {
    // `deleteAfter` is the row's own hold: a failed provision's litter is due immediately, a released machine's
    // app is due once its volume has outlived the machine by the grace period.
    const pending = await prisma.hostedCleanup.findMany({ where: { deleteAfter: { lte: new Date() } }, orderBy: { createdAt: `asc` } });
    await destroyQueuedApps(
        prisma,
        config,
        logger,
        pending.map((row) => row.appName),
    );
};

// One pass at a time in this process. With Fly slow a pass outlasts its minute, and the ticks behind it each went
// through the queue as well: a database connection per app (hosted-app-lock.ts) and a second teardown beside the first.
let cleaning = false;
let askedAgain = false;

// A pass now, or one more once the running one ends, since what was just queued is not in the list it read.
export const kickHostedCleanup = (prisma: PrismaClient, config: Config, logger: Logger): void => {
    if (config.hosted.flyApiToken === ``) {
        return;
    }
    askedAgain = true;
    if (cleaning) {
        return;
    }
    const drain = async (): Promise<void> => {
        cleaning = true;
        while (askedAgain) {
            askedAgain = false;
            await reconcileHostedCleanup(prisma, config, logger).catch((error: unknown) =>
                logger.error({ err: error }, `hosted cleanup sweep failed`),
            );
        }
        cleaning = false;
    };
    void drain();
};

export const startHostedCleanup = (prisma: PrismaClient, config: Config, logger: Logger): void => {
    kickHostedCleanup(prisma, config, logger);
    setInterval(() => kickHostedCleanup(prisma, config, logger), 60_000);
};
