import { onTallyStarted, requestsTallied, takeRequestTally } from "./perf";

// HOW MANY DAEMON CALLS THIS WINDOW MAKES, AND FOR WHAT. Said once per period from every window, labelled with the
// window's kind (lib/windows/windowRole.ts), so "the editor feels slow with two windows open" can be answered from the
// record: which window asks for what, how often, and whether a change cut it.

// Longer than client diagnostics forget a quiet kind (clientDiagnostics.ts, FORGET_AFTER_MS: ten minutes), so every
// report arrives whole, with its fields, instead of being folded into a repeat count after the third.
const REPORT_EVERY_MS = 11 * 60_000;

// Routes named in a report, most-called first; the rest are counted in the total.
const NAMED_ROUTES = 8;

export type ReportFields = Record<string, string | number | boolean>;

/** One period's report from a tally: none for a period without a single call. */
export const requestRateFields = (tally: ReadonlyMap<string, number>, periodMs: number, window: string): ReportFields | undefined => {
    const requests = [...tally.values()].reduce((sum, count) => sum + count, 0);
    if (requests === 0) {
        return undefined;
    }
    const minutes = periodMs / 60_000;
    return {
        window,
        minutes: Math.round(minutes * 10) / 10,
        requests,
        perMinute: Math.round((requests / minutes) * 10) / 10,
        routes: [...tally.entries()]
            .toSorted(([, a], [, b]) => b - a)
            .slice(0, NAMED_ROUTES)
            .map(([route, count]) => `${route} ×${count}`)
            .join(`, `),
    };
};

export interface RequestRateReports {
    // The window went out of sight: the period ends now, reported, and a call made out of sight starts none.
    readonly hidden: () => void;
    // Seen again: calls made out of sight start the next period, which reports them with what follows.
    readonly shown: () => void;
}

/**
 * Reports this window's calls a period after the first of them, and again for each period after another one is made;
 * `context` adds what the window knows about itself then. A period starts with its first call, so a window making none
 * arms nothing: it ran an eleven-minute clock forever instead, hidden or not, to find most periods empty (2026-12-07). The
 * report's own delivery is not a daemon call this tallies (clientReport.ts), so a report never starts the next period.
 * Out of sight none runs: the period is said on the way out, and what the window still asks while hidden (its presence
 * going away) waits in the tally until it is seen again.
 */
export const startRequestRateReports = (window: string, context: () => ReportFields, report: (fields: ReportFields) => void): RequestRateReports => {
    takeRequestTally();
    let period: { readonly since: number; readonly timer: ReturnType<typeof setTimeout> } | undefined;
    let outOfSight = false;
    const close = (since: number): void => {
        clearTimeout(period?.timer);
        period = undefined;
        const fields = requestRateFields(takeRequestTally(), Date.now() - since, window);
        if (fields !== undefined) {
            report({ ...fields, ...context() });
        }
    };
    const open = (): void => {
        if (period !== undefined || outOfSight) {
            return;
        }
        const since = Date.now();
        // allow(product-polling): one report a period after the first call of it (a deadline, armed by that call), so a window that makes none arms nothing; none out of sight
        period = { since, timer: setTimeout(() => close(since), REPORT_EVERY_MS) };
    };
    onTallyStarted(open);
    return {
        hidden: () => {
            outOfSight = true;
            if (period !== undefined) {
                close(period.since);
            }
        },
        shown: () => {
            outOfSight = false;
            if (requestsTallied()) {
                open();
            }
        },
    };
};
