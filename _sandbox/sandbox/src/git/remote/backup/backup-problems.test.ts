import { unstubbed } from "@intentic/testing";
import type { Logger } from "pino";
import { type BackupProblemEvent, createProblemBook } from "./backup-problems.js";

// The problem a repository is in: the same one met again is the same problem, a new one is told once.

const book = () => {
    let now = 1_000;
    const told: BackupProblemEvent[] = [];
    let published = 0;
    const problems = createProblemBook({
        logger: unstubbed<Logger>("logger", { info: () => {}, warn: () => {} }),
        publish: () => {
            published += 1;
        },
        now: () => now,
    });
    problems.onProblem((event) => told.push(event));
    return { problems, told, published: () => published, tick: (ms: number) => (now += ms) };
};

const HOOK = { kind: "hook", reason: "1 test failed" } as const;

test("the same problem met again keeps its since and is told once; another one is told as new", () => {
    const { problems, told, tick } = book();
    expect(problems.meet("app", HOOK, "push", "c1", "k")).toBe(true);
    tick(60_000);
    expect(problems.meet("app", { ...HOOK, output: "again" }, "push", "c1", "k")).toBe(false);
    expect(problems.standing("app")?.problem).toMatchObject({ kind: "hook", since: 1_000, at: 61_000, output: "again" });
    expect(told.map((event) => event.problem.kind)).toEqual(["hook"]);

    expect(problems.meet("app", { kind: "remote-ahead", reason: "! [rejected] main -> main (fetch first)" }, "push", "c1", "k")).toBe(true);
    expect(problems.standing("app")?.problem.since).toBe(61_000);
    expect(told.map((event) => [event.problem.kind, event.retries])).toEqual([
        ["hook", false],
        ["remote-ahead", true],
    ]);
});

test("a hand-over stays with the problem it was for, and goes with it", () => {
    const { problems, tick } = book();
    expect(problems.markFixing("app", "conv-1")).toBe(false);
    problems.meet("app", HOOK, "push", "c1", "k");
    expect(problems.markFixing("app", "conv-1")).toBe(true);
    tick(1_000);
    problems.meet("app", HOOK, "push", "c2", "k");
    expect(problems.standing("app")?.problem).toMatchObject({ fixing: { conversation: "conv-1", at: 1_000 }, handedOver: true });

    problems.unmarkFixing("app");
    expect(problems.standing("app")?.problem.fixing).toBeUndefined();
    expect(problems.standing("app")?.problem.handedOver).toBe(true);

    problems.meet("app", { kind: "hook", reason: "lint failed" }, "push", "c2", "k");
    expect(problems.standing("app")?.problem.handedOver).toBeUndefined();
});

test("clearing names the sources it clears, and says so to the editors", () => {
    const { problems, published } = book();
    problems.meet("app", { kind: "remote-clash", reason: "clash", paths: ["a.ts"] }, "follow", "c1", "k");
    const before = published();
    problems.clear("app", ["push", "gate"]);
    expect(problems.standing("app")?.problem.kind).toBe("remote-clash");
    problems.clear("app", ["follow"]);
    expect(problems.standing("app")).toBeUndefined();
    expect(published()).toBe(before + 1);
});
