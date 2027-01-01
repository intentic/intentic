import type { PcQuestion, PcSummary } from "@intentic/api-contract/ingress";
import type { PrismaClient } from "@intentic/prisma";

export interface PcCount {
    maker: string;
    model: string;
    lastReported: Date;
    reports: number;
    question: PcQuestion | null;
    yes: number;
    no: number;
}

// Count reports before expanding answers. One report can have seven votes or none.
// Only per-model counts and dates leave Postgres. Never publish a device inventory.
export const pcCounts = (prisma: PrismaClient, since: Date): Promise<PcCount[]> => prisma.$queryRaw<PcCount[]>`
    WITH recent AS (
        SELECT maker, model, "createdAt", answers FROM pc_compat_report WHERE "createdAt" >= ${since}
    ), totals AS (
        SELECT maker, model, MAX("createdAt") AS "lastReported", COUNT(*)::int AS reports
        FROM recent GROUP BY maker, model
    ), votes AS (
        SELECT maker, model, key AS question,
            (COUNT(*) FILTER (WHERE value = 'yes'))::int AS yes,
            (COUNT(*) FILTER (WHERE value = 'no'))::int AS no
        FROM recent, jsonb_each_text(answers)
        WHERE value IN ('yes', 'no') GROUP BY maker, model, key
    )
    SELECT maker, model, "lastReported", reports, question, COALESCE(yes, 0) AS yes, COALESCE(no, 0) AS no
    FROM totals LEFT JOIN votes USING (maker, model)
    ORDER BY "lastReported" DESC, maker, model, question`;

export const pcSummaryOf = (rows: readonly PcCount[], now: Date): PcSummary => {
    const models = new Map<string, PcSummary["models"][number]>();
    for (const { maker, model, reports, lastReported, question, yes, no } of rows) {
        const key = JSON.stringify([maker, model]);
        const entry: PcSummary["models"][number] = models.get(key) ?? {
            maker,
            model,
            reports,
            lastReported: lastReported.toISOString(),
            results: {},
        };
        if (question !== null) {
            entry.results[question] = { yes, no };
        }
        models.set(key, entry);
    }
    return { generatedAt: now.toISOString(), models: [...models.values()] };
};
