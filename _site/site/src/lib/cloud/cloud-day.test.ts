import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { HOSTED_TIERS } from "@intentic/constants";
import { repoRoot } from "@intentic/constants/node";
import { cloudDay } from "@intentic/site-content/machines/cloud";
import { hosted } from "@intentic/site-content/hosted";
import { DAYS_A_MONTH, monthlyHours, sizeFor, WEEKDAYS_A_MONTH } from "./awake-hours";
import { awakeMinutes, clock, DAY_MINUTES, dayTicks, duration, momentAt, phaseAt, sleepsAt, TICK_MINUTES } from "./cloud-day";

const { stretches, moments } = cloudDay;

describe("the cloud page's day", () => {
    it("sleeps a full quiet window after a person, and the short one after a wake nobody was there for", () => {
        expect(sleepsAt({ wokenBy: "person", from: 0, personUntil: 30, workUntil: 60 })).toBe(60 + hosted.idleStopMinutes);
        expect(sleepsAt({ wokenBy: "person", from: 0, personUntil: 90, workUntil: 60 })).toBe(90 + hosted.idleStopMinutes);
        expect(sleepsAt({ wokenBy: "event", from: 0, workUntil: 60 })).toBe(60 + hosted.wakeGraceMinutes);
    });

    it("keeps the grace the sandbox keeps", () => {
        const source = readFileSync(resolve(repoRoot(import.meta.url), "_sandbox/sandbox/src/system/sleep/idle-stop.ts"), "utf8");
        expect(source).toContain(`ALARM_GRACE_MS = ${hosted.wakeGraceMinutes} * 60_000`);
    });

    it("never overlaps two stretches, and ends inside the day", () => {
        stretches.slice(1).forEach((stretch, index) => expect(stretch.from).toBeGreaterThanOrEqual(sleepsAt(stretches[index] as typeof stretch)));
        expect(sleepsAt(stretches.at(-1) as (typeof stretches)[number])).toBeLessThanOrEqual(DAY_MINUTES);
    });

    it("draws as many awake bars as the day has awake minutes", () => {
        const ticks = dayTicks(stretches);
        expect(ticks).toHaveLength(DAY_MINUTES / TICK_MINUTES);
        expect(ticks.filter((phase) => phase !== "asleep").length * TICK_MINUTES).toBe(awakeMinutes(stretches));
    });

    it("names each moment where the machine changes", () => {
        const minutes = moments.map((moment) => momentAt(stretches, moment));
        expect(minutes).toEqual([...minutes].sort((a, b) => a - b));
        for (const [index, moment] of moments.entries()) {
            const minute = minutes[index] as number;
            // Midnight is the drawing's own edge: the machine was asleep the minute before it too.
            if (minute === 0) {
                continue;
            }
            expect([moment.id, phaseAt(stretches, minute - 1)]).not.toEqual([moment.id, phaseAt(stretches, minute)]);
        }
        expect(() => momentAt(stretches, { id: "x", title: "", line: "", stretch: 9, edge: "wakes" })).toThrow("names stretch 9");
    });

    it("starts a sleep where the stretch before it ended, or at midnight", () => {
        const night = { id: "x", title: "", line: "", edge: "before" } as const;
        expect(momentAt(stretches, { ...night, stretch: 0 })).toBe(0);
        expect(momentAt(stretches, { ...night, stretch: 2 })).toBe(sleepsAt(stretches[1] as (typeof stretches)[number]));
    });

    it("says times and lengths the way the page prints them", () => {
        expect(clock(555)).toBe("09:15");
        expect(duration(330)).toBe("5 h 30 min");
        expect(duration(120)).toBe("2 h");
        expect(duration(0)).toBe("0 min");
    });
});

describe("the size a month of hours needs", () => {
    const sizes = HOSTED_TIERS.map((tier) => tier.monthlyHours);
    it("multiplies a day by the month's days", () => {
        expect(monthlyHours(2, false)).toBe(2 * WEEKDAYS_A_MONTH);
        expect(monthlyHours(1.5, true)).toBe(1.5 * DAYS_A_MONTH);
    });
    it("picks the smallest size that covers it, and none past the largest", () => {
        expect(sizeFor(sizes[0] as number, sizes)).toBe(0);
        expect(sizeFor((sizes[0] as number) + 1, sizes)).toBe(1);
        expect(sizeFor((sizes.at(-1) as number) + 1, sizes)).toBeUndefined();
    });
});
