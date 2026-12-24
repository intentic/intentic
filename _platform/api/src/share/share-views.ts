import { randomBytes } from "node:crypto";
import { anonymousVisitorKey, SHARE_VIEW_EVERY_MS } from "@intentic/api-contract/share-host";
import { HOUR_MS } from "../durations.js";
import type { ShareDeps } from "./share-context.js";
import { mailShareOpened } from "./share-mail.js";
import { invitedVisitorKey } from "./share-pass.js";

/* HOW OFTEN A SHARED LINK WAS OPENED. An open is counted when a visitor fetches the manifest, at most once per visitor an
 * hour. A visitor is the address signed in with on an invite share, else a keyed hash of the client's address and user
 * agent under the day's salt (ShareVisitorSalt): random, made by whichever replica asks first on a UTC day, and deleted
 * two days on, so a key can be told from another only on the day it was made and never turned back into an address.
 * A new visitor on a share whose owner asked for it mails "<label> was opened", at most once an hour per share. */

const NOTIFY_EVERY_MS = HOUR_MS;

// The day's salt; two replicas asking first at once both insert, the loser's dropped, and both read the winner.
const saltOf = async (deps: ShareDeps, now: Date): Promise<string> => {
    const utcDay = now.toISOString().slice(0, 10);
    const held = await deps.prisma.shareVisitorSalt.findUnique({ where: { day: utcDay } });
    if (held !== null) {
        return held.salt;
    }
    await deps.prisma.shareVisitorSalt.createMany({ data: [{ day: utcDay, salt: randomBytes(32).toString(`hex`) }], skipDuplicates: true });
    return (await deps.prisma.shareVisitorSalt.findUniqueOrThrow({ where: { day: utcDay } })).salt;
};

export interface Visit {
    readonly email: string | null;
    readonly ip: string | undefined;
    readonly userAgent: string | undefined;
}

export interface OpenedShare {
    readonly id: string;
    readonly notifyLabel: string | null;
    readonly ownerEmail: string;
}

// A visitor new to the share, or one back after an hour; anything else is not another open. Answers whether this one
// was the visitor's first.
const countVisitor = async (deps: ShareDeps, shareId: string, visitorKey: string, email: string | null, now: Date): Promise<`new` | `again` | `none`> => {
    const held = await deps.prisma.shareViewer.findUnique({ where: { shareId_visitorKey: { shareId, visitorKey } } });
    if (held === null) {
        const made = await deps.prisma.shareViewer.createMany({ data: [{ shareId, visitorKey, email, firstAt: now, lastAt: now }], skipDuplicates: true });
        return made.count === 1 ? `new` : `none`;
    }
    if (now.getTime() - held.lastAt.getTime() < SHARE_VIEW_EVERY_MS) {
        return `none`;
    }
    // Conditional on the open it read, so two fetches at once count one.
    const again = await deps.prisma.shareViewer.updateMany({ where: { id: held.id, lastAt: held.lastAt }, data: { views: { increment: 1 }, lastAt: now } });
    return again.count === 1 ? `again` : `none`;
};

// Counts an open of `share` (its manifest fetched) and mails its owner for a new visitor when they asked.
export const countOpen = async (deps: ShareDeps, share: OpenedShare, visit: Visit): Promise<void> => {
    const now = deps.now();
    const visitorKey = visit.email === null ? anonymousVisitorKey(await saltOf(deps, now), visit.ip, visit.userAgent) : invitedVisitorKey(visit.email);
    const counted = await countVisitor(deps, share.id, visitorKey, visit.email, now);
    if (counted === `none`) {
        return;
    }
    await deps.prisma.share.update({ where: { id: share.id }, data: { views: { increment: 1 }, lastViewedAt: now } });
    if (counted !== `new` || share.notifyLabel === null) {
        return;
    }
    // One mail an hour per share, latched on the row so two replicas send it once.
    const latched = await deps.prisma.share.updateMany({
        where: { id: share.id, notifyLabel: { not: null }, OR: [{ notifiedAt: null }, { notifiedAt: { lte: new Date(now.getTime() - NOTIFY_EVERY_MS) } }] },
        data: { notifiedAt: now },
    });
    if (latched.count === 1) {
        const label = share.notifyLabel;
        deps.later(`opened mail`, () => mailShareOpened(deps, { email: share.ownerEmail }, { label, at: now, by: visit.email }));
    }
};
