import { t } from "@intentic/ui/i18n";
import { formatAge, formatRemaining, formatReset, type PlanHeadroom, type PlanLimitPool, spendablePools } from "./usageStatus";
import { formatRunOut, poolPace } from "../capacity/usagePace";

// The words a plan-limit reading is read out in, beside its meters: when each pool moves, and the whole reading as one
// sentence for a screen reader.

// The line under a pool saying when it moves: its reset, or, for a pool whose window closed since it was read, that it
// reset then and has not been read since. Undefined when the plan publishes neither.
// A pool the provider stopped reporting says so first: its figure is the last one given, not a reading.
export const poolResetNote = (pool: Pick<PlanLimitPool, `resetsAt` | `lapsedAt` | `missingSince`>): string | undefined => {
    if (pool.missingSince !== undefined) {
        return t(`common.usageRing.missing`, { since: formatReset(pool.missingSince) });
    }
    if (pool.lapsedAt !== undefined) {
        return t(`common.usageRing.lapsed`, { resetsAt: formatReset(pool.lapsedAt) });
    }
    return pool.resetsAt === undefined ? undefined : t(`common.usageRing.resets`, { resetsAt: formatReset(pool.resetsAt) });
};

/**
 * The one thing worth a line of its own under a limit's bar: that it runs dry before it resets at this pace, or that the
 * provider stopped reporting it, so its figure is the last one given. Undefined for a limit its figures say all of.
 */
export const poolNote = (pool: PlanLimitPool): { readonly text: string; readonly tone: string } | undefined => {
    const runsOutAt = poolPace(pool)?.runsOutAt;
    if (runsOutAt !== undefined) {
        return { text: t(`common.usageRing.runsOut`, { when: formatRunOut(runsOutAt) }), tone: `text-warning` };
    }
    return pool.missingSince === undefined ? undefined : { text: poolResetNote(pool) ?? ``, tone: `text-subtle` };
};

// Same breakdown as one sentence: the ring's accessible name, since a screen reader has no hover to reach the
// card. Lists every pool a turn could spend (a single number can't say which is binding), reset in parens.
export const usageDetail = (headroom: PlanHeadroom): string =>
    [
        ...spendablePools(headroom.pools).map(
            (pool) => {
                const runsOutAt = poolPace(pool)?.runsOutAt;
                const notes = [runsOutAt === undefined ? undefined : t(`common.usageRing.runsOut`, { when: formatRunOut(runsOutAt) }), poolResetNote(pool)]
                    .filter((note) => note !== undefined)
                    .join(`, `);
                return `${pool.label} ${formatRemaining(pool.percent, headroom.stale)}${notes === `` ? `` : ` (${notes})`}`;
            },
        ),
        ...(headroom.unmetered === undefined ? [] : [t(`common.usageRing.unmetered`, { model: headroom.unmetered })]),
        ...(headroom.contradicted === undefined ? [] : [t(`common.usageRing.contradicted`, { model: headroom.contradicted })]),
        t(`chat.usageStatus.measured`, { age: formatAge(headroom.measuredAt) }),
    ].join(` · `);
