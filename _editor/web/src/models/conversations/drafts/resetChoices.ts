import { gatesModel, reopensAtOf, sendableAt } from "@intentic/sandbox-contract/models/plan-pools";
import type { AccountState, AccountUsage } from "@intentic/sandbox-contract/schemas/providers/plan-limits";
import { t } from "@intentic/ui/i18n";
import { poolRowLabel, spendablePools, usagePools } from "../../providers/usage/usagePools";
import { bookable, type SendLater } from "./sendLater";

// WHEN THE ALLOWANCE A MESSAGE WOULD SPEND IS BACK, AS TIMES TO SEND IT AT. The commonest reason to book a message is a
// window about to turn over, spent or only nearly so, and that is never on the hour: a reader had to look the reset up,
// add a minute for the provider's clock and type the sum (2026-12-27, the owner). Each choice is that sum, done: the
// reset and the sandbox's own grace after it (sendableAt), the instant the message then shows and goes at. Pure and
// value-typed, with the clock handed in.

const MINUTE = 60_000;

/** One reset as a time to send at: the allowance that is back then, by the name Usage left gives it. */
export interface ResetChoice {
    readonly label: string;
    readonly later: Extract<SendLater, { kind: `at` }>;
}

export interface ResetFacts {
    /** The account the message goes on, as read, with every standing refusal laid on it (usageStatusFor). */
    readonly usage: AccountUsage | undefined;
    /** That account's verdict for the model: which reset, if any, a message sent now would be refused until. */
    readonly state: AccountState | undefined;
    /** The model the message goes to; empty for the provider's own default. */
    readonly model: string;
    /** The reset (ms) the refusal of a turn held here named: what is waited for, whatever the account has read since. */
    readonly heldUntil?: number | undefined;
}

// The pools this message would spend whose reset gives something back: one nobody has touched is as full before its reset
// as after it, and one inside a spent week stays shut whatever its own clock says.
const resetsOf = ({ usage, model }: ResetFacts): readonly { readonly resetsAt: number; readonly label: string }[] =>
    usage === undefined
        ? []
        : spendablePools(usagePools(usage)).flatMap((pool) =>
              pool.resetsAt !== undefined && pool.percent > 0 && (model === `` ? pool.gates === `all` : gatesModel(pool.gates, { id: model }))
                  ? [{ resetsAt: pool.resetsAt, label: poolRowLabel(pool) }]
                  : [],
          );

/** Whether two instants read as the same time of day: what a reader sees, types and picks by. */
export const sameMinute = (left: number, right: number): boolean => Math.floor(left / MINUTE) === Math.floor(right / MINUTE);

/**
 * The resets still ahead, soonest first, one per minute: a model's own slice that turns over with the week it is part of
 * is that week's row. A spent allowance whose reopen no pool publishes (only its refusal names it) has a row too.
 */
export const resetChoices = (facts: ResetFacts, now: number): readonly ResetChoice[] => {
    const reopensAt = facts.state === undefined ? undefined : reopensAtOf(facts.state);
    const waited = facts.heldUntil === undefined ? reopensAt : facts.heldUntil / 1_000;
    const reopen = waited === undefined ? undefined : sendableAt(waited);
    const named = resetsOf(facts).map(({ resetsAt, label }) => ({ at: sendableAt(resetsAt), label }));
    const unnamed =
        reopen === undefined || named.some(({ at }) => sameMinute(at, reopen))
            ? []
            : [{ at: reopen, label: (facts.state?.kind === `spent` ? facts.state.pool : undefined) ?? t(`chat.sendLater.allowance`) }];
    return [...named, ...unnamed]
        .filter(({ at }, index, all) => bookable(at, now) && all.findIndex((other) => sameMinute(other.at, at)) === index)
        .toSorted((left, right) => left.at - right.at)
        .map(({ at, label }) => ({
            label,
            later: reopen !== undefined && sameMinute(at, reopen) ? { kind: `at`, at, reopen: true } : { kind: `at`, at },
        }));
};
