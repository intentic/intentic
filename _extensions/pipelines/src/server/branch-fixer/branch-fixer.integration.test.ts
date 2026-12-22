import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ciFixConversationId } from "@intentic/sandbox-contract/ids/conversation-ids";
import type { AgentSummary } from "@intentic/sandbox-contract/schemas/agents";
import type { CiFailedStep, PipelineRun } from "@intentic/sandbox-contract/schemas/ci";
import { unstubbed } from "@intentic/testing";
import { agentCard, pipelineRun } from "../../testing.js";
import type { PipelinesDaemon } from "../daemon.js";
import type { CiProject, Repair } from "../repair.js";
import { branchFixer } from "./branch-fixer.js";

/* A failing branch that is no main line is owed the board's own Fix without a press (2026-12-21): what the sandbox is told
   of each, once it is about to start on one, and what makes it ask again. When it starts (while the `pipeline-fix` job is
   on a rung, whatever main's repair job is on), how many, and never twice on one failure, are the sandbox's own (its
   extensions/problems/ suites). A failed job's log is kept on disk as the press keeps it. */

const WEB: CiProject = { repo: "web", host: "github", project: "acme/shop-web", branches: ["main"], named: true, concluded: [] };
// A job that died before a line of the repository ran: the runner's failure, which the press refuses as "Not the code".
const RUNNER_DIED: CiFailedStep = { job: "verify", id: 1, step: "Set up job", steps: ["Set up job"] };

const harness = () => {
    const state = {
        runs: [] as PipelineRun[],
        // What each run's failed jobs died in; absent, a test step of the repository's own.
        steps: {} as Record<number, CiFailedStep[]>,
        agents: [] as AgentSummary[],
        // Each run whose failed steps were read off the forge.
        read: [] as number[],
        // How often the sandbox was told that what is owed may have moved.
        moved: 0,
        // The owner's two push settings.
        pushBranchFixes: true,
        pushFixes: true,
    };
    // A run that failed minutes ago on a branch of its own.
    const fails = (runId: number): PipelineRun => {
        const run = pipelineRun({ runId, branch: `bump/${runId}`, sha: `sha${runId}`, workflow: "CI", createdAt: runId * 1_000 });
        state.runs.push(run);
        return run;
    };
    const refuses = async () => ({ kind: "refused" as const, reason: "nothing here presses" });
    const repair = unstubbed<Repair>("repair", {
        daemon: unstubbed<PipelinesDaemon>("daemon", {
            runs: async () => ({ repos: [], runs: state.runs }),
            mainLines: async () => [WEB],
            roster: async () => state.agents,
            archivedIds: async () => [],
            failedSteps: async (_repo, runId) => {
                state.read.push(runId);
                return state.steps[runId] ?? [{ job: "verify", id: runId * 10, step: "Run tests", steps: ["Run tests"] }];
            },
            jobLog: async () => "FAIL src/a.test.ts > adds",
        }),
        // Told on the branches' own job alone: main's repair is owed nothing.
        desks: {
            "pipeline-fix": { owedChanged: () => void (state.moved += 1), start: refuses },
            "pipeline-repair": { owedChanged: () => expect.unreachable("main's repair names nothing owed"), start: refuses },
        },
        logger: { info: () => undefined, warn: () => undefined },
        pushBranchFixes: async () => state.pushBranchFixes,
        pushFixes: async () => state.pushFixes,
        knownRun: () => undefined,
        logsRoot: mkdtempSync(join(tmpdir(), "ci-logs-")),
    });
    const fixer = branchFixer(repair);
    return { state, fails, fixer, owed: async () => (await fixer.owed()).map(({ id }) => id) };
};

test("a failed branch is owed the press's own turn, read off the forge only once one is about to start on it", async () => {
    const { state, fails, fixer } = harness();
    const run = fails(7);
    const [owed] = await fixer.owed();
    expect(owed).toMatchObject({ id: ciFixConversationId("web", 7), since: 7_000 });
    expect(state.read).toEqual([]);
    const problem = await owed?.problem();
    expect(problem).toMatchObject({ id: ciFixConversationId("web", 7), title: "Fix CI: web" });
    expect(problem?.brief).toContain(`failed on branch ${run.branch} (${run.url})`);
    // The first on the branch: nobody came before it.
    expect(problem?.brief).toStartWith("The CI pipeline for the workspace repo");
    expect(state.read).toEqual([7]);
});

test("its fix goes to the branch that failed, or through review with the setting off", async () => {
    const { state, fails, fixer } = harness();
    const { branch } = fails(7);
    const briefed = async () => (await (await fixer.owed())[0]?.problem())?.brief;
    const pushing = await briefed();
    expect(pushing).toContain(`YOU PUSH YOUR FIX TO ${branch} YOURSELF`);
    expect(pushing).toContain(`git push origin HEAD:${branch}`);
    expect(pushing).not.toContain("goes through review");
    state.pushBranchFixes = false;
    const reviewed = await briefed();
    expect(reviewed).toContain("commit your fix and it goes through review");
    expect(reviewed).not.toContain("YOU PUSH YOUR FIX");
});

test("an agent on a branch others already worked on is told who they were", async () => {
    const { state, fails, fixer } = harness();
    fails(6);
    fails(7).branch = "bump/6";
    state.agents.push(agentCard(ciFixConversationId("web", 6), { status: "idle" }));
    const [owed] = await fixer.owed();
    expect(owed?.id).toBe(ciFixConversationId("web", 7));
    expect((await owed?.problem())?.brief).toStartWith(`Fix agents already worked on bump/6 since it last passed, and it still fails: ${ciFixConversationId("web", 6)}.`);
});

test("a run the runner failed needs no agent, is owed none again, and its branch is read afresh once it runs again", async () => {
    const { state, fails, fixer, owed } = harness();
    const failed = fails(7);
    state.steps[7] = [RUNNER_DIED];
    expect(await (await fixer.owed())[0]?.problem()).toBeUndefined();
    // Another failure of the branch may be the code's, so the sandbox is told to ask again.
    expect(state.moved).toBe(1);
    expect(await owed()).toEqual([]);
    // Re-run under the id it failed with, and failing on the code this time.
    await fixer.heard({ kind: "run", run: { ...failed, status: "running" } });
    expect(await owed()).toEqual([ciFixConversationId("web", 7)]);
});

test("a run that finished on a branch, and one of this extension's fix agents ending, move what is owed; a main line, a release, a run still going or anybody else's turn does not", async () => {
    const { state, fails, fixer } = harness();
    const failed = fails(7);
    await fixer.heard({ kind: "run", run: pipelineRun({ runId: 8, branch: "main" }) });
    await fixer.heard({ kind: "run", run: pipelineRun({ runId: 9, branch: "v1.4.0" }) });
    await fixer.heard({ kind: "run", run: { ...failed, status: "running" } });
    fixer.settled("chat-about-lunch");
    expect(state.moved).toBe(0);
    await fixer.heard({ kind: "run", run: failed });
    fixer.settled(ciFixConversationId("web", 6));
    expect(state.moved).toBe(2);
    // One it is on is owed none.
    state.agents.push(agentCard(ciFixConversationId("web", 7)));
    expect(await fixer.owed()).toEqual([]);
});
