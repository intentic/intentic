import { sleep } from "@intentic/base/async";
import { commandBounds, defaultGit } from "@intentic/base/git";
import type { BootArea } from "@intentic/sandbox-contract/protocol/boot-areas";
import { advanceTimersByTimeAsync } from "@intentic/testing/bun";
import { pino } from "pino";
import { recordingLogger } from "../../harness/route-fakes.testing.js";
import { areaWaits, type BootStepPlan, bootReport } from "./boot-areas.js";
import { createBootTracker } from "./boot.js";

const silent = pino({ level: "silent" });

// A step that ends only when told to, so a test decides when it is late.
const held = () => {
    let end!: () => void;
    let fail!: (error: Error) => void;
    const work = new Promise<void>((resolve, reject) => {
        end = resolve;
        fail = reject;
    });
    return { run: () => work, end, fail };
};

const GIT: BootStepPlan = { key: "repo", label: "Preparing the repo", after: [], opens: ["agents"], deadlineMs: 100, keepsClosed: "it still writes to it" };
const SHELF: BootStepPlan = { key: "shelf", label: "Making the shelf", after: [], opens: ["files"], deadlineMs: 100 };

const byArea = (steps: readonly BootStepPlan[]) => {
    const boot = createBootTracker(silent, { byArea: true, stopGraceMs: 100 });
    boot.declare(steps);
    return boot;
};

const states = (boot: ReturnType<typeof byArea>, ...areas: BootArea[]) => areas.map((area) => boot.progress().areas?.[area]);

test("an area waits for the steps that name it and for what those wait for, but for none this boot leaves out", () => {
    const steps: BootStepPlan[] = [
        { key: "a", label: "A", after: [], opens: [] },
        { key: "b", label: "B", after: ["a"], opens: ["files"] },
        // No word of the order or of the areas: after everything, and before all of them.
        { key: "seed", label: "Seed" },
        { key: "c", label: "C", after: [], opens: ["terminals"] },
    ];
    expect([...areaWaits(steps).get("files")!].toSorted()).toEqual(["a", "b", "seed"]);
    const without = areaWaits(steps.map((step) => (step.key === "seed" ? { ...step, skipped: true } : step)));
    expect([...without.get("files")!].toSorted()).toEqual(["a", "b"]);
    expect([...without.get("terminals")!]).toEqual(["c"]);
    expect([...without.get("settings")!]).toEqual([]);
});

test("an area opens once its own steps are over, and a request of another goes on waiting", async () => {
    const boot = byArea([GIT, SHELF]);
    const [git, shelf] = [held(), held()];
    const over = Promise.all([boot.step("repo", git.run), boot.step("shelf", shelf.run)]);
    // Nothing of this boot holds terminals.
    expect(states(boot, "files", "terminals", "agents")).toEqual(["opening", "open", "opening"]);
    const asked: string[] = [];
    void boot.admitted("agents").then(() => asked.push("agents"));
    void boot.admitted(undefined).then(() => asked.push("everything"));
    shelf.end();
    await boot.opened("files");
    expect(asked).toEqual([]);
    expect(boot.progress().ready).toBe(false);
    git.end();
    await over;
    await boot.opened("agents");
    boot.finish();
    await boot.converged;
    expect(asked).toEqual(["agents", "everything"]);
    expect(boot.progress().faults).toBeUndefined();
});

test("a step that throws leaves its area open and degraded, with the step named", async () => {
    const boot = byArea([GIT, SHELF]);
    const reported: unknown[] = [];
    await boot.tolerate("shelf", () => Promise.reject(new Error("no disk")), (error) => reported.push(error));
    expect(states(boot, "files", "agents")).toEqual(["degraded", "opening"]);
    expect(boot.progress().faults).toEqual([{ step: "shelf", areas: ["files"], why: "“Making the shelf” failed." }]);
    expect(reported).toEqual([new Error("no disk")]);
});

// What the step runs is a real git that never answers: only ending it lets the step come to an end.
test("a git that hangs past the step's deadline is ended, the step fails and what waits for it goes on", async () => {
    const boot = byArea([GIT, { key: "after", label: "After it", after: ["repo"], opens: ["agents"], deadlineMs: 60_000 }]);
    const reported: unknown[] = [];
    await boot.tolerate("repo", async () => void (await defaultGit("/", ["hash-object", "--stdin"])), (error) => reported.push(error));
    const [repo] = boot.progress().steps;
    expect(repo).toMatchObject({ state: "failed" });
    expect(repo?.overdue).toBeUndefined();
    expect(reported).toHaveLength(1);
    expect(states(boot, "agents")).toEqual(["opening"]);
    await boot.step("after", async () => undefined);
    expect(states(boot, "agents")).toEqual(["degraded"]);
    expect(boot.progress().faults?.[0]?.why).toBe("“Preparing the repo” did not finish in 0 seconds and was stopped.");
    // The next git this process runs is not held to a step that is over.
    await defaultGit("/", ["--version"]);
});

test("a step whose late end is harmless is left behind, and its end changes nothing", async () => {
    const boot = byArea([SHELF]);
    const late = held();
    const failures: unknown[] = [];
    await boot.tolerate("shelf", late.run, (error) => failures.push(error));
    expect(states(boot, "files")).toEqual(["degraded"]);
    late.fail(new Error("too late to matter"));
    await sleep(10);
    expect(failures).toHaveLength(1);
    expect(boot.progress().steps[0]?.state).toBe("failed");
});

test("a step that cannot be stopped and must not be overtaken keeps its area closed, says why, and opens it when it ends", async () => {
    const boot = byArea([GIT, SHELF]);
    const stuck = held();
    const over = boot.step("repo", stuck.run);
    const why = "“Preparing the repo” is still running past its 0 seconds and could not be stopped: it still writes to it.";
    expect(await boot.admitted("agents")).toBe(why);
    // Everything waits for it too, so a route that names no area is told the same.
    expect(await boot.admitted(undefined)).toBe(why);
    expect(states(boot, "agents")).toEqual(["opening"]);
    expect(boot.progress().steps[0]).toMatchObject({ state: "running", overdue: true });
    expect(bootReport(boot.progress())).toEqual({ opening: ["files", "agents"], step: "Preparing the repo", overdue: true });
    stuck.end();
    await over;
    expect(await boot.admitted("agents")).toBeUndefined();
    expect(states(boot, "agents")).toEqual(["open"]);
});

// Today's boot: the step is named and waited out, whatever it does, and everything opens at once.
test("without the areas a late step is named and nothing else changes", async () => {
    const { logger, lines } = recordingLogger();
    const boot = createBootTracker(logger, { stopGraceMs: 10 });
    boot.declare([GIT, SHELF]);
    const slow = held();
    const over = boot.step("repo", slow.run);
    await boot.step("shelf", async () => undefined);
    await sleep(200);
    expect(states(boot, "files", "agents", "terminals")).toEqual(["opening", "opening", "opening"]);
    expect(boot.progress().steps[0]).toMatchObject({ state: "running", overdue: true });
    expect(lines.map(({ message }) => message)).toContain("boot: “Preparing the repo” is still running past its 0 seconds");
    slow.end();
    await over;
    expect(boot.progress().steps[0]).toMatchObject({ state: "done" });
    boot.finish();
    expect(states(boot, "files", "agents", "terminals")).toEqual(["open", "open", "open"]);
});

test("a step that waited for one that hung is given seconds, not its own minutes", async () => {
    const hangs = (): Promise<void> =>
        new Promise((_, reject) => {
            commandBounds()?.signal?.addEventListener("abort", () => reject(new Error("ended")));
        });
    jest.useFakeTimers();
    try {
        const boot = byArea([
            { ...GIT, deadlineMs: 3_600_000 },
            { key: "after", label: "After it", after: ["repo"], opens: ["agents"], deadlineMs: 3_600_000 },
        ]);
        const first = boot.tolerate("repo", hangs, () => undefined);
        await advanceTimersByTimeAsync(3_600_000);
        await first;
        const second = boot.tolerate("after", hangs, () => undefined);
        await advanceTimersByTimeAsync(30_000);
        await second;
        expect(boot.progress().faults?.map(({ why }) => why)).toEqual([
            "“Preparing the repo” did not finish in 60 minutes and was stopped.",
            "“After it” did not finish in 30 seconds and was stopped.",
        ]);
    } finally {
        jest.useRealTimers();
    }
});
