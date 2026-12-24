import { advanceTimersByTimeAsync } from "@intentic/testing/bun";
import { type IcRun, newRoundState, runRound, startRounds } from "./ic-rounds.js";

/* The round every background job over the sandboxes runs (auto-prepare, auto-backup, the probation watch): which slugs it
   reaches, and how long one that failed sits out. */

const setup = () => {
    const state = newRoundState();
    const ran: string[] = [];
    const lines: string[] = [];
    // What the job answers; an Error is a run that throws, as runIc does on a machine with no ic.
    const fake: { answer: IcRun | Error; busy: Set<string> } = { answer: { code: 0, output: "ok" }, busy: new Set() };
    const round = async (...targets: string[]): Promise<void> =>
        await runRound(
            state,
            targets,
            {
                name: "job",
                run: async (slug) => {
                    ran.push(slug);
                    return fake.answer instanceof Error ? await Promise.reject(fake.answer) : fake.answer;
                },
                said: () => undefined,
            },
            (line) => lines.push(line),
            fake.busy,
        );
    return { fake, ran, lines, round };
};

test("a failing sandbox sits out doubling rounds up to eight, and its first success clears the history", async () => {
    const { fake, ran, round } = setup();
    fake.answer = { code: 1, output: "boom" };
    // Runs in rounds 1, 3, 6, 11, 20, 29: after sitting out 1, 2, 4, 8 and again 8.
    const ranIn: number[] = [];
    for (let nth = 1; nth <= 29; nth += 1) {
        const before = ran.length;
        await round("work");
        if (ran.length > before) {
            ranIn.push(nth);
        }
    }
    expect(ranIn).toEqual([1, 3, 6, 11, 20, 29]);
    fake.answer = { code: 0, output: "ok" };
    for (let nth = 0; nth < 9; nth += 1) {
        await round("work");
    }
    ran.length = 0;
    await round("work");
    await round("work");
    expect(ran).toEqual(["work", "work"]);
});

test("a run that throws (no ic on this machine) is that sandbox's failure, and the round goes on to the next", async () => {
    const { fake, ran, lines, round } = setup();
    fake.answer = new Error("This device has no `ic` command");
    await round("one", "two");
    await round("one", "two");
    expect(ran).toEqual(["one", "two"]);
    expect(lines[0]).toBe("job one: failed (attempt 1, retrying after 1 tick) — This device has no `ic` command");
});

test("a slug a person's flow is touching is left alone, and one that left the machine takes its failures with it", async () => {
    const { fake, ran, round } = setup();
    fake.busy.add("work");
    await round("work", "other");
    expect(ran).toEqual(["other"]);
    fake.answer = { code: 1, output: "boom" };
    await round("gone");
    await round();
    // A sandbox reusing the name starts clean.
    await round("gone");
    expect(ran).toEqual(["other", "gone", "gone"]);
});

/* The scheduler every background round runs on: a round is under way from its start to its end (the keeper reads that
   off the probation watch's), and the next is scheduled only once it has finished. */

afterEach(() => jest.useRealTimers());

test("a round reads as running from its start to its end, and the next waits for it to finish", async () => {
    jest.useFakeTimers();
    let started = 0;
    let open: () => void = () => undefined;
    const rounds = startRounds("test", () => undefined, 1_000, () => 1_000, async () => {
        started += 1;
        await new Promise<void>((resolve) => {
            open = resolve;
        });
    });
    expect(rounds.running()).toBe(false);
    await advanceTimersByTimeAsync(1_000);
    expect(rounds.running()).toBe(true);
    // Well past the next round's time: it is not started while this one is under way.
    await advanceTimersByTimeAsync(5_000);
    expect(started).toBe(1);
    open();
    await advanceTimersByTimeAsync(0);
    expect(rounds.running()).toBe(false);
    await advanceTimersByTimeAsync(1_000);
    expect(started).toBe(2);
    rounds.stop();
});

test("a round that throws is said under the round's name and still ends", async () => {
    jest.useFakeTimers();
    const lines: string[] = [];
    const rounds = startRounds("test", (line) => lines.push(line), 1_000, () => 60_000, async () => await Promise.reject(new Error("docker is wedged")));
    await advanceTimersByTimeAsync(1_000);
    expect(rounds.running()).toBe(false);
    expect(lines).toEqual(["test: skipped this round — docker is wedged"]);
    rounds.stop();
});

test("a nudge runs a round at once while waiting, and right after the one under way while one runs", async () => {
    jest.useFakeTimers();
    let started = 0;
    let open: () => void = () => undefined;
    const rounds = startRounds("test", () => undefined, 60_000, () => 60_000, async () => {
        started += 1;
        await new Promise<void>((resolve) => {
            open = resolve;
        });
    });
    rounds.nudge();
    await advanceTimersByTimeAsync(1);
    expect(started).toBe(1);
    // Nudged while it runs: one more round as soon as it ends, not a minute on, and not two at once.
    rounds.nudge();
    rounds.nudge();
    await advanceTimersByTimeAsync(1);
    expect(started).toBe(1);
    open();
    await advanceTimersByTimeAsync(1);
    expect(started).toBe(2);
    open();
    await advanceTimersByTimeAsync(59_999);
    expect(started).toBe(2);
    await advanceTimersByTimeAsync(1);
    expect(started).toBe(3);
    rounds.stop();
    rounds.nudge();
    open();
    await advanceTimersByTimeAsync(120_000);
    expect(started).toBe(3);
});
