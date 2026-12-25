import type { AgentProvider } from "@intentic/sandbox-contract/schemas/agent";
import { reportsPlanLimits } from "@intentic/sandbox-contract/models/agent-catalog";
import { type ProviderRefusal, ProviderRefusalSchema } from "@intentic/sandbox-contract/schemas/providers/plan-limits";
import { z } from "zod";
import { namedPeriod } from "./reset-sentences.js";

/* WHAT ONE REFUSAL ON FILE SAYS, WHO SAID IT OF WHAT, AND WHEN IT ENDS (the ledger that keeps them is
   provider-refusals.ts). Of 131 fixes to chat, account and allowance state between 2 September and 23 December 2026, 64
   corrected a wrong or out-of-date fact, a refusal filed under the wrong account or one nothing ended among them, so since
   2026-12-23 a refusal cannot be filed without either answer:
   - its writer names the account and the model, or writes `undefined` where it does not know (RefusalReport);
   - its end is worked out once, as it is filed, and written on it (`until`, refusalEnds). Until then every read worked
     the end out again from the kind, the marks, the reset and even the message's words, so nothing on file said what
     would end it, and a changed rule moved the end of every refusal filed before it. */

export const LedgerRefusalSchema = ProviderRefusalSchema.extend({
    // `plan`: the plan behind the account does not include the model. Nothing against the account, which serves its other
    // models as before. On this ledger alone, never on the wire (ProviderRefusalSchema says why): what a window hears of
    // it is a model missing from the picker, or `refusedModels` on the account's capacity.
    kind: z.enum([...ProviderRefusalSchema.shape.kind.options, "plan"]),
});

/** A refusal as the ledger keeps it. */
export type LedgerRefusal = z.infer<typeof LedgerRefusalSchema>;

/** A model an account's plan was refused; naming no account, one the turn could not say, which counts for every one. */
export type PlanRefusal = LedgerRefusal & { readonly kind: "plan"; readonly model: string };

/** Whether a refusal is of a model the plan lacks, which only the catalog and the off-plan verdict read. */
export const isPlanRefusal = (refusal: LedgerRefusal): refusal is PlanRefusal => refusal.kind === "plan" && refusal.model !== undefined;

/** Whether a refusal is of the account itself or its allowance: what every verdict judges by, and all the wire carries. */
export const isAccountRefusal = (refusal: LedgerRefusal): refusal is ProviderRefusal => refusal.kind !== "plan";

// Whom and what a refusal is about, as its writer has to say it. Both keys are required and hold `undefined` where the
// writer does not know: an account left out by mistake was a refusal held over every account of the provider.
interface Named {
    readonly account: string | undefined;
    readonly model: string | undefined;
}

/** A refusal of the account itself or its allowance, as its writer reports it. Its end is the ledger's to work out. */
export type AccountRefusalReport = Omit<ProviderRefusal, "account" | "model" | "until"> & Named;

/** A refusal of one model the plan lacks, as its writer reports it: always of a model. */
export interface PlanRefusalReport extends Named {
    readonly at: number;
    readonly kind: "plan";
    readonly message: string;
    readonly model: string;
}

export type RefusalReport = AccountRefusalReport | PlanRefusalReport;

const HOUR_MS = 60 * 60_000;
// A week, the longest pool cycle a usage reading measures: past it a refusal naming no later reset has certainly
// reopened or its credential churned, so a stale one is worse than nothing. One that named its reset further out (a
// billing cycle's, Cursor's "for this billing cycle", a Codex monthly credit) is believed until then: forgotten after a
// week, the account read ready with weeks of its cycle left, and the next turn on it was refused to learn it again. The
// reset itself is never believed past a month (reset-sentences.ts LONGEST_SECONDS).
const WEEK_MS = 7 * 24 * HOUR_MS;
// An account refused outright, or a plan marked spent by hand: a role or a seat is switched back on by a person, not by
// a window reopening, and two hours of belief let a whole fan-out be placed on the refused account again (2026-10-17).
// A day, so one forgotten never grounds a provider for good; a turn answered on the account settles it sooner.
const ENTITLEMENT_FOR_MS = 24 * HOUR_MS;
// A model the plan does not include. A day: long enough to hide it through the session that found it, short enough that
// an upgrade is repaid by tomorrow. A re-measure pressed, or a turn the model answered on the account, ends it sooner.
const OFF_PLAN_FOR_MS = 24 * HOUR_MS;
// A spent allowance nothing can read back: no instant named, and no reading measures it (a plan that publishes none,
// Cursor's or Devin's, or an admin's credit). Only a turn settles it, so it is believed two hours, as long as the role
// ladder once benched a refused rung (since 2026-11-19 the ladder reads this ledger instead, role-model.ts): one held a
// week stood against the spawn gate for an allowance back in three and a half hours (2026-10-15).
const OBSERVED_FOR_MS = 2 * HOUR_MS;

/* UNLESS ITS OWN WORDS SAY HOW LONG ITS POOL RUNS. "Your weekly usage quota has been exhausted" names no instant, but
   it does say the pool reopens within the week. Believed two hours, that Devin account read open again every two hours,
   and as the oldest connected of eleven it took the next new turn each time: refused at 13:49, 16:23, 18:23 and 19:23
   on 2026-12-16, while ten accounts beside it had served nothing. Believed for the pool's length instead, never less
   than two hours; a turn the account answers in the meantime still settles it at once. */
const unreadFor = (refusal: Pick<LedgerRefusal, "message">): number => {
    const period = namedPeriod(refusal.message);
    return period === undefined ? OBSERVED_FOR_MS : Math.max(OBSERVED_FOR_MS, period * 1000);
};

// How long a refusal is believed when nothing settles or answers it first.
const believedFor = (provider: string, refusal: Omit<LedgerRefusal, "until">): number => {
    if (refusal.kind === "plan") {
        return OFF_PLAN_FOR_MS;
    }
    if (refusal.kind === "entitlement" || refusal.byHand === true) {
        return ENTITLEMENT_FOR_MS;
    }
    // SAFETY: a provider id is a string on the wire and in this file; reportsPlanLimits only tests membership.
    const unread = refusal.unmetered === true || !reportsPlanLimits(provider as AgentProvider);
    if (refusal.kind === "limit" && refusal.resetsAt === undefined) {
        // A pool its words name reopens within its own length, whether or not a reading measures it.
        const period = namedPeriod(refusal.message);
        return unread ? unreadFor(refusal) : period === undefined ? WEEK_MS : Math.min(WEEK_MS, period * 1000);
    }
    const named = refusal.kind === "limit" && refusal.resetsAt !== undefined ? refusal.resetsAt * 1000 - refusal.at : 0;
    return Math.max(WEEK_MS, named);
};

/**
 * The instant a refusal is forgotten whatever else happens, in epoch ms: worked out here as it is filed, by the ledger
 * and by the boot step that dates what older builds filed (refusal-ends-step.ts), and by nothing that reads one.
 */
export const refusalEnds = (provider: string, refusal: Omit<LedgerRefusal, "until">): number => refusal.at + believedFor(provider, refusal);

/**
 * Whether a refusal on file is still believed at `now`: `until` and nothing else. One without it is over. The ledger
 * writes it on everything it files and the boot step on everything filed before, so one that lacks it came from neither
 * (a file edited by hand, an older build writing beside this one), and nothing here would ever end it. Forgotten, it
 * costs one more refused turn, which files it again with an end; believed, it could hold an account for good.
 */
export const stillBelieved = (refusal: Pick<LedgerRefusal, "until">, now: number): boolean => refusal.until !== undefined && refusal.until > now;
