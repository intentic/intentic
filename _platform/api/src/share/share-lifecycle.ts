import type { Prisma, PrismaClient, SharePurge } from "@intentic/prisma";
import type { Logger } from "pino";
import { DAY_MS } from "../durations.js";
import type { Config } from "../config.js";
import { type ShareStore, sharePrefixOf, shareStoreOf, shareStoreRefusal } from "./share-store.js";

/* HOW A SHARED LINK'S BYTES GO. A share that ends (its owner removed it, or it expired) keeps its row, so its link says
 * which, and loses every blob; a commit loses the earlier blobs it does not name; a deleted share (with its sandbox or
 * its account) loses everything, recorded by a trigger (the migration's `share_purge_record`) so no delete path skips
 * it. Each records a purge in the same transaction as the rows it changes, and the store is emptied after, at once
 * where the code can and by the daily retention sweep where it could not: an object is only ever deleted for a purge
 * that is already committed, and a purge is only dropped once its object is gone. No timer runs for it. */

// The states that still hold blobs; the rest have ended.
const OPEN_STATES = [`draft`, `live`, `held`];
// How long an ended share's row answers for its link before the link answers `unknown`.
const ENDED_SHARE_KEEP_MS = 90 * DAY_MS;
// How long an anonymous visitor's row is kept: past a day its salt is gone and no visit can match it again.
const ANONYMOUS_VIEWER_KEEP_MS = 2 * DAY_MS;
const PURGE_BATCH = 500;
// Objects deleted at once: each is a request of its own to the bucket, and an upload waits for its share's.
const PURGES_AT_ONCE = 8;

type Tx = Pick<PrismaClient, "share" | "shareBlob" | "sharePurge" | "shareSignInCode">;

// Ends a share in `tx`: its state, the moment, and every blob, recorded for purging. Answers whether it was still open.
export const endShare = async (tx: Tx, shareId: string, state: `expired` | `removed`, now: Date): Promise<boolean> => {
    const where: Prisma.ShareWhereInput = { id: shareId, state: { in: OPEN_STATES } };
    if (state === `expired`) {
        where.expiresAt = { lte: now };
    }
    const ended = await tx.share.updateMany({
        where,
        data: { state, endedAt: now, bytes: 0n, manifestBlobId: null, heldAt: null, heldReason: null },
    });
    if (ended.count === 0) {
        return false;
    }
    await tx.shareBlob.deleteMany({ where: { shareId } });
    await tx.shareSignInCode.deleteMany({ where: { shareId } });
    await tx.sharePurge.create({ data: { shareId, key: null } });
    return true;
};

// Lets a share's blobs go in `tx`, those `where` names: their rows, and each object recorded for purging.
export const letBlobsGo = async (tx: Pick<Tx, "shareBlob" | "sharePurge">, shareId: string, where: Prisma.ShareBlobWhereInput): Promise<void> => {
    const doomed = await tx.shareBlob.findMany({ where: { ...where, shareId }, select: { blobId: true, storageKey: true } });
    if (doomed.length > 0) {
        await tx.shareBlob.deleteMany({ where: { shareId, blobId: { in: doomed.map((blob) => blob.blobId) } } });
        await tx.sharePurge.createMany({ data: doomed.map((blob) => ({ shareId, key: blob.storageKey })) });
    }
};

// Deletes from the store what committed purges name; each purge goes once its object is gone. One object that cannot be
// deleted is logged and left for the next run. Answers how many were done.
// Every purge due is tried once, a batch at a time: one commit can let two thousand blobs go, and an upload relies on
// all of its share's being done. A batch of which nothing could go is a store that is down, and ends the run.
export const runSharePurges = async (prisma: PrismaClient, store: ShareStore, logger: Logger, where: { readonly shareId?: string } = {}): Promise<number> => {
    const empty = async (purge: SharePurge): Promise<boolean> => {
        try {
            await (purge.key === null ? store.removeAll(sharePrefixOf(purge.shareId)) : store.remove(purge.key));
            await prisma.sharePurge.deleteMany({ where: { id: purge.id } });
            return true;
        } catch (error) {
            logger.warn({ err: error, shareId: purge.shareId, key: purge.key }, `shared links: a purge could not empty the store; the next sweep retries it`);
            return false;
        }
    };
    let done = 0;
    let after = ``;
    for (;;) {
        // By id, so the next batch starts past this one whether its purges went or stayed.
        const due = await prisma.sharePurge.findMany({ where: { ...where, id: { gt: after } }, orderBy: { id: `asc` }, take: PURGE_BATCH });
        let gone = 0;
        for (let start = 0; start < due.length; start += PURGES_AT_ONCE) {
            const emptied = await Promise.all(due.slice(start, start + PURGES_AT_ONCE).map(empty));
            gone += emptied.filter(Boolean).length;
        }
        done += gone;
        const last = due.at(-1);
        if (last === undefined || due.length < PURGE_BATCH || gone === 0) {
            return done;
        }
        after = last.id;
    }
};

// After a sandbox or an account went, its shares with it (the cascade, and the trigger's purges): the store emptied of
// them now rather than at the next sweep, which retries whatever this could not do.
// Never throws into the deletion that called it, which has already happened.
export const purgeGoneShares = (prisma: PrismaClient, config: Pick<Config, "share">, logger: Logger): void => {
    const purge = async () => {
        if (shareStoreRefusal(config) === undefined) {
            await runSharePurges(prisma, shareStoreOf(config), logger);
        }
    };
    void purge().catch((error: Error) =>
        logger.warn({ err: error }, `shared links: the store could not be emptied of a deleted sandbox's shares; the next sweep retries`),
    );
};

// Expires every share past its expiry that has not been yet: what the daily sweep does, and what a touch of one does.
export const expireDueShares = async (prisma: PrismaClient, now: Date, ids?: readonly string[]): Promise<number> => {
    const where: Prisma.ShareWhereInput = { state: { in: OPEN_STATES }, expiresAt: { lte: now } };
    if (ids !== undefined) {
        where.id = { in: [...ids] };
    }
    const due = await prisma.share.findMany({ where, select: { id: true } });
    let expired = 0;
    for (const share of due) {
        if (await prisma.$transaction((tx) => endShare(tx, share.id, `expired`, now))) {
            expired += 1;
        }
    }
    return expired;
};

// A dropped upload may never reach a commit, nor a retry, whose first blob would let it go (share-sandbox.ts
// reserveBlob). Once a full day passes without another upload, recover the space it holds. A concurrent commit or
// reservation takes this same row lock before touching the pending set.
const discardAbandoned = async (prisma: PrismaClient, now: Date): Promise<void> => {
    const cutoff = new Date(now.getTime() - DAY_MS);
    const stale = await prisma.shareBlob.findMany({ where: { live: false, createdAt: { lt: cutoff } }, distinct: [`shareId`], select: { shareId: true } });
    for (const { shareId } of stale) {
        await prisma.$transaction(async (tx) => {
            await tx.$executeRaw`SELECT id FROM "share" WHERE id = ${shareId} FOR UPDATE`;
            if ((await tx.shareBlob.count({ where: { shareId, live: false, createdAt: { gte: cutoff } } })) === 0) {
                await letBlobsGo(tx, shareId, { live: false });
            }
        });
    }
};

/* THE DAILY PASS (retention.ts): expiry, the store's purges, rows nobody needs. */
export const sweepShares = async (prisma: PrismaClient, store: ShareStore | undefined, logger: Logger, now = new Date()) => {
    const expired = await expireDueShares(prisma, now);
    await discardAbandoned(prisma, now);
    // An ended share's row once its link has said so for long enough; the trigger records a purge, already done.
    const dropped = await prisma.share.deleteMany({ where: { endedAt: { lt: new Date(now.getTime() - ENDED_SHARE_KEEP_MS) } } });
    const viewers = await prisma.shareViewer.deleteMany({ where: { email: null, lastAt: { lt: new Date(now.getTime() - ANONYMOUS_VIEWER_KEEP_MS) } } });
    const salts = await prisma.shareVisitorSalt.deleteMany({ where: { createdAt: { lt: new Date(now.getTime() - ANONYMOUS_VIEWER_KEEP_MS) } } });
    const codes = await prisma.shareSignInCode.deleteMany({ where: { expiresAt: { lt: now } } });
    const purged = store === undefined ? 0 : await runSharePurges(prisma, store, logger);
    return { expired, dropped: dropped.count, viewers: viewers.count, salts: salts.count, codes: codes.count, purged };
};
