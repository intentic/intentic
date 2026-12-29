import { hourly, mergePrograms, mergeSteps } from "./usage-merge.js";
import { EVENING, HOUR, MINUTE, step, steps } from "./usage.testing.js";

test("steps come to one that spans them: amounts added, memory by the time measured, peaks the highest", () => {
    const merged = mergeSteps([
        step(EVENING, {
            parts: [{ part: "engine", cpuMs: 1000, memory: 100, read: 5 }],
            machine: { packageJoules: 100, celsius: 50, batteryPercent: 90 },
        }),
        step(EVENING + 5 * MINUTE, {
            parts: [
                { part: "engine", cpuMs: 3000, memory: 300, memoryPeak: 900 },
                { part: "session/app", cpuMs: 500, memory: 600 },
            ],
            machine: { packageJoules: 300, celsius: 70, batteryPercent: 80 },
        }),
    ]);
    expect(merged).toMatchObject({ at: EVENING, until: EVENING + 10 * MINUTE, seconds: 600, asleepSeconds: 0 });
    expect(merged?.machine).toMatchObject({ cpuMs: 4500, packageJoules: 400, celsius: 70, batteryPercent: 80 });
    expect(merged?.parts).toEqual([
        // What only one of them measured is that one's, and what neither did stays missing.
        { part: "engine", cpuMs: 4000, memory: 200, memoryPeak: 900, read: 5 },
        // Half the time it was not there: the parts still add up to the machine, and the peak says what it took.
        { part: "session/app", cpuMs: 500, memory: 300, memoryPeak: 600 },
    ]);
});

test("a time asleep counts for the clock and not for what memory was on average", () => {
    const merged = mergeSteps([
        step(EVENING, { machine: { memory: 1000 } }),
        step(EVENING + 5 * MINUTE, { machine: { memory: 0 }, asleepSeconds: 300 }),
    ]);
    expect(merged).toMatchObject({ seconds: 300, asleepSeconds: 300, machine: { memory: 1000 } });
});

test("hours are those of the clock, and time on the battery stays apart from time on mains", () => {
    const from = EVENING + 50 * MINUTE;
    const hours = hourly([...steps(from, 3), ...steps(from + 15 * MINUTE, 2, { machine: { batteryJoules: 600 } }), ...steps(from + 25 * MINUTE, 1)]);
    expect(hours.map(({ at, until }) => [(at - EVENING) / MINUTE, (until - EVENING) / MINUTE])).toEqual([
        [50, 60],
        [60, 65],
        [65, 75],
        [75, 80],
    ]);
    expect(hours.map(({ machine }) => machine.batteryJoules)).toEqual([undefined, undefined, 1200, undefined]);
    // Shortening what is short already changes nothing.
    expect(hourly(hours)).toEqual(hours);
});

test("two versions of the system stay apart when they are made hours, and a time over both names neither", () => {
    const old = steps(EVENING, 2).map((each) => ({ ...each, version: "1" }));
    const fresh = steps(EVENING + 10 * MINUTE, 2).map((each) => ({ ...each, version: "2" }));
    expect(hourly([...old, ...fresh]).map(({ at, version }) => [(at - EVENING) / MINUTE, version])).toEqual([
        [0, "1"],
        [10, "2"],
    ]);
    expect(mergeSteps([...old, ...fresh])).not.toHaveProperty("version");
});

test("a program of several reports is one, with as much of a report as counts", () => {
    const usage = { part: "session/browser", program: "browser: page", cpuMs: 1000, memory: 100, memoryPeak: 200, count: 3, ended: 2 };
    const other = { ...usage, part: "engine", program: "dockerd", cpuMs: 1700 };
    const [first, second] = mergePrograms([
        { programs: [usage, other], seconds: HOUR / 1000 },
        { programs: [{ ...usage, memory: 300, count: 5 }], seconds: HOUR / 1000, share: 0.5 },
    ]);
    expect(first).toEqual({ ...other, memory: 50 });
    expect(second).toEqual({ ...usage, cpuMs: 1500, memory: 200, count: 5, ended: 3 });
});
