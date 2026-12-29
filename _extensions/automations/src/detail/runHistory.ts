import type { AutomationRun } from "@intentic/sandbox-contract/schemas/automations";
import { t } from "../i18n.js";

// The run ledger as somebody reads it: what each run came to, and a run that says just what the one before it said is the
// same news, so consecutive repeats are one entry with a count. Twelve nights of "guard found nothing", or one error
// five times over, would otherwise push everything else out of view.

/** How a run ended, in a word, on the row and in its history. */
export const outcomeVerb = (outcome: AutomationRun[`outcome`]): string =>
    ({
        completed: t(`automationRow.outcome.ran`),
        error: t(`automationRow.outcome.failed`),
        skipped: t(`automationRow.outcome.skipped`),
        // Not "failed": the sandbox restarted under it before the run reached its own outcome.
        interrupted: t(`automationRow.outcome.cutOff`),
        // Not "failed" either: refused for a spent allowance, and moved on or booked again by the sandbox itself.
        carried: t(`automationRow.outcome.carriedOn`),
    })[outcome];

export interface RunEntry {
    readonly outcome: AutomationRun[`outcome`];
    // What it came to: its agent's closing words, or whom a notification reached. Undefined for one that says nothing of itself.
    readonly words: string | undefined;
    // Why it did not get that far, in the sandbox's words.
    readonly reason: string | undefined;
    // The newest run of the entry: when it was, and the conversation a press opens.
    readonly newest: AutomationRun;
    readonly oldestAt: number;
    readonly count: number;
}

// Newest first in, newest first out, as the ledger keeps them.
export const runEntries = (runs: readonly AutomationRun[]): RunEntry[] => {
    const entries: RunEntry[] = [];
    for (const run of runs) {
        const last = entries.at(-1);
        const words = run.said ?? (run.outcome === `completed` ? run.detail : undefined);
        const reason = run.outcome === `completed` ? undefined : run.detail;
        if (last !== undefined && last.outcome === run.outcome && last.words === words && last.reason === reason) {
            entries[entries.length - 1] = { ...last, oldestAt: run.at, count: last.count + 1 };
        } else {
            entries.push({ outcome: run.outcome, words, reason, newest: run, oldestAt: run.at, count: 1 });
        }
    }
    return entries;
};

/**
 * The runs the page has not said yet, under what it says over them: the failure its strip opens with, as often as it
 * repeated, and the runs of a watch that found just what it still waits for.
 */
export const unsaidRuns = (runs: readonly AutomationRun[], failure: AutomationRun | undefined, standing: string | undefined): readonly AutomationRun[] => {
    const from = failure === undefined ? 0 : runs.findIndex(({ outcome, detail }) => outcome !== `error` || detail !== failure.detail);
    const after = from === -1 ? [] : runs.slice(from);
    return standing === undefined ? after : after.filter(({ outcome, detail }) => outcome !== `skipped` || detail !== standing);
};

// How many of the newest runs failed in a row, for the callout over a failing automation: one failure is a blip, five
// in a row is a job that has stopped working. A run the sandbox carried on by itself is passed over, as the daemon's
// own count does (automations-store.ts consecutiveFailures).
export const failureStreak = (runs: readonly AutomationRun[]): number => {
    let failures = 0;
    for (const run of runs) {
        if (run.outcome === `carried`) {
            continue;
        }
        if (run.outcome !== `error`) {
            break;
        }
        failures += 1;
    }
    return failures;
};
