import type { AdminActionResult, AdminReportedShare, AdminReportedShares } from "@intentic/api-contract";
import { shareStateAt } from "@intentic/api-contract/share-host";
import type { Prisma, PrismaClient } from "@intentic/prisma";
import type { Config } from "../config.js";
import { shareOriginOf } from "../share/share-rules.js";

/* SHARED LINKS' MODERATION (api share/): every share somebody reported, with who shared it and the reports, and the one
 * thing an operator may do to it, hold it while they look or release it. A held share answers `held` to every visitor,
 * never why, and to its sandbox; its blobs are kept, so a release opens it again as it was. The platform cannot read a
 * share: an operator sees its content only through a report whose reporter included the link's key. */

export interface AdminSharesInput {
    readonly state: `all` | `held` | `open`;
    readonly limit: number;
}

const REPORTS_SHOWN = 20;

const stateWhere = (state: AdminSharesInput[`state`]): Prisma.ShareWhereInput => {
    switch (state) {
        case `held`:
            return { state: `held` };
        case `open`:
            return { state: { in: [`draft`, `live`] } };
        default:
            return {};
    }
};

export const adminShares = async (prisma: PrismaClient, config: Config, input: AdminSharesInput, now = new Date()): Promise<AdminReportedShares> => {
    const where: Prisma.ShareWhereInput = { AND: [stateWhere(input.state), { reports: { some: {} } }] };
    // The most recently reported first: the latest report of each share, newest first.
    const [latest, total] = await Promise.all([
        prisma.shareReport.groupBy({ by: [`shareId`], where: { share: where }, _max: { createdAt: true }, _count: { _all: true }, orderBy: { _max: { createdAt: `desc` } }, take: input.limit }),
        prisma.share.count({ where }),
    ]);
    const rows = await prisma.share.findMany({
        where: { id: { in: latest.map((row) => row.shareId) } },
        include: {
            reports: { orderBy: { createdAt: `desc` }, take: REPORTS_SHOWN },
            sandbox: { select: { name: true } },
            owner: { select: { email: true } },
        },
    });
    const origin = shareOriginOf(config);
    const shares = latest.flatMap(({ shareId, _count }): AdminReportedShare[] => {
        const row = rows.find((share) => share.id === shareId);
        if (row === undefined) {
            return [];
        }
        return [
            {
                shareId: row.id,
                sandboxId: row.sandboxId,
                sandboxName: row.sandbox.name,
                ownerEmail: row.owner.email,
                state: shareStateAt(row, now),
                bytes: Number(row.bytes),
                views: row.views,
                createdAt: row.createdAt.toISOString(),
                expiresAt: row.expiresAt?.toISOString() ?? null,
                heldAt: row.heldAt?.toISOString() ?? null,
                heldReason: row.heldReason,
                reports: row.reports.map((report) => ({
                    reason: report.reason,
                    details: report.details,
                    reporterEmail: report.email,
                    link: report.secret === null || origin === undefined ? null : `${origin}/s/${row.id}#${report.secret}`,
                    at: report.createdAt.toISOString(),
                })),
                reportCount: _count._all,
            },
        ];
    });
    return { shares, total };
};

// Holds a share (with the reason) or releases it; one that has ended, or is already so, is left as it is.
export const setShareHeld = async (prisma: PrismaClient, shareId: string, hold: { readonly reason: string } | undefined, now = new Date()): Promise<AdminActionResult> => {
    const share = await prisma.share.findUnique({ where: { id: shareId }, select: { state: true, version: true, expiresAt: true } });
    if (share === null) {
        return { ok: false, message: `No shared link has that id.` };
    }
    const state = shareStateAt(share, now);
    if (state === `expired` || state === `removed`) {
        return { ok: false, message: `That shared link has ${state === `expired` ? `expired` : `been taken down by its owner`}; nothing is left to hold.` };
    }
    if (hold !== undefined) {
        const held = await prisma.share.updateMany({ where: { id: shareId, state: { in: [`draft`, `live`] } }, data: { state: `held`, heldAt: now, heldReason: hold.reason } });
        return held.count === 1 ? { ok: true, message: `Held: visitors and its sandbox now read it as held.` } : { ok: false, message: `It was already held.` };
    }
    const released = await prisma.share.updateMany({
        where: { id: shareId, state: `held` },
        data: { state: share.version > 0 ? `live` : `draft`, heldAt: null, heldReason: null },
    });
    return released.count === 1 ? { ok: true, message: `Released: it opens again as it was.` } : { ok: false, message: `It was not held.` };
};
