import type { SandboxSummary } from "@intentic/api-contract";
import { pageLeaving } from "@intentic/ui/reload-reason";
import { track } from "../../app/analytics";
import { answerOf, type SandboxAnswer } from "./wake/sandboxAnswer";

// Reaching a sandbox other than the one in front: what a failed read reports, and what a deliberate retry does about it.

// How long a failure waits before it counts. A page on its way out cuts its own requests and stream, and each cut reads
// like the sandbox going away: in the week to 2026-10-27, 201 of 245 of these reports came from pages within 100 ms of
// leaving. A page that leaves runs no more timers, so a report that waits this long is never sent from one, however it
// left: a reload, a link, a closed tab.
const SETTLE_MS = 1_000;

// How long the open sandbox has to come back by itself first. Its connection redials after 1, 2 and 4 seconds, so one cut
// stream or one missed dial is repaired inside this, the page painting its last state meanwhile: in the week to 2027-01-01
// most of these reports were such a beat, several sent by two windows of one person in the same second.
const BACK_WITHIN_MS = 10_000;

/** What the open sandbox's connection says of its failure: how it failed, and whether it has come back since. */
interface OpenConnection {
    readonly failure: string;
    readonly back: () => boolean;
}

// The words `sandbox_unreachable` has always used, and `machine-offline` for a sleeper whose computer is off.
const causeOf = (answer: SandboxAnswer): `asleep` | `machine-offline` | `starting` | `down` =>
    answer === `asleep` ? `asleep` : answer === `unwakeable` ? `machine-offline` : answer === `starting` ? `starting` : `down`;

export const createReachabilityTelemetry = (
    capture: typeof track,
    page: { readonly leaving: () => boolean; readonly later: (run: () => void, ms: number) => void } = {
        leaving: pageLeaving,
        later: (run, ms) => void setTimeout(run, ms),
    },
) => {
    // Every reader shares this session ledger: the switcher and the agents' placement menu can fail on the same box together. A box is in
    // it from its first failure, so a second one while the first waits out SETTLE_MS is not a second report.
    const reported = new Set<string>();
    return (sandbox: SandboxSummary, open?: OpenConnection): void => {
        if (reported.has(sandbox.id) || page.leaving()) {
            return;
        }
        reported.add(sandbox.id);
        // A machine that is booting is neither asleep nor broken, and counting it as down would inflate the outage rate;
        // nor is one its own computer put to sleep, which counted as down until 2026-10-29 (wake/sandboxAnswer.ts).
        const properties = {
            cause: causeOf(answerOf(sandbox, false)),
            hosted: sandbox.hosted != null,
            ...(open === undefined ? {} : { failure: open.failure }),
        };
        page.later(
            () => {
                if (page.leaving() || open?.back() === true) {
                    // Not an outage after all; if the page stays, the box's next failure is its own to report.
                    reported.delete(sandbox.id);
                    return;
                }
                capture(`sandbox_unreachable`, properties);
            },
            open === undefined ? SETTLE_MS : BACK_WITHIN_MS,
        );
    };
};
export const noteUnreachable = createReachabilityTelemetry(track);
