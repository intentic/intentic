import { nextBookedSendAt } from "../agent/run/turn/booked-release.js";
import { nextSetTimeAt } from "../agent/verification/watchers.js";
import { nextApprovedAt } from "../approvals/approvals-executor.js";
import { nextCountdownWakeAt, nextCronWakeAt, nextListenerLookAt, nextOneTimeWakeAt } from "../automations/scheduler.js";
import type { Services } from "../composition.js";
import { nextPromisedWorkAt } from "../seams/restart/work-holds.js";

// WHAT THE SANDBOX PROMISED FOR LATER, ONE LIST (2026-10-12). Every clock here starts something on a moment somebody was
// promised: the automations tick (a one-time wake, a cron, a held wake's countdown), the held-turn pass and the conversations' bookings
// (a person's scheduled send, a spent allowance's resend at its reset), the approvals executor (an approved post at its
// date), and (2026-12-23) the times agents set themselves and the work an extension promised (`api.work.at`).
// Two places summed them by hand, idle-stop's and the automatic update's, and the approvals executor was in neither,
// so a sandbox could stop for idleness minutes before an approved post was due and post it whenever somebody next visited.
// A clock that promises a moment is added HERE, with a reader its own module owns, and both consumers see it.
//
// An armed watch on a condition (agent/verification/watchers.ts) is not on this list: it has no moment, it polls, so it is
// work in flight rather than a promise (bootstrap/working-now.ts holds the machine for as long as one is armed).

// - idle-stop: a promise due within NOT_WORTH_SLEEPING_MS holds the hosted machine up; a later one is saved as the
//   platform's durable alarm before it stops (system/sleep/idle-stop.ts, hosted-sleep.ts).
// - restart: this container restarts for an automatic update, and waits for a quiet moment before a promised one.
// - sleep: the computer this sandbox runs on puts it to sleep and sets an alarm for the soonest of these, started again
//   ahead of it (ic's `sandbox sleep` and `sandbox wakes`, 2026-10-18), read off the work signal's `nextWakeAt`.
type WakePurpose = "idle-stop" | "restart" | "sleep";

interface PromisedWake {
    // Which questions this wake answers. A difference between purposes is stated here, in one place, so it is a decision.
    readonly holds: readonly WakePurpose[];
    // The moment of the soonest one (ms), or undefined for none.
    readonly nextAt: (services: Services) => Promise<number | undefined>;
}

const EVERY: readonly WakePurpose[] = ["idle-stop", "restart", "sleep"];
// Kept on file by whoever set it and set again as the daemon comes back, so a restart loses nothing and does not wait for
// it: one set again every few minutes (an agent's follow-ups, a repair's retries) would hold an update off for as long as
// that went on.
const SLEEPS: readonly WakePurpose[] = ["idle-stop", "sleep"];

// The readers that answer 0 for none (the automations' and the bookings') are read as the numbers they are.
const instant = async (read: Promise<number>): Promise<number | undefined> => {
    const at = await read;
    return at > 0 ? at : undefined;
};

const PROMISED_WAKES: readonly PromisedWake[] = [
    { holds: EVERY, nextAt: (services) => instant(nextOneTimeWakeAt(services)) },
    // A scheduled message, or a held turn booked for its allowance's reset.
    { holds: EVERY, nextAt: (services) => instant(nextBookedSendAt(services)) },
    { holds: EVERY, nextAt: (services) => nextApprovedAt(services) },
    { holds: EVERY, nextAt: (services) => instant(nextCountdownWakeAt(services)) },
    { holds: EVERY, nextAt: (services) => instant(nextCronWakeAt(services)) },
    // A backlog's next batch, kept on its ledger, so one a restart passed runs as the sandbox is back.
    { holds: SLEEPS, nextAt: (services) => services.backlogs.nextAt() },
    // The night's agents, where any finding waits for them.
    { holds: SLEEPS, nextAt: (services) => services.findings.nextAt() },
    { holds: SLEEPS, nextAt: () => Promise.resolve(nextSetTimeAt()) },
    { holds: SLEEPS, nextAt: () => Promise.resolve(nextPromisedWorkAt()) },
    // Mail its owner lets wait: always a while off, so it holds no restart, and a hosted machine never stayed up to hear it.
    { holds: ["sleep"], nextAt: (services) => instant(nextListenerLookAt(services)) },
];

/** The soonest moment of `purpose` anything promised (ms), or undefined when nothing is. */
export const nextPromisedWake = async (services: Services, purpose: WakePurpose): Promise<number | undefined> => {
    const asked = PROMISED_WAKES.filter((wake) => wake.holds.includes(purpose));
    const moments = (await Promise.all(asked.map((wake) => wake.nextAt(services)))).filter((at): at is number => at !== undefined);
    return moments.length === 0 ? undefined : Math.min(...moments);
};
