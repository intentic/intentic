import type { EdgeTunnelsBody } from "@intentic/api-contract";
import type { PrismaClient } from "@intentic/prisma";
import { DAY_MS, MINUTE_MS } from "../../durations.js";

/* WHAT THE EDGE HOLDS, put together from each machine's word (POST /api/ingress/tunnels). An edge not heard for a few
 * minutes counts for nothing: what it held has dialled another by then, or is gone. With no edge heard at all the
 * platform is blind, and decides nothing until one speaks again: that is an outage of ours, or an api that was down. */

const EDGE_FRESH_MS = 3 * MINUTE_MS;
// A machine that left, and its row with it.
const EDGE_KEPT_MS = DAY_MS;

export const hearEdge = async (prisma: Pick<PrismaClient, "edgeReport">, word: EdgeTunnelsBody, now: Date = new Date()): Promise<void> => {
    const row = { startedAt: new Date(word.startedAt), heardAt: now, held: [...new Set(word.held)] };
    await prisma.edgeReport.upsert({ where: { edge: word.edge }, create: { edge: word.edge, ...row }, update: row });
};

export interface EdgesNow {
    readonly held: ReadonlySet<string>;
    // When the newest of them started: every tunnel it held before then dropped with it.
    readonly newestStart: Date;
}

/** Every tunnel held now, or undefined when no edge was heard lately. */
export const edgesNow = async (prisma: Pick<PrismaClient, "edgeReport">, now: Date): Promise<EdgesNow | undefined> => {
    const rows = await prisma.edgeReport.findMany();
    const live = rows.filter((row) => now.getTime() - row.heardAt.getTime() < EDGE_FRESH_MS);
    if (rows.some((row) => now.getTime() - row.heardAt.getTime() > EDGE_KEPT_MS)) {
        await prisma.edgeReport.deleteMany({ where: { heardAt: { lt: new Date(now.getTime() - EDGE_KEPT_MS) } } });
    }
    if (live.length === 0) {
        return undefined;
    }
    return {
        held: new Set(live.flatMap((row) => row.held)),
        // An edge's clock ahead of ours would hold every sandbox's time back.
        newestStart: new Date(Math.min(now.getTime(), Math.max(...live.map((row) => row.startedAt.getTime())))),
    };
};
