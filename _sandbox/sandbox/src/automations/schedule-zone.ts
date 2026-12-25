import { asZone, cronOptions, UTC, type Zone } from "@intentic/sandbox-contract/time/zone";
import { Cron } from "croner";
import type { Services } from "../composition.js";
import type { AutomationRecord } from "./automations-store.js";

// WHICH CLOCK A CRON IS READ ON. The daemon's container runs UTC and the person who typed "20:43" almost never does,
// so every croner call in this tree goes through one of these two rather than letting the process's own zone answer by
// default — which is what it does for a bare `new Cron(expr)`, silently, with a plausible-looking result. And, read on
// that clock, when the schedules next come due (below).

/**
 * The sandbox's zone of record. UTC when nobody has set one, which is a real answer rather than a guess: a sandbox
 * whose owner has never said where they are has no better information, and every screen that shows a schedule says
 * which clock it is on, so the owner can see the assumption instead of discovering it two hours late.
 */
export const sandboxZone = async (services: Pick<Services, "sandboxSettings">): Promise<Zone> => asZone((await services.sandboxSettings.get()).timezone) ?? UTC;

/**
 * The clock one automation's cron is meant on: its own override first, the sandbox's setting behind it. An id the
 * schema let through but ICU no longer knows (a zone retired between two releases) falls back rather than throwing —
 * an automation with a stale zone should fire an hour out, not take the tick down with it.
 */
export const zoneOf = (trigger: { readonly tz?: string | undefined }, sandbox: Zone): Zone => asZone(trigger.tz) ?? sandbox;

// When this automation is next due after `after`, or undefined for one no clock drives (a webhook, a listener, a workspace
// event) and one switched off. An invalid cron can only come from a hand-edited manifest — upsert rejects it — and reads as
// no next run, silencing its own automation rather than failing whatever asked.
// A one-time wake answers its own moment even once that moment is past: the tick fires an overdue one rather than
// dropping it, so "due" stays the truth right up until it fires.
// `sandbox` is the zone of record the automation's own `tz` overrides; it is a parameter rather than a read, so this
// stays pure and every caller has to have decided which clock it means.
export const nextRunOf = (automation: Pick<AutomationRecord, "enabled" | "trigger">, sandbox: Zone, after: number = Date.now()): number | undefined => {
    const { enabled, trigger } = automation;
    if (!enabled || (trigger.kind !== "once" && trigger.kind !== "schedule")) {
        return undefined;
    }
    if (trigger.kind === "once") {
        return trigger.at;
    }
    try {
        return new Cron(trigger.cron, cronOptions(zoneOf(trigger, sandbox))).nextRun(new Date(after))?.getTime();
    } catch {
        // allow(silent-catch): a cron that doesn't parse has no next run.
        return undefined;
    }
};

// The soonest moment still ahead of `after` that any of these come due, for the timer that fires it on the moment.
export const nextDueAfter = (automations: readonly AutomationRecord[], after: number, sandbox: Zone): number | undefined =>
    soonest(automations.flatMap((automation) => nextRunOf(automation, sandbox, after) ?? []).filter((at) => at > after));

/** The earliest of these moments, undefined when there is none. */
export const soonest = (moments: readonly number[]): number | undefined => (moments.length === 0 ? undefined : Math.min(...moments));
