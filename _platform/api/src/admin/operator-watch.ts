import type { AdminAttentionItem } from "@intentic/api-contract";
import type { PrismaClient } from "@intentic/prisma";
import type { Logger } from "pino";
import type { Config } from "../config.js";
import { MINUTE_MS } from "../durations.js";
import { JOB_OPERATOR_PROBLEMS, runExclusive } from "../jobs-lock.js";
import { adminAttention } from "./admin-attention.js";
import { ATTENTION_SOURCE, mailUnreadProblems, type OperatorFault, type ProblemDeps, problemsStanding } from "./operator-problems.js";

const EVERY_MS = MINUTE_MS;
// The attention feed is nine queries over every account, for rows that move by the hour.
const ATTENTION_EVERY = 15;

const several = (count: number, one: string, more: string): string => (count === 1 ? `One ${one}` : `${count} ${more}`);

// Each kind of row counted, since a row's own words name the person it is about.
const COUNTED = {
    "stuck-setup": (count) => several(count, `sandbox setup started and never connected`, `sandbox setups started and never connected`),
    "announce-refusal": (count) => several(count, `sandbox announces the wrong address`, `sandboxes announce the wrong address`),
    "unreachable-sandbox": (count) => several(count, `sandbox is up but cannot be reached`, `sandboxes are up but cannot be reached`),
    "plan-past-due": (count) => several(count, `hosted plan is past due`, `hosted plans are past due`),
    "pool-claim-lingering": (count) => several(count, `warm machine is stuck being handed over`, `warm machines are stuck being handed over`),
    "pool-build-stale": (count) => several(count, `warm machine has been building for hours`, `warm machines have been building for hours`),
    "hosted-strike": (count) => several(count, `hosted machine ran at full load this week`, `hosted machines ran at full load this week`),
    "hosted-suspended": (count) => several(count, `account has hosted machines switched off`, `accounts have hosted machines switched off`),
    "plan-change-stalled": (count) => several(count, `plan change was paid for and not delivered`, `plan changes were paid for and not delivered`),
} satisfies Record<AdminAttentionItem["kind"], (count: number) => string>;

/** The attention feed as problems anybody may read: how many of each kind, and none of who. */
export const attentionFaults = (items: readonly AdminAttentionItem[]): OperatorFault[] =>
    [...Map.groupBy(items, (item) => item.kind)].map(([kind, rows]) => {
        const latest = Math.max(0, ...rows.map((row) => Date.parse(row.at ?? ``) || 0));
        return {
            key: kind,
            // Trouble of a person's own rather than the platform's, but for a plan somebody paid for.
            severity: kind === `plan-change-stalled` ? `danger` : `warning`,
            title: COUNTED[kind](rows.length),
            detail: `Who, and what happened, is in the Platform admin panel.`,
            movedAt: latest === 0 ? undefined : new Date(latest),
        };
    });

const pass = async (deps: ProblemDeps, attention: boolean, now: number): Promise<void> => {
    if (attention) {
        await problemsStanding(deps.prisma, ATTENTION_SOURCE, attentionFaults((await adminAttention(deps.prisma, () => new Date(now))).items), now);
    }
    await mailUnreadProblems(deps, now);
};

// Boot wiring (main.ts).
export const startOperatorProblems = (prisma: PrismaClient, config: Config, logger: Logger): void => {
    let passes = 0;
    // allow(product-polling): a mail is owed once a problem has gone unread for a while, and nothing happens at that moment
    // to say so; the attention feed is rows aging past a threshold.
    setInterval(() => {
        const attention = passes % ATTENTION_EVERY === 0;
        passes += 1;
        void runExclusive(config, JOB_OPERATOR_PROBLEMS, () => pass({ prisma, config, logger }, attention, Date.now())).catch((error: Error) =>
            logger.error({ err: error }, `operator problems: the pass failed`),
        );
    }, EVERY_MS);
};
