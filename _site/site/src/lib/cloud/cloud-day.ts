// The day /cloud/ draws, worked out from the sleep rules the machine keeps (`hosted` in site-content) rather than typed:
// when each stretch ends, what every ten minutes of it was, and how long the machine was awake in all. Pure, so the
// drawing, its text equivalent and the tests read the same values.
import type { AwakeStretch, DayMoment } from "@intentic/site-content/machines/cloud";
import { hosted } from "@intentic/site-content/hosted";

export const DAY_MINUTES = 24 * 60;
/** One bar of the drawing, in minutes. */
export const TICK_MINUTES = 10;

/** What the machine is doing: somebody is there, agents work alone, it waits out its quiet minutes, or it sleeps. */
export type DayPhase = "person" | "agents" | "idle" | "asleep";

/** When the stretch's last reason to be awake ends: the person's leaving or the last agent's finish. */
const quietFrom = (stretch: AwakeStretch): number => Math.max(stretch.workUntil, stretch.personUntil ?? 0);

/** When the machine sleeps again: the full quiet window after a person, the short one after a wake nobody was there for. */
export const sleepsAt = (stretch: AwakeStretch): number =>
    quietFrom(stretch) + (stretch.wokenBy === "person" ? hosted.idleStopMinutes : hosted.wakeGraceMinutes);

/** The phase at one minute of the day. */
export const phaseAt = (stretches: readonly AwakeStretch[], minute: number): DayPhase => {
    const stretch = stretches.find((candidate) => minute >= candidate.from && minute < sleepsAt(candidate));
    if (stretch === undefined) {
        return "asleep";
    }
    if (stretch.personUntil !== undefined && minute < stretch.personUntil) {
        return "person";
    }
    return minute < stretch.workUntil ? "agents" : "idle";
};

/** The day as bars, each the phase its ten minutes held most of. */
export const dayTicks = (stretches: readonly AwakeStretch[]): DayPhase[] =>
    Array.from({ length: DAY_MINUTES / TICK_MINUTES }, (_, tick) => {
        const held = new Map<DayPhase, number>();
        for (let minute = tick * TICK_MINUTES; minute < (tick + 1) * TICK_MINUTES; minute += 1) {
            const phase = phaseAt(stretches, minute);
            held.set(phase, (held.get(phase) ?? 0) + 1);
        }
        return [...held].reduce((most, next) => (next[1] > most[1] ? next : most))[0];
    });

/** Minutes awake in the day, which is what spends a plan's hours. */
export const awakeMinutes = (stretches: readonly AwakeStretch[]): number =>
    stretches.reduce((total, stretch) => total + sleepsAt(stretch) - stretch.from, 0);

/** The minute a moment stands at, from the stretch it names. */
export const momentAt = (stretches: readonly AwakeStretch[], moment: DayMoment): number => {
    const stretch = stretches[moment.stretch];
    if (stretch === undefined) {
        throw new Error(`The day's moment "${moment.id}" names stretch ${moment.stretch}, and there are ${stretches.length}.`);
    }
    if (moment.edge === "before") {
        const earlier = stretches[moment.stretch - 1];
        return earlier === undefined ? 0 : sleepsAt(earlier);
    }
    if (moment.edge === "wakes") {
        return stretch.from;
    }
    return moment.edge === "leaves" ? (stretch.personUntil ?? stretch.workUntil) : sleepsAt(stretch);
};

/** 555 → "09:15". */
export const clock = (minute: number): string => `${String(Math.floor(minute / 60)).padStart(2, "0")}:${String(minute % 60).padStart(2, "0")}`;

/** 330 → "5 h 30 min"; a whole hour drops its minutes. */
export const duration = (minutes: number): string => {
    const hours = Math.floor(minutes / 60);
    const rest = minutes % 60;
    return [hours > 0 ? `${hours} h` : "", rest > 0 ? `${rest} min` : ""].filter((part) => part !== "").join(" ") || "0 min";
};
