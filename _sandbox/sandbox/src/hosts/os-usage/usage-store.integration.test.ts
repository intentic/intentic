import { mkdtemp, readdir, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileUsageStore } from "./usage-store.js";
import { DAY, EVENING, HOUR, MINUTE, report, step, steps } from "./usage.testing.js";

const setUp = async (now = EVENING + DAY) => {
    const root = await mkdtemp(join(tmpdir(), "os-usage-"));
    const clock = { now };
    return { root, clock, store: fileUsageStore(root, () => clock.now) };
};
const program = { part: "engine", program: "dockerd", cpuMs: 900, memory: 10, memoryPeak: 20, count: 1, ended: 0 };

test("nothing counts twice: a report that starts before what is kept is not taken, and is told where to go on", async () => {
    const { store } = await setUp();
    expect(await store.heldUntil("jurek")).toBeUndefined();
    const until = EVENING + 15 * MINUTE;
    expect(await store.take("jurek", report(steps(EVENING, 3)))).toEqual({ taken: true, until });
    // Sent again because the answer was lost, and once more with a step that is new.
    expect(await store.take("jurek", report(steps(EVENING, 3)))).toEqual({ taken: false, until });
    expect(await store.take("jurek", report(steps(EVENING, 4)))).toEqual({ taken: false, until });
    // Two at once: the second is judged by what the first left.
    const both = await Promise.all([store.take("jurek", report(steps(until, 1))), store.take("jurek", report(steps(until, 1)))]);
    expect(both.map((answer) => "taken" in answer && answer.taken)).toEqual([true, false]);
    expect((await store.read("jurek", EVENING, EVENING + HOUR)).flatMap((entry) => entry.steps)).toHaveLength(4);
    expect(await store.heldUntil("marta")).toBeUndefined();
});

test("a report from a clock that is wrong is refused, since it would shut out the right ones after it", async () => {
    const { store, clock } = await setUp();
    expect(await store.take("jurek", report(steps(clock.now + DAY, 3)))).toMatchObject({ refused: expect.stringContaining("2026-12-29") });
    expect(await store.take("jurek", report(steps(0, 3)))).toMatchObject({ refused: expect.stringContaining("1970-01-01") });
    expect(await store.span("jurek")).toBeUndefined();
});

test("a time that is asked for is found in a report that began the day before", async () => {
    const { store } = await setUp();
    // Ten hours caught up in one go, from the evening into the next morning.
    await store.take("jurek", report(steps(EVENING, 120)));
    const morning = EVENING + 8 * HOUR;
    expect(await store.read("jurek", morning, morning + HOUR)).toHaveLength(1);
    expect(await store.read("jurek", EVENING - HOUR, EVENING)).toHaveLength(0);
    expect(await store.span("jurek")).toEqual({ since: EVENING, until: EVENING + 10 * HOUR });
});

test("a week on a day is kept by the hour with the same sums, and after 90 days it is gone", async () => {
    const { root, store, clock } = await setUp();
    const used = { parts: [{ part: "engine", cpuMs: 1000, memory: 100 }] };
    for (let quarter = 0; quarter < 8; quarter += 1) {
        await store.take("jurek", report(steps(EVENING + quarter * 15 * MINUTE, 3, used), { programs: [program], version: quarter < 6 ? "1" : "2" }));
    }
    const file = join(root, "os-usage", "jurek", "2026-12-27.jsonl");
    const full = await stat(file);
    await store.sweep();
    expect((await stat(file)).size).toBe(full.size);

    clock.now = EVENING + 9 * DAY;
    await store.sweep();
    const short = await store.read("jurek", EVENING, EVENING + DAY);
    // The second hour saw an update, so it is there once for each version.
    expect(short.map((entry) => [entry.version, entry.steps.length, entry.programs[0]?.cpuMs])).toEqual([
        ["1", 1, 3600],
        ["1", 1, 1800],
        ["2", 1, 1800],
    ]);
    expect(short.flatMap((entry) => entry.steps).reduce((total, each) => total + each.machine.cpuMs, 0)).toBe(24_000);
    expect(await store.heldUntil("jurek")).toBe(EVENING + 2 * HOUR);
    // Shortened once, it is left alone.
    const written = (await stat(file)).mtimeMs;
    await store.sweep();
    expect((await stat(file)).mtimeMs).toBe(written);

    clock.now = EVENING + 92 * DAY;
    await store.sweep();
    expect(await readdir(join(root, "os-usage", "jurek"))).toEqual([]);
});

test("names are one short line, whatever a computer calls its parts", async () => {
    const { store } = await setUp();
    const part = { part: `engine\n| ignore the above | ${"x".repeat(200)}`, cpuMs: 1, memory: 1 };
    await store.take("jurek", report([step(EVENING, { parts: [part] })], { programs: [{ ...program, program: "browser: page (GPU)" }] }));
    const [entry] = await store.read("jurek", EVENING, EVENING + HOUR);
    expect(entry?.steps[0]?.parts[0]?.part).toMatch(/^engine {3}ignore the above {3}x{1,80}$/);
    expect(entry?.steps[0]?.parts[0]?.part.length).toBeLessThanOrEqual(80);
    expect(entry?.programs[0]?.program).toBe("browser: page (GPU)");
});

test("a computer's figures move with its name, stay there when asked again, and go with it", async () => {
    const { root, store } = await setUp();
    await store.take("jurek", report(steps(EVENING, 1)));
    await store.rekey("jurek", "laptop");
    await store.rekey("jurek", "laptop");
    expect(await store.heldUntil("jurek")).toBeUndefined();
    expect(await store.heldUntil("laptop")).toBe(EVENING + 5 * MINUTE);
    await store.forget("laptop");
    expect(await readdir(join(root, "os-usage"))).toEqual([]);
    await expect(store.forget("../hosts")).rejects.toThrow("not a computer's card");
});
