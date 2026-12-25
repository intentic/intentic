import { silentLogger } from "../../git.testing.js";
import { createProblemBook } from "./backup-problems.js";

// The problem a repository is in: the same one met again is the same problem, a new one is told once.

const book = () => {
    let now = 1_000;
    const told: string[] = [];
    const problems = createProblemBook({ logger: silentLogger, publish: () => {}, now: () => now });
    problems.onProblem(({ problem }) => told.push(problem.reason));
    return { problems, told, tick: (ms: number) => (now += ms), standing: () => problems.standing("app")?.problem };
};

const HOOK = { kind: "hook", reason: "1 test failed" } as const;

test("the same problem met again keeps its since and its hand-over and is told once; another one is new", () => {
    const { problems, told, tick, standing } = book();
    expect(problems.markFixing("app", "conv-1")).toBe(false);
    expect(problems.meet("app", HOOK, "push", "c1", "k")).toBe(true);
    expect(problems.markFixing("app", "conv-1")).toBe(true);
    tick(60_000);
    expect(problems.meet("app", { ...HOOK, output: "again" }, "push", "c2", "k")).toBe(false);
    expect(standing()).toMatchObject({ since: 1_000, at: 61_000, output: "again", fixing: { conversation: "conv-1", at: 1_000 }, handedOver: true });
    problems.unmarkFixing("app");
    expect(standing()).toMatchObject({ handedOver: true });
    expect(standing()?.fixing).toBeUndefined();

    expect(problems.meet("app", { kind: "hook", reason: "lint failed" }, "push", "c2", "k")).toBe(true);
    expect(standing()).toEqual({ kind: "hook", reason: "lint failed", since: 61_000, at: 61_000 });
    expect(told).toEqual(["1 test failed", "lint failed"]);
});

test("clearing names the sources it clears, and one listener that throws stops no other", () => {
    const { problems, standing } = book();
    const cleared: string[] = [];
    problems.onCleared(() => {
        throw new Error("listener");
    });
    problems.onCleared((repo) => cleared.push(repo));
    problems.meet("app", { kind: "remote-clash", reason: "clash", paths: ["a.ts"] }, "follow", "c1", "k");
    problems.clear("app", ["push", "gate"]);
    expect(standing()?.kind).toBe("remote-clash");
    problems.clear("app", ["follow"]);
    expect(standing()).toBeUndefined();
    expect(cleared).toEqual(["app"]);
});
