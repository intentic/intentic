import type { AccountUsage, UsageWindow } from "@intentic/sandbox-contract/schemas/providers/plan-limits";
import { bindingWindow, gatingWindows, SPENT_UTILIZATION, windowById, windowFor, windowsOf } from "@intentic/sandbox-contract/models/plan-pools";
import type { Logger } from "pino";
import { listedAccount } from "../account-usage.js";
import type { HeadroomService } from "../headroom.js";
import type { ProviderRefusalStore } from "../provider-refusals.js";
import type { LedgerRefusal } from "../refusal-ends.js";

/* WHEN AN ACCOUNT'S ALLOWANCE GROWS, the spent allowances it was refused in are over. Use only climbs within a window
   (account-usage.ts), so a pool read as less used than the reading before it, in the same window, means the provider
   raised the cap (a plan upgraded) or gave use back. A refusal that named its instant outranks a reading's room until then
   (refusal-verdict.ts verdictOn), which is right while an endpoint shows room as its provider refuses, and wrong once the
   plan grew: 2026-12-17, an upgraded account kept reading 0% left until the old instant, whatever a re-measure found. */

// How far a pool's use must fall to count as grown, in points: readings of one window jitter with rounding.
const GREW_BY = 5;
// How far apart two resets may be and still name one window: each reader works its reset out from a countdown.
const SAME_WINDOW_SECONDS = 30 * 60;

// The pools a reading shows less used than the reading it replaced did, in the same window. A pool lapsed since, or
// carried forward unread (`missingSince`), says nothing of either.
export const grownPools = (replaced: AccountUsage | undefined, now: AccountUsage): UsageWindow[] =>
    windowsOf(now).filter((window) => {
        if (window.lapsedAt !== undefined || window.missingSince !== undefined || window.resetsAt === undefined) {
            return false;
        }
        const before = windowById(replaced, window.id);
        return (
            before?.resetsAt !== undefined &&
            before.lapsedAt === undefined &&
            Math.abs(before.resetsAt - window.resetsAt) <= SAME_WINDOW_SECONDS &&
            before.utilization - window.utilization >= GREW_BY
        );
    });

// Whether a reading whose `grown` pools grew answers this refusal: a spent allowance filed before it, which no reading is
// the measure of (a person's own mark, an admin's credit), whose model now has room in every pool it spends, and one of
// those pools grew (the very pool it was refused in, where the ledger knew which).
export const grewPast = (refusal: LedgerRefusal, usage: AccountUsage, grown: readonly UsageWindow[]): boolean => {
    if (refusal.kind !== "limit" || refusal.byHand === true || refusal.unmetered === true || refusal.at >= usage.measuredAt) {
        return false;
    }
    const model = refusal.model === undefined ? undefined : { id: refusal.model };
    const binding = bindingWindow(usage, model);
    if (binding === undefined || binding.utilization >= SPENT_UTILIZATION) {
        return false;
    }
    const grew = new Set(grown.map((window) => window.id));
    const spent = gatingWindows(usage, model).filter((window) => grew.has(window.id));
    // A refusal filed before allowance groups names its pool by the old key (windowFor reads it either way).
    const refusedIn = refusal.pool === undefined ? undefined : (windowFor(usage, refusal.pool)?.id ?? refusal.pool);
    return refusedIn === undefined ? spent.length > 0 : spent.some((window) => window.id === refusedIn);
};

/** Drops the spent allowances on an account each new reading shows grown past (grewPast). Answers its unsubscribe. */
export const answerGrownAllowances = (deps: {
    readonly headroom: Pick<HeadroomService, "onChange">;
    readonly providerRefusals: Pick<ProviderRefusalStore, "drop">;
    readonly logger: Logger;
}): (() => void) =>
    deps.headroom.onChange((provider, key, usage, replaced) => {
        if (usage === undefined) {
            return;
        }
        const grown = grownPools(replaced, usage);
        if (grown.length === 0) {
            return;
        }
        const account = listedAccount(provider, key);
        void deps.providerRefusals
            .drop(provider, (refusal) => refusal.account === account && grewPast(refusal, usage, grown))
            .then((dropped) => {
                if (dropped) {
                    deps.logger.info(
                        { account: key, provider, pools: grown.map((window) => window.id) },
                        "headroom: this account's allowance grew within its window (a plan changed); the spent allowances refused in it are over",
                    );
                }
            })
            .catch((error: Error) => deps.logger.warn({ err: error, account: key, provider }, "headroom: could not take back the refusals a grown allowance answered"));
    });
