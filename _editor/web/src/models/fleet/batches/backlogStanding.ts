import type { BacklogPace, BacklogSummary, BacklogUntil } from "@intentic/sandbox-contract/schemas/backlogs";

// Where a list worked through in batches stands, for the card that says it: what runs now, or when the next batch does.

export type BacklogStanding =
    // `last`: no batch follows this one.
    | { readonly kind: `running`; readonly settled: number; readonly of: number; readonly last: boolean }
    | { readonly kind: `waits`; readonly at: number }
    // Between two batches of a run.
    | { readonly kind: `soon` }
    // Nothing waits; what arrives is taken by itself.
    | { readonly kind: `caughtUp` }
    | { readonly kind: `off` };

// A batch due now is told as due at the moment it was asked, and the board's clock steps by half a minute.
export const SOON_MS = 60_000;

const endsNow = (pace: BacklogPace): boolean => pace.kind === `off` || (pace.kind === `going` && pace.until?.kind === `batches` && pace.until.left <= 1);

export const standingOf = ({ batchNow, pace, counts, nextAt }: BacklogSummary, now: number): BacklogStanding => {
    if (batchNow.length > 0) {
        const settled = batchNow.filter(({ state }) => state !== `working` && state !== `waiting`).length;
        return { kind: `running`, settled, of: batchNow.length, last: endsNow(pace) };
    }
    if (nextAt !== undefined && nextAt - now > SOON_MS) {
        return { kind: `waits`, at: nextAt };
    }
    if (nextAt !== undefined) {
        return { kind: `soon` };
    }
    return pace.kind === `off` || counts.waiting > 0 ? { kind: `off` } : { kind: `caughtUp` };
};

/** Whether it is work under way, drawn in Active below its working turns; anything else it does by itself is up next. */
export const underWay = (standing: BacklogStanding): boolean => standing.kind === `running` || standing.kind === `soon`;

/** Whether the board draws it at all: a list switched off with nothing in line has nothing to say, and none to press. */
export const onBoard = ({ pace, counts, batchNow }: BacklogSummary): boolean => pace.kind !== `off` || counts.waiting > 0 || batchNow.length > 0;

/** How many items are left to where the run ends: a month's end leaves out what came after it. */
export const leftOf = ({ pace, counts, months }: BacklogSummary): number => {
    const last = pace.kind === `going` && pace.until?.kind === `month` ? pace.until.month : undefined;
    // A month's `waiting` holds the batch being worked on too.
    return last === undefined ? counts.waiting : Math.max(0, months.reduce((sum, { month, waiting }) => sum + (month <= last ? waiting : 0), 0) - counts.working);
};

/** A moment inside a month ("2026-07") that is that month on every clock. */
export const monthAt = (month: string): number => Date.parse(`${month}-15T12:00:00Z`);

export type UntilKind = BacklogUntil[`kind`] | `stopped`;
export const untilKind = (until: BacklogUntil | undefined): UntilKind => until?.kind ?? `stopped`;

/** The pace a press on Off, Daily or Keep going sets, with the hour or the end it last had where it is that one already. */
const DAILY_AT = `08:00`;
export const paceOf = (kind: BacklogPace[`kind`], now: BacklogPace): BacklogPace => {
    if (kind === now.kind) {
        return now;
    }
    return kind === `daily` ? { kind, at: DAILY_AT } : { kind };
};
