import { gatesModel, reopensAtOf, sendableAt, SPENT_UTILIZATION } from "@intentic/sandbox-contract/models/plan-pools";
import type { AccountState, AccountUsage } from "@intentic/sandbox-contract/schemas/providers/plan-limits";
import { t } from "@intentic/ui/i18n";
import { poolRowLabel, spendablePools, usagePools } from "../../providers/usage/usagePools";
import { bookable, type SendLater } from "./sendLater";

// WHEN THE ALLOWANCE A MESSAGE WOULD SPEND IS BACK, AS TIMES TO SEND IT AT. The commonest reason to book a message is a
// window about to turn over, spent or only nearly so, and that is never on the hour: a reader had to look the reset up,
// add a minute for the provider's clock and type the sum (2026-12-27, the owner). Each choice is that sum, done: the
// reset and the sandbox's own grace after it (sendableAt), the instant the message then shows and goes at. Pure and
// value-typed, with the clock handed in.
//
// The other time worth booking is the hour before it (2026-12-28, the owner): it spends what the window would otherwise
// drop, and Claude keeps a chat's cache for an hour, so the chat it leaves is still warm when the allowance is back. It is
// counted from the send after the reset rather than from the reset, so a message booked at each finds that hour whole.

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

/** A picked instant. */
type At = Extract<SendLater, { kind: `at` }>;

/** One reset as times to send at, on either side of it, by the name Usage left gives its allowance. */
export interface ResetChoice {
    readonly label: string;
    /** An hour before `after`; absent where that has passed, or the allowance has nothing left to spend by then. */
    readonly before?: At;
    /** Once the allowance is back. */
    readonly after: At;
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
const resetsOf = ({ usage, model }: ResetFacts): readonly { readonly resetsAt: number; readonly label: string; readonly left: boolean }[] =>
    usage === undefined
        ? []
        : spendablePools(usagePools(usage)).flatMap((pool) =>
              pool.resetsAt !== undefined && pool.percent > 0 && (model === `` ? pool.gates === `all` : gatesModel(pool.gates, { id: model }))
                  ? [{ resetsAt: pool.resetsAt, label: poolRowLabel(pool), left: pool.percent < SPENT_UTILIZATION }]
                  : [],
          );

/** Whether two instants read as the same time of day: what a reader sees, types and picks by. */
export const sameMinute = (left: number, right: number): boolean => Math.floor(left / MINUTE) === Math.floor(right / MINUTE);

/** The time a minute already names, where a reset has one there: a reopen is booked as the wait it is, however it is chosen. */
export const resetSendAt = (resets: readonly ResetChoice[], at: number): At | undefined =>
    [...resets.map((reset) => reset.after), ...resets.flatMap((reset) => reset.before ?? [])].find((send) => sameMinute(send.at, at));

/**
 * The resets still ahead, soonest first, one per minute: a model's own slice that turns over with the week it is part of
 * is that week's row. A spent allowance whose reopen no pool publishes (only its refusal names it) has a row too.
 */
export const resetChoices = (facts: ResetFacts, now: number): readonly ResetChoice[] => {
    const reopensAt = facts.state === undefined ? undefined : reopensAtOf(facts.state);
    const waited = facts.heldUntil === undefined ? reopensAt : facts.heldUntil / 1_000;
    const reopen = waited === undefined ? undefined : sendableAt(waited);
    const named = resetsOf(facts).map(({ resetsAt, label, left }) => ({ at: sendableAt(resetsAt), label, left }));
    const unnamed =
        reopen === undefined || named.some(({ at }) => sameMinute(at, reopen))
            ? []
            : [{ at: reopen, label: (facts.state?.kind === `spent` ? facts.state.pool : undefined) ?? t(`chat.sendLater.allowance`), left: false }];
    // An hour before a reset is refused like any other while a spent allowance is still waited for.
    const hourBefore = (at: number): boolean => bookable(at - HOUR, now) && (reopen === undefined || at - HOUR >= reopen);
    return [...named, ...unnamed]
        .filter(({ at }, index, all) => bookable(at, now) && all.findIndex((other) => sameMinute(other.at, at)) === index)
        .toSorted((left, right) => left.at - right.at)
        .map(({ at, label, left }) => ({
            label,
            ...(left && hourBefore(at) ? { before: { kind: `at`, at: at - HOUR } } : {}),
            after: reopen !== undefined && sameMinute(at, reopen) ? { kind: `at`, at, reopen: true } : { kind: `at`, at },
        }));
};
