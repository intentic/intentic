import { UTC, type Zone } from "@intentic/sandbox-contract/time/zone";
import { bucketMs, MOST_BUCKETS, usageAnswer, type UsageQuestion } from "./usage-answer.js";
import type { UsageEntry } from "./usage-store.js";
import { DAY, EVENING, HOUR, MINUTE, report, step, steps } from "./usage.testing.js";

const GB = 1024 ** 3;
const browser = { part: "session/browser", cpuMs: 60_000, memory: 2 * GB };
const sandbox = { part: "work/3f9a1c22b07e", cpuMs: 30_000, memory: GB };
const lost = { part: "unexplained", cpuMs: -500, memory: 0 };

const entry = (all: UsageEntry["steps"], more: Partial<UsageEntry> = {}): UsageEntry => {
    const { version, programs, captures } = report(all);
    return { at: all[0]?.at ?? 0, until: all.at(-1)?.until ?? 0, version, steps: all, programs, captures, ...more };
};
const asked = (more: Partial<UsageQuestion> = {}): UsageQuestion => ({ device: "jurek", since: EVENING, until: EVENING + HOUR, zone: UTC, ...more });
// One row of a table in the answer, its cells as they stand there.
const row = (said: string | undefined, first: string): string[] | undefined =>
    said
        ?.split("\n")
        .find((line) => line.startsWith(`| ${first}`))
        ?.split("|")
        .slice(1, -1)
        .map((cell) => cell.trim());

test("on battery: what it gave, how fast, and which parts the processor's share of it went to, called an estimate", () => {
    // An hour at 12 W, a third of it the processor's.
    const on = (batteryPercent: number) => ({
        parts: [browser, sandbox, lost],
        machine: { batteryJoules: 3600, packageJoules: 1200, batteryPercent, celsius: 61.4 },
    });
    const said = usageAnswer([entry([...steps(EVENING, 11, on(80)), step(EVENING + 55 * MINUTE, on(62))])], asked());
    expect(said).toContain("Battery: gave 12.0 Wh in 60 min, 12.0 W on average, from 80 % to 62 %.");
    expect(said).toContain("Processor: took 4.00 Wh, 4.0 W on average, 61 °C at the hottest.");
    expect(row(said, "part")?.at(-1)).toBe("battery, estimated");
    expect(row(said, "session/browser")).toEqual(["session/browser", "12 min", "67 %", "2.0 GB (2.0 GB)", "", "", "2.67 Wh"]);
    expect(row(said, "work/")?.at(-1)).toBe("1.33 Wh");
    expect(said).toContain(
        "The battery column is an estimate: what the processor took on battery, split by CPU time. That is 33 % of what the battery gave",
    );
});

test("on mains the estimate is of the energy, and without a counter for it CPU time is said to be the only hint", () => {
    const mains = usageAnswer([entry(steps(EVENING, 12, { parts: [browser], machine: { packageJoules: 1200 } }))], asked());
    expect(mains).toContain("Battery: not used");
    expect(row(mains, "part")?.at(-1)).toBe("energy, estimated");
    const unmeasured = usageAnswer([entry(steps(EVENING, 12, { parts: [browser] }))], asked());
    expect(row(unmeasured, "part")).not.toContain("energy, estimated");
    expect(unmeasured).toContain("CPU time is the only hint at what drew the most, and an estimate at that");
});

test("only the time asked for counts, with what is missing of it, on the clock it is read on", () => {
    const night = [entry(steps(EVENING, 12, { parts: [browser] })), entry(steps(EVENING + 2 * HOUR, 12, { parts: [browser], asleepSeconds: 240 }))];
    const said = usageAnswer(night, asked({ since: EVENING + 30 * MINUTE, until: EVENING + 3 * HOUR, zone: "Europe/Warsaw" as Zone }));
    expect(said?.split("\n")[0]).toBe(
        "jurek, 2026-12-27 21:30 to 2026-12-28 00:00 (Europe/Warsaw): measured for 42 min, asleep for 48 min, no figures for 60 min (it was off, or has not handed them over yet). Intentic OS 2026.12.28.1449.",
    );
    expect(row(said, "session/browser")?.[1]).toBe("18 min");
    expect(usageAnswer(night, asked({ since: EVENING + HOUR, until: EVENING + 2 * HOUR }))).toBeUndefined();
    // Shorter than a step: the step it falls in.
    expect(usageAnswer(night, asked({ since: EVENING, until: EVENING + MINUTE }))).toContain("session/browser");
});

test("two versions stand side by side by the hour, however long each ran", () => {
    const quiet = { parts: [{ ...browser, cpuMs: 6_000 }], machine: { wakes: 3_000, packageJoules: 900 } };
    const said = usageAnswer(
        [
            entry(steps(EVENING, 6, { parts: [browser], machine: { packageJoules: 1800 } }), { version: "2026.12.27.1" }),
            entry(steps(EVENING + 30 * MINUTE, 3, quiet), { version: "2026.12.28.1" }),
        ],
        asked(),
    );
    expect(said?.split("\n")[0]).toContain("Intentic OS 2026.12.27.1, then 2026.12.28.1.");
    expect(row(said, "2026.12.27.1")).toEqual(["2026.12.27.1", "30 min", "2.0 %", "100", "8.0 GB", "6.0 W", "", "720.0 s"]);
    expect(row(said, "2026.12.28.1")).toEqual(["2026.12.28.1", "15 min", "0.2 %", "10", "8.0 GB", "3.0 W", "", "72.0 s"]);
    // One report over an update: each step says what it was measured on, whatever answered.
    const over = [...steps(EVENING, 6, { parts: [browser] }).map((each) => ({ ...each, version: "2026.12.27.1" })), ...steps(EVENING + 30 * MINUTE, 3, quiet)];
    expect(row(usageAnswer([entry(over, { version: "2026.12.28.1" })], asked()), "2026.12.27.1")?.[1]).toBe("30 min");
    expect(row(usageAnswer([entry(steps(EVENING, 6))], asked()), "version")).toBeUndefined();
});

test("pieces of the time are rows, and more than can be read at once are made longer", () => {
    const night = [
        entry([
            ...steps(EVENING, 6, { parts: [browser, sandbox] }),
            ...steps(EVENING + 30 * MINUTE, 6, { parts: [sandbox], machine: { batteryJoules: 1500, batteryPercent: 70 } }),
        ]),
    ];
    const said = usageAnswer(night, asked({ everyMs: 30 * MINUTE, own: "work/3f9a1c22b07e" }));
    expect(said).toContain("Every 30 min:");
    expect(row(said, "2026-12-27 20:00")).toEqual(["2026-12-27 20:00", "30 min", "3.0 %", "session/browser 67 %", "8.0 GB", "", ""]);
    expect(row(said, "2026-12-27 20:30")).toEqual([
        "2026-12-27 20:30",
        "30 min",
        "1.0 %",
        "work/3f9a1c22b07e (this sandbox) 100 %",
        "8.0 GB",
        "",
        "5.0 W, 70 %",
    ]);
    const month = { since: EVENING, until: EVENING + 30 * DAY, everyMs: HOUR };
    expect((month.until - month.since) / bucketMs(month)).toBeLessThanOrEqual(MOST_BUCKETS);
    expect(usageAnswer(night, asked(month))).toContain(`Every 15.0 h (60 min would be more than ${MOST_BUCKETS} rows):`);
});

test("a busy computer's day stays short enough to read: the heaviest parts and programs, the rest in a line", () => {
    const parts = Array.from({ length: 60 }, (_, index) => ({
        part: `session/app-${index}`,
        cpuMs: 1000 - index,
        memory: index === 59 ? 5 * GB : 1000,
        read: 5,
        written: 5,
        received: 5,
        sent: 5,
    }));
    const programs = parts.map(({ part }, index) => ({
        part,
        program: `program ${index}`,
        cpuMs: 100 - index,
        memory: 5,
        memoryPeak: 9,
        count: 1,
        ended: 0,
    }));
    const captures = [{ at: EVENING + MINUTE, why: "memory" as const, part: "session/app-59" }];
    const said = usageAnswer([entry(steps(EVENING, 12, { parts }), { programs, captures })], asked()) ?? "";
    expect(said.length).toBeLessThan(4_000);
    // The one that holds the most memory is there, for all that it did next to nothing.
    expect(row(said, "session/app-59 ")?.[3]).toBe("5.0 GB (5.0 GB)");
    expect(said).toContain("45 more parts took");
    expect(said).toContain(`2026-12-27 20:01 for memory in session/app-59 (${EVENING + MINUTE})`);
});
