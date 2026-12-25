import { cloudDay } from "@intentic/site-content/machines/cloud";
import { hosted } from "@intentic/site-content/hosted";
import { sizeFor } from "./awake-hours";
import { awakeMinutes, clock, DAY_MINUTES, dayTicks, duration, momentAt, sleepsAt, TICK_MINUTES } from "./cloud-day";

const { stretches, moments } = cloudDay;

it("sleeps a full quiet window after a person, and the short one after a wake nobody was there for", () => {
    expect(sleepsAt({ wokenBy: "person", from: 0, personUntil: 30, workUntil: 60 })).toBe(60 + hosted.idleStopMinutes);
    expect(sleepsAt({ wokenBy: "person", from: 0, personUntil: 90, workUntil: 60 })).toBe(90 + hosted.idleStopMinutes);
    expect(sleepsAt({ wokenBy: "event", from: 0, workUntil: 60 })).toBe(60 + hosted.wakeGraceMinutes);
});

it("draws the day's stretches apart, inside the day, with a bar for every awake minute and its moments in order", () => {
    const ends = stretches.map((stretch) => sleepsAt(stretch));
    expect(stretches.filter((stretch, index) => stretch.from < (ends[index - 1] ?? 0))).toEqual([]);
    expect(ends.at(-1)).toBeLessThanOrEqual(DAY_MINUTES);
    expect(dayTicks(stretches).filter((phase) => phase !== "asleep").length * TICK_MINUTES).toBe(awakeMinutes(stretches));
    const minutes = moments.map((moment) => momentAt(stretches, moment));
    expect(minutes).toEqual(minutes.toSorted((a, b) => a - b));
});

it("says times and lengths the way the page prints them", () => {
    expect([clock(555), duration(330), duration(120), duration(0)]).toEqual(["09:15", "5 h 30 min", "2 h", "0 min"]);
});

it("picks the smallest size that covers a month's hours, and none past the largest", () => {
    expect([100, 101, 301].map((hours) => sizeFor(hours, [100, 300]))).toEqual([0, 1, undefined]);
});
