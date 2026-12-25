import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { AgentTurn } from "@intentic/sandbox-contract/schemas/agent";
import type { LoopIteration } from "@intentic/sandbox-contract/schemas/loops";
import type { Workflow, WorkflowRun, WorkflowStep, WorkflowStepRun } from "@intentic/sandbox-contract/schemas/workflows";
import { SETTLES, waitFor } from "@intentic/testing/bun";
import { restartResume } from "../agent/run/turn/recovery/restart-resume-policy.js";
import type { Services } from "../composition.js";
import { loopDaemon, saying, tempRoot, writing } from "../loops/loop-daemon.testing.js";
import { recoverKinds } from "../seams/restart/in-flight.testing.js";
import type { TurnStarter } from "../seams/turn-starter.js";
import { drivenBy } from "../seams/turn-starter.testing.js";
import { abandonRun, openRun, runWorkflow, stopWorkflowRun, workflowRunning, workflowsInFlight } from "./workflow-runner.js";

// The scheduler's graph end to end: the seam between steps, not a step's own loop (loops/loop-runner.integration.test.ts).

const REPOS = [{ repo: "root", base: "1111111111111111111111111111111111111111" }];

const step = (id: string, over: Partial<WorkflowStep> = {}): WorkflowStep => ({
    id,
    title: id,
    goal: `${id} is done`,
    prompt: `do ${id}`,
    needs: [],
    handoff: "fresh",
    output: { kind: "claim" },
    checks: [],
    context: "fresh",
    ...over,
});

// Nothing to write and nothing to check: done when its one turn ends.
const once = (id: string, over: Partial<WorkflowStep> = {}): WorkflowStep => step(id, { output: { kind: "none" }, ...over });

const workflow = (steps: WorkflowStep[], maxParallel = 4): Workflow => ({ id: "wf", name: "a workflow", steps, maxParallel });

const stepOf = (conversationId: string | undefined): string => conversationId?.split("-").slice(2).join("-") ?? "";

// Every step claims done on the round its brief names.
const claiming = (root: string, turns: AgentTurn[] = [], costUsd = 0): TurnStarter["stream"] =>
    writing(root, ({ conversationId, n }) => ({ done: true, reason: `${stepOf(conversationId)} says so`, data: { round: n } }), turns, { kind: "usage", costUsd });

const ran = async (services: Services, design: Workflow, turn: TurnStarter["stream"], request?: string) => {
    const run = await services.workflowRuns.start(openRun(design, REPOS, 1, request));
    await runWorkflow(drivenBy(services, turn), run);
    return recorded(services, run.runId);
};

const recorded = async (services: Services, runId: string) => {
    const run = await services.workflowRuns.get(runId);
    return { run, step: Object.fromEntries((run?.steps ?? []).map((entry) => [entry.stepId, entry])) };
};

const statesOf = (steps: Record<string, WorkflowStepRun>): Record<string, string> => Object.fromEntries(Object.entries(steps).map(([id, { state }]) => [id, state]));

test("steps run in dependency order, and a fan-in waits for every branch and is handed all of them", async () => {
    const root = tempRoot();
    const turns: AgentTurn[] = [];
    const design = workflow([step("merge", { needs: ["left", "right"] }), step("left", { needs: ["plan"] }), step("right", { needs: ["plan"] }), step("plan")]);
    const { run } = await ran(loopDaemon(root), design, claiming(root, turns));

    expect(run?.state).toBe("done");
    const order = turns.map((turn) => stepOf(turn.conversationId));
    expect([order[0], order.slice(1, 3).toSorted(), order[3]]).toEqual(["plan", ["left", "right"], "merge"]);
    expect(turns[0]?.prompt).not.toContain("says so");
    expect(turns[1]?.prompt).toContain("plan says so");
    expect(turns[3]?.prompt).toContain("left says so");
    expect(turns[3]?.prompt).toContain("right says so");
});

test("a step's turn is the request byte for byte, on the model choice, shared base, ceiling and held landing the step names", async () => {
    const services = loopDaemon(tempRoot());
    const turns: AgentTurn[] = [];
    const pick = { agent: "codex", harness: "claude-code", account: "codex-account-2", model: "gpt-5.6", actsAs: "release-reviewer" } as const;
    const design = workflow([once("only", { ...pick, prompt: undefined, goal: undefined, maxSpendUsd: 3.5 })]);
    const { step: steps } = await ran(services, design, saying(turns), " make the importer handle empty files ");

    expect(turns).toMatchObject([{ ...pick, prompt: "make the importer handle empty files", worktreeBase: REPOS, autoLand: false }]);
    expect((await services.loops.get(steps["only"]?.conversationId ?? ""))?.maxSpendUsd).toBe(3.5);
});

test("a long response is handed on whole, through a file its short preview names", async () => {
    const root = tempRoot();
    const full = `BEGIN\n${"middle\n".repeat(2_000)}END`;
    const turns: AgentTurn[] = [];
    const { run, step: steps } = await ran(
        loopDaemon(root),
        workflow([once("write"), once("read", { needs: ["write"] })]),
        saying(turns, { kind: "delta", text: full }),
    );

    const { reportPath = "", report = "" } = steps["write"] ?? {};
    expect(reportPath).toBe(`.intentic/records/artifacts/workflow-runs/${run?.runId}/write.md`);
    expect(await readFile(join(root, reportPath), "utf8")).toBe(full);
    expect(report.length).toBeLessThan(full.length);
    expect(turns[1]?.prompt).toContain(reportPath);
});

test("a step whose model was refused fails, skips everything downstream of it, and leaves the branch beside it alone", async () => {
    const root = tempRoot();
    const refused = saying([], { kind: "error", message: "Claude subscription access is disabled" });
    const design = workflow([step("root"), once("bad", { needs: ["root"] }), step("after-bad", { needs: ["bad"] }), step("sibling", { needs: ["root"] })]);
    const { run, step: steps } = await ran(loopDaemon(root), design, (turn, signal) =>
        (stepOf(turn.conversationId) === "bad" ? refused : claiming(root))(turn, signal),
    );

    expect(run?.state).toBe("failed");
    expect(statesOf(steps)).toEqual({ root: "done", bad: "failed", "after-bad": "skipped", sibling: "done" });
    expect(steps["bad"]?.detail).toContain("Claude subscription");
    expect(steps["after-bad"]?.detail).toContain(`"bad"`);
});

// Turns that stay open until let go, counting how many are.
const heldOpen = () => {
    const { promise, resolve } = Promise.withResolvers<void>();
    const seen = { active: 0, peak: 0, release: () => resolve() };
    const turn: TurnStarter["stream"] = async function* held() {
        seen.active += 1;
        seen.peak = Math.max(seen.peak, seen.active);
        await promise;
        seen.active -= 1;
        yield { kind: "done" };
    };
    return { seen, turn };
};

test("maxParallel bounds how many steps are inside a turn at once", async () => {
    const services = loopDaemon(tempRoot());
    const { seen, turn } = heldOpen();
    const running = ran(services, workflow(["a", "b", "c", "d"].map((id) => once(id)), 2), turn);
    try {
        await waitFor(() => expect(seen.active).toBe(2), SETTLES);
    } finally {
        seen.release();
    }
    expect((await running).run?.state).toBe("done");
    expect(seen.peak).toBe(2);
});

test("only so many runs go at once across the sandbox, and one stopped while it waits its turn never starts", async () => {
    const services = loopDaemon(tempRoot());
    const { seen, turn } = heldOpen();
    const design = workflow([once("only")]);
    const runs: WorkflowRun[] = [];
    for (let n = 0; n < 6; n += 1) {
        runs.push(await services.workflowRuns.start(openRun(design, REPOS, n)));
    }
    const driving = runs.map((run) => runWorkflow(drivenBy(services, turn), run));
    // The slots are the module's, shared by every test here: released whatever fails.
    try {
        await waitFor(() => expect(seen.active).toBe(4), SETTLES);
        expect(stopWorkflowRun(runs[4]?.runId ?? "")).toBe(true);
        await driving[4];
    } finally {
        seen.release();
    }
    await Promise.all(driving);

    expect(seen.peak).toBe(4);
    const states = await Promise.all(runs.map(async ({ runId }) => (await services.workflowRuns.get(runId))?.state));
    expect(states).toEqual(["done", "done", "done", "done", "stopped", "done"]);
});

test("stopping a run cuts off the step in flight and opens neither one queued behind maxParallel nor one downstream", async () => {
    const services = loopDaemon(tempRoot());
    const run = await services.workflowRuns.start(openRun(workflow([step("slow"), step("queued"), step("after", { needs: ["slow"] })], 1), REPOS, 1));
    // Never writes its output, so only the stop ends it.
    const stopping: TurnStarter["stream"] = async function* stopping() {
        stopWorkflowRun(run.runId);
        yield { kind: "done" };
    };
    await runWorkflow(drivenBy(services, stopping), run);

    const { run: settled, step: steps } = await recorded(services, run.runId);
    expect(settled?.state).toBe("stopped");
    expect(statesOf(steps)).toEqual({ slow: "stopped", queued: "stopped", after: "stopped" });
    expect(steps["slow"]?.iterations).toBe(1);
    expect(await services.loops.get(steps["queued"]?.conversationId ?? "")).toBeUndefined();
    expect(workflowRunning(run.runId)).toBe(false);
});

// The record a daemon death leaves behind: its first step as `cut` says, the second not started, and the first's loop
// with these rounds on it. The services handed back are the next daemon's, over the same files.
const strandedRun = async (cut: Partial<WorkflowStepRun>, { rounds = [], resumed = 0, maxSpendUsd = 5 }: { rounds?: LoopIteration[]; resumed?: number; maxSpendUsd?: number } = {}) => {
    const root = tempRoot();
    const before = loopDaemon(root);
    const opened = openRun(workflow([step("cut", { maxSpendUsd }), step("after", { needs: ["cut"] })]), REPOS, 1);
    const [first, second] = opened.steps as [WorkflowStepRun, WorkflowStepRun];
    await before.workflowRuns.start({ ...opened, resumed, steps: [{ ...first, startedAt: 1, ...cut }, second] });
    if (cut.state === "running") {
        await before.loops.start(
            { conversationId: first.conversationId, goal: "cut is done", prompt: "do cut", context: "fresh", output: { kind: "claim" }, checks: [], maxIterations: 20, stallLimit: 3, isolated: true, worktreeBase: REPOS, autoLand: false, maxSpendUsd },
            2,
        );
        for (const round of rounds) {
            await before.loops.recordIteration(first.conversationId, round);
        }
    }
    const services = loopDaemon(root);
    const turns: AgentTurn[] = [];
    const boot = async (policy: Parameters<typeof recoverKinds>[2]) => {
        await recoverKinds(drivenBy(services, claiming(root, turns, 0.25)), [workflowsInFlight], policy);
        await waitFor(async () => expect((await services.workflowRuns.get(opened.runId))?.state).not.toBe("running"), SETTLES);
        return { ...(await recorded(services, opened.runId)), loop: await services.loops.get(first.conversationId), turns };
    };
    return { runId: opened.runId, services, boot };
};

const RESUMES = { resume: true, asked: false } as const;
const spent = (n: number): LoopIteration => ({ n, at: n, outcome: "continue", changed: true, costUsd: 0.5 });

test("a resumed run replays the step that already finished instead of paying for it again", async () => {
    const { boot } = await strandedRun({ state: "done", iterations: 1, document: { done: true, reason: "settled last time" } });
    const { run, turns } = await boot(RESUMES);
    expect(run?.state).toBe("done");
    expect(turns).toHaveLength(1);
    expect(turns[0]?.prompt).toContain("settled last time");
});

test("a step the daemon died under carries its loop on, driven once: next round, its spend still counted", async () => {
    const { boot } = await strandedRun({ state: "running" }, { rounds: [spent(1), spent(2)] });
    const { run, step: steps, loop, turns } = await boot(RESUMES);

    expect(run).toMatchObject({ state: "done", resumed: 1 });
    expect(steps["cut"]).toMatchObject({ state: "done", iterations: 3, costUsd: 1.25 });
    // Loop recovery leaves a workflow's loop to the workflow, so neither the round nor the resume is counted twice.
    expect(loop).toMatchObject({ startedAt: 2, resumed: 0, iterations: [{ n: 1 }, { n: 2 }, { n: 3 }] });
    expect(turns.map((turn) => stepOf(turn.conversationId))).toEqual(["cut", "after"]);
});

test("a step the daemon died under keeps its spend ceiling: one already reached runs no further round", async () => {
    const { boot } = await strandedRun({ state: "running" }, { rounds: [spent(1), spent(2)], maxSpendUsd: 1 });
    const { run, step: steps, turns } = await boot(RESUMES);
    expect(turns).toEqual([]);
    expect(run?.state).toBe("overspent");
    expect(steps["cut"]).toMatchObject({ state: "failed", loopState: "overspent", iterations: 2, costUsd: 1 });
    expect(steps["after"]?.state).toBe("skipped");
});

// "Live" is counted off the steps as well as the run, so one closed with a step still running reads as working for good.
test.each([
    ["resumes nothing", restartResume({ ownerAsked: true, storm: true, autoResumeOnRestart: true }), 0, "stopped", "restart storm"],
    ["has resumed it too often already", RESUMES, 2, "error", "died under this run 3 times"],
] as const)("a boot that %s closes the run, its steps and its loop, and runs no step", async (_name, policy, resumed, state, said) => {
    const { boot } = await strandedRun({ state: "running" }, { resumed });
    const { run, step: steps, loop, turns } = await boot(policy);
    expect(run).toMatchObject({ state, detail: expect.stringContaining(said) });
    expect(statesOf(steps)).toEqual({ cut: "stopped", after: "stopped" });
    expect(loop?.state).toBe(state);
    expect(turns).toEqual([]);
});

test("a run nothing is driving can still be stopped, steps and all", async () => {
    const { runId, services } = await strandedRun({ state: "running" });
    expect(stopWorkflowRun(runId)).toBe(false);
    await abandonRun(services, (await services.workflowRuns.get(runId)) as WorkflowRun);

    const { run, step: steps } = await recorded(services, runId);
    expect(run).toMatchObject({ state: "stopped", endedAt: expect.any(Number) });
    expect(statesOf(steps)).toEqual({ cut: "stopped", after: "stopped" });
});
