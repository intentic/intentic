import { sandboxNoticeOf } from "@intentic/sandbox-contract/events/sandbox-notice";
import { TURN_TIME_PARTS, type TurnTime, type TurnTimePart, type TurnTimeParts } from "@intentic/sandbox-contract/time/turn-time";

/* WHERE A TURN'S TIME WENT, as its receipt draws it (NoticeReceipt). The sandbox says it at the end of every run of a
   minute or more, in a `timeSpent` row (the contract's time/turn-time.ts): the run's wall time and the part each thing
   that held it took. A turn a re-run carried on from holds one row per run, so the receipt adds them up. */

/** A turn's time: its wall time and each part's, in milliseconds, a part that took none left out. */
export type TimeSpent = Pick<TurnTime, `wallMs` | `parts`>;

/** One slice of the split: a part, or the small parts folded into one (`other`, naming what it holds). */
export interface TimeSlice {
    readonly part: TurnTimePart | `other`;
    readonly ms: number;
    // Of the turn's wall time, 0 to 1.
    readonly share: number;
    // The parts an `other` slice holds, largest first; empty for a part's own slice.
    readonly folded: readonly TurnTimePart[];
}

/** Whether a row says where its run's time went. */
export const isTimeSpent = (row: { readonly noticeCode?: { readonly code: string } | undefined }): boolean => row.noticeCode?.code === `timeSpent`;

/** What a turn's `timeSpent` rows say together, each run's time added up; undefined when none says. */
export const timeSpentOf = (rows: readonly Parameters<typeof sandboxNoticeOf>[0][]): TimeSpent | undefined => {
    let wallMs = 0;
    const parts = { model: 0, provider: 0, commands: 0, memory: 0, delegated: 0, person: 0, tools: 0, sandbox: 0 } satisfies Record<TurnTimePart, number>;
    let said = false;
    for (const row of rows) {
        const notice = sandboxNoticeOf(row);
        if (notice?.code !== `timeSpent`) {
            continue;
        }
        said = true;
        wallMs += notice.params.wallMs;
        for (const part of TURN_TIME_PARTS) {
            parts[part] += notice.params[part] ?? 0;
        }
    }
    if (!said) {
        return undefined;
    }
    const kept: TurnTimeParts = {};
    for (const part of TURN_TIME_PARTS) {
        if (parts[part] > 0) {
            kept[part] = parts[part];
        }
    }
    return { wallMs, parts: kept };
};

/** Whether two turns' time reads the same, so a receipt that did not change is handed back as it was. */
export const sameTimeSpent = (left: TimeSpent | undefined, right: TimeSpent | undefined): boolean =>
    left === right ||
    (left !== undefined && right !== undefined && left.wallMs === right.wallMs && TURN_TIME_PARTS.every((part) => left.parts[part] === right.parts[part]));

// Under this share of the turn a part is folded in with the other small ones, as the sandbox's own sentence leaves it out.
const LEAST = 0.05;

/**
 * The split as slices, largest first, the parts under a twentieth of the turn folded into one `other` slice at the end.
 * A lone small part keeps its own name: folding one part into "other" would only hide what it was.
 */
export const timeSlicesOf = (time: TimeSpent, least = LEAST): readonly TimeSlice[] => {
    const wall = Math.max(time.wallMs, 1);
    const taken = TURN_TIME_PARTS.flatMap((part) => {
        const ms = time.parts[part] ?? 0;
        return ms > 0 ? [{ part, ms, share: ms / wall, folded: [] }] : [];
    }).sort((a, b) => b.ms - a.ms);
    const small = taken.filter((slice) => slice.share < least);
    if (small.length < 2) {
        return taken;
    }
    const ms = small.reduce((sum, slice) => sum + slice.ms, 0);
    return [...taken.filter((slice) => slice.share >= least), { part: `other`, ms, share: ms / wall, folded: small.map((slice) => slice.part) }];
};
