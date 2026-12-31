import type { ChatMessage, ChatTurn } from "./transcript";

/* WHEN THINGS IN A TRANSCRIPT HAPPENED, read off the stamps the sandbox left on its rows (the owner's pick, 2026-12-31: on
   hover, "least clutter", with the time marks on the bands "we already keep dotted"). Every row tells its own moment to a
   pointer resting on it (ChatClock); at rest a time stands only in the dotted bands a run of steps already draws
   (ChatSpineWash), and only once enough of it has passed to be worth saying. Rows recorded before they were stamped have no
   moment, and say nothing. */

// When the last of a row's calls ended, or started where it never did.
const stepsEndOf = (row: ChatMessage): number | undefined => {
    let end: number | undefined;
    for (const { startedAt, endedAt } of row.tools ?? []) {
        const at = endedAt ?? startedAt;
        if (at !== undefined && (end === undefined || at > end)) {
            end = at;
        }
    }
    return end;
};

// A call that opened its row is stamped in the same breath as the row; one after the row's words is not.
const SAME_MOMENT_MS = 100;
const openedOnSteps = (row: ChatMessage): boolean =>
    (row.thinking ?? ``) !== `` || (row.tools?.[0]?.startedAt ?? Number.POSITIVE_INFINITY) - (row.openedAt ?? 0) < SAME_MOMENT_MS;

/**
 * When a row said what it says: a prompt was sent, the agent's words began, a card was raised. A row recorded before its
 * words were stamped has them at the end of the steps that led to them, which is no later than they came.
 */
export const saidAtOf = (row: ChatMessage): number | undefined =>
    row.sentAt ?? row.saidAt ?? (row.role === `assistant` && openedOnSteps(row) ? (stepsEndOf(row) ?? row.openedAt) : row.openedAt);

export interface TimeSpan {
    readonly from: number;
    readonly to: number;
}

/** What a band of steps says: when the row it led to came, which row that is, and whether it says so at rest. */
export interface BandTime {
    readonly id: number;
    readonly at: number | undefined;
    readonly marked: boolean;
}

/** The time a stretch of steps took, over the rows that hold them: from the first one opening to what they led to, `until`. */
export const stepsSpanOf = (rows: readonly ChatMessage[], until?: number): TimeSpan | undefined => {
    const from = rows.find((row) => row.openedAt !== undefined)?.openedAt;
    if (from === undefined) {
        return undefined;
    }
    return { from, to: rows.reduce((latest, row) => Math.max(latest, saidAtOf(row) ?? latest), Math.max(from, until ?? from)) };
};

// How much time passes between two marks: near enough to place any row by the mark above it, too far apart to be a column.
const MARK_EVERY_MS = 5 * 60_000;

/**
 * The bands that say their time at rest, out of the rows the bands lead to (stepGroups.ts bandsOf), by those rows' ids: the
 * first, and then each one five minutes or more from the last time said.
 */
export const timeMarksOf = (bands: readonly ChatMessage[]): ReadonlySet<number> => {
    const marks = new Set<number>();
    let last: number | undefined;
    for (const row of bands) {
        const at = saidAtOf(row);
        if (at !== undefined && (last === undefined || Math.abs(at - last) >= MARK_EVERY_MS)) {
            marks.add(row.id);
            last = at;
        }
    }
    return marks;
};

/**
 * When a turn ended, as near as its record says: the last thing its agent did, its runs' length counted from the prompt,
 * or the row the sandbox writes as it settles. Each is no later than the end, so the latest is the nearest.
 */
export const turnEndOf = (turn: ChatTurn, runsMs: number | undefined): number | undefined => {
    const sent = turn.messages[0]?.sentAt;
    const ends = turn.messages.flatMap((row) => {
        const settles = row.noticeCode?.code === `timeSpent` || row.noticeCode?.code === `stopped`;
        return row.role === `assistant` || settles ? [saidAtOf(row), stepsEndOf(row)] : [];
    });
    const known = [...ends, sent === undefined || runsMs === undefined ? undefined : sent + runsMs].filter((at) => at !== undefined);
    return known.length === 0 ? undefined : Math.max(...known);
};
