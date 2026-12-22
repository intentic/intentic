// automation axes: every kind of work that starts by itself, read on the same three questions
import type { Automation, Trigger } from "./automations.js";

// ONE AUTOMATION, WHATEVER ARMED IT. A saved automation (.intentic/config/automations.json), a condition watch an agent
// armed on its own conversation (`mcp__watch__start`), a loop (`agents loop`, a composer's loop badge) and a gated chain
// of steps (a workflow a CI pipeline calls) are stored in four places and started four ways, but each answers the same
// three questions: when it acts, what runs when it does, and how long it keeps doing so. This is that reading, computed
// from what each one stores rather than stored itself, so no stored format changed for it (2026-12-19). It sits beside
// the automation schemas it reads, on the extension wire since extension API 2.84.0 (_shared/extension-api/src/wire.ts):
// the Automations extension reads it, and puts the axes into words itself (its axes/axesWords.ts). The seed skill says
// every kind in the same words.

// When it acts: on a clock; on an event (a webhook call, a pipeline, something done in the workspace); on an arrival (a
// message through a connection); once a check passes (a guard, a ready-made source, a watch's command); or round after
// round until its goal is met.
export type AutomationWhen = "schedule" | "event" | "arrival" | "condition" | "until-done";

// What runs: a new agent; a conversation that already exists, carried on (the one that armed it, for a watch or a
// loop); a chain of steps (a designed workflow, each step a session handing its declared output to the next); only a
// notification to the owner. `extension` is an extension's own handler, no model at all, which only that extension
// saves for itself.
export type AutomationRuns = "agent" | "conversation" | "steps" | "notify" | "extension";

// How long it keeps doing so: one moment and done; until it first fires (a watch waiting on one thing, a loop on its
// goal); or for as long as it stays switched on.
export type AutomationLasts = "once" | "until-fires" | "forever";

export interface AutomationAxes {
    readonly when: AutomationWhen;
    readonly runs: AutomationRuns;
    readonly lasts: AutomationLasts;
    // The latest it lasts, in milliseconds, when something bounds it: a saved watch's `expiresAt`, a condition watch's
    // deadline. Absent when only firing (or nobody) ends it.
    readonly endsAt?: number;
}

const WHEN_OF_TRIGGER = {
    schedule: "schedule",
    once: "schedule",
    event: "event",
    workspace: "event",
    listener: "arrival",
} as const satisfies Record<Trigger["kind"], AutomationWhen>;

/**
 * A saved automation on the three axes. A clock that only paces a check (a guard or a ready-made source on a schedule)
 * acts when the check passes, so its `when` is the condition; a check on an arrival or an event only narrows it, and
 * keeps the trigger's own answer.
 */
export const automationAxes = (automation: Pick<Automation, "trigger" | "guard" | "source" | "until" | "expiresAt" | "target">): AutomationAxes => {
    const clocked = WHEN_OF_TRIGGER[automation.trigger.kind] === "schedule";
    const checked = automation.guard !== undefined || automation.source !== undefined;
    const axes: AutomationAxes = {
        when: clocked && checked ? "condition" : WHEN_OF_TRIGGER[automation.trigger.kind],
        // A person's assistant is a conversation that already exists, or is opened as one.
        runs: automation.target?.kind === "assistant" ? "conversation" : (automation.target?.kind ?? "agent"),
        lasts: automation.trigger.kind === "once" ? "once" : automation.until === "first-fire" ? "until-fires" : "forever",
    };
    return automation.expiresAt === undefined ? axes : { ...axes, endsAt: automation.expiresAt };
};

/** A condition watch an agent armed on its own conversation (`mcp__watch__start`): it wakes that conversation once, by its
 *  deadline at the latest. `once`: a time it set itself (`mcp__watch__later`), which is a clock and no check. */
export const conditionWatchAxes = (watch: { readonly deadlineAt: number; readonly once?: true | undefined }): AutomationAxes =>
    watch.once === true
        ? { when: "schedule", runs: "conversation", lasts: "once", endsAt: watch.deadlineAt }
        : { when: "condition", runs: "conversation", lasts: "until-fires", endsAt: watch.deadlineAt };

/** A loop (`agents loop`, a composer's loop badge): its conversation again, round after round, until its goal is met or a ceiling stops it. */
export const LOOP_AXES: AutomationAxes = { when: "until-done", runs: "conversation", lasts: "until-fires" };
