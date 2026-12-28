import { memoryTable } from "../memory-db.testing.js";

export interface ProblemRow {
    id: string;
    source: string;
    severity: string;
    title: string;
    detail: string;
    openedAt: Date;
    standsFrom: Date;
    foundAt: Date;
    closedAt: Date | null;
    expiresAt: Date | null;
    mailedAt: Date | null;
}

/** The two tables behind the operators' problem list, for a suite whose code records or reads one. */
export const operatorTables = (problems: ProblemRow[] = [], reads: { id: string; readAt: Date }[] = []) => ({
    operatorProblem: memoryTable(problems, { uniques: [[`id`]], defaults: () => ({ closedAt: null, expiresAt: null, mailedAt: null }) }),
    operatorFeedRead: memoryTable(reads, { uniques: [[`id`]] }),
});
