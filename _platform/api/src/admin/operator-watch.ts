import type { AdminAttentionItem } from "@intentic/api-contract";
import type { PrismaClient } from "@intentic/prisma";
import type { Logger } from "pino";
import type { Config } from "../config.js";
import { MINUTE_MS } from "../durations.js";
import { JOB_OPERATOR_PROBLEMS, runExclusive } from "../jobs-lock.js";
import { internalAccountMatcher } from "../me/internal-accounts.js";
import { journeyAccounts, journeyFaults, journeysOf, TOLD_MS } from "../people/journey.js";
import { troubleFaults, troublesStanding } from "../people/troubles.js";
import { adminAttention } from "./admin-attention.js";
import { ATTENTION_SOURCE, mailUnreadProblems, type OperatorFault, type ProblemDeps, problemsStanding } from "./operator-problems.js";

const EVERY_MS = MINUTE_MS;
// The attention feed is nine queries over every account, for rows that move by the hour.
const ATTENTION_EVERY = 15;

const several = (count: number, one: string, more: string): string => (count === 1 ? `One ${one}` : `${count} ${more}`);

// The people watches' own sources: what went wrong for somebody, and where new people stop.
const TROUBLES_SOURCE = `people`;
const JOURNEY_SOURCE = `journey`;

// Each kind of row counted, since a row's own words name the person it is about. The people watches count their own. Beside
// each, how the Inbox lists it: what it is about, and what is wrong with so many of them.
const COUNTED = {
    "stuck-setup": { title: (count) => several(count, `sandbox setup started and never connected`, `sandbox setups started and never connected`), subject: `Sandbox setup`, state: `never connected` },
    "announce-refusal": { title: (count) => several(count, `sandbox announces the wrong address`, `sandboxes announce the wrong address`), subject: `Sandbox address`, state: `announced wrong` },
    "unreachable-sandbox": { title: (count) => several(count, `sandbox is up but cannot be reached`, `sandboxes are up but cannot be reached`), subject: `Sandboxes`, state: `up but unreachable` },
    "plan-past-due": { title: (count) => several(count, `hosted plan is past due`, `hosted plans are past due`), subject: `Hosted plans`, state: `past due` },
    "pool-claim-lingering": { title: (count) => several(count, `warm machine is stuck being handed over`, `warm machines are stuck being handed over`), subject: `Warm machines`, state: `stuck in handover` },
    "pool-build-stale": { title: (count) => several(count, `warm machine has been building for hours`, `warm machines have been building for hours`), subject: `Warm machines`, state: `building for hours` },
    "hosted-strike": { title: (count) => several(count, `hosted machine ran at full load this week`, `hosted machines ran at full load this week`), subject: `Hosted machines`, state: `at full load this week` },
    "hosted-suspended": { title: (count) => several(count, `account has hosted machines switched off`, `accounts have hosted machines switched off`), subject: `Hosted machines`, state: `accounts switched off` },
    "plan-change-stalled": { title: (count) => several(count, `plan change was paid for and not delivered`, `plan changes were paid for and not delivered`), subject: `Plan changes`, state: `paid, not delivered` },
} satisfies Record<Exclude<AdminAttentionItem["kind"], "people-troubled" | "people-stopped">, { readonly title: (count: number) => string; readonly subject: string; readonly state: string }>;
const counted = (kind: AdminAttentionItem["kind"]): kind is keyof typeof COUNTED => Object.hasOwn(COUNTED, kind);

/** The attention feed as problems anybody may read: how many of each kind, and none of who. */
export const attentionFaults = (items: readonly AdminAttentionItem[]): OperatorFault[] =>
    [...Map.groupBy(items, (item) => item.kind)].flatMap(([kind, rows]) => {
        if (!counted(kind)) {
            return [];
        }
        const latest = Math.max(0, ...rows.map((row) => Date.parse(row.at ?? ``) || 0));
        return {
            key: kind,
            // Trouble of a person's own rather than the platform's, but for a plan somebody paid for.
            severity: kind === `plan-change-stalled` ? `danger` : `warning`,
            title: COUNTED[kind].title(rows.length),
            subject: COUNTED[kind].subject,
            state: `${rows.length} ${COUNTED[kind].state}`,
            detail: `Who, and what happened, is in the Platform admin panel.`,
            movedAt: latest === 0 ? undefined : new Date(latest),
        };
    });

/**
 * One pass: what each watch finds standing, and a mail of what no sandbox has read. The people watches come last, so one
 * that fails holds back no mail. `attention` is the passes that read every account.
 */
export const operatorPass = async (deps: ProblemDeps, attention: boolean, now: number): Promise<void> => {
    if (attention) {
        await problemsStanding(deps.prisma, ATTENTION_SOURCE, attentionFaults((await adminAttention(deps.prisma, () => new Date(now))).items), now);
    }
    await mailUnreadProblems(deps, now);
    const internal = internalAccountMatcher(deps.config);
    await problemsStanding(deps.prisma, TROUBLES_SOURCE, troubleFaults(await troublesStanding(deps.prisma, internal, now)), now);
    if (attention) {
        const journeys = journeysOf(await journeyAccounts(deps.prisma, internal, new Date(now - TOLD_MS)), now);
        await problemsStanding(deps.prisma, JOURNEY_SOURCE, journeyFaults(journeys, now), now);
    }
};

// Boot wiring (main.ts).
export const startOperatorProblems = (prisma: PrismaClient, config: Config, logger: Logger): void => {
    let passes = 0;
    // allow(product-polling): a mail is owed once a problem has gone unread for a while, and nothing happens at that moment
    // to say so; the attention feed is rows aging past a threshold.
    setInterval(() => {
        const attention = passes % ATTENTION_EVERY === 0;
        passes += 1;
        void runExclusive(config, JOB_OPERATOR_PROBLEMS, () => operatorPass({ prisma, config, logger }, attention, Date.now())).catch((error: Error) =>
            logger.error({ err: error }, `operator problems: the pass failed`),
        );
    }, EVERY_MS);
};
