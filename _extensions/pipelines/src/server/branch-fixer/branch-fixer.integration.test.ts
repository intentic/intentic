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
import type { OwnerStepKept, RepairStore } from "../repair-store.js";
import { releaseAgents } from "../release-fixer/release-failures.js";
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
        // What each run's failed job printed; absent, a failing test.
        logs: {} as Record<number, string>,
        // The store's own: the failed releases, and the step each fix agent left.
        releases: {} as Awaited<ReturnType<RepairStore["releases"]>>,
        left: {} as Record<string, OwnerStepKept>,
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
            jobLog: async (_repo, jobId) => state.logs[jobId / 10] ?? "FAIL src/a.test.ts > adds",
        }),
        store: unstubbed<RepairStore>("store", {
            releases: async () => state.releases,
            changeReleases: async (change) => (state.releases = change(state.releases)),
            ownerSteps: async () => state.left,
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
    // A release's run of the publish workflow, as the feed tells of it: the only one the board still lists by then.
    const release = async (runId: number, over: Partial<PipelineRun> = {}): Promise<PipelineRun> => {
        const run = pipelineRun({ runId, branch: `v1.${runId}.0`, sha: `rel${runId}`, workflow: "webstore publish", createdAt: runId * 1_000, ...over });
        state.runs = [run];
        await fixer.heard({ kind: "run", run });
        return run;
    };
    return { state, repair, fails, release, fixer, owed: async () => (await fixer.owed()).map(({ id }) => id) };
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

test("a run that finished on a branch, and one of this extension's fix agents ending, move what is owed; a main line, a run still going or anybody else's turn does not", async () => {
    const { state, fails, fixer } = harness();
    const failed = fails(7);
    await fixer.heard({ kind: "run", run: pipelineRun({ runId: 8, branch: "main" }) });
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

// 2027-01-01: "Release v1.508.0 failed" waited in the Inbox for a press, where every other branch got its agent by itself.
test("a failed release is owed an agent too, whose fix goes through review and who is told to leave the tag alone", async () => {
    const { state, release, fixer, owed } = harness();
    await release(7);
    expect(state.moved).toBe(1);
    expect(await owed()).toEqual([ciFixConversationId("web", 7)]);
    const brief = (await (await fixer.owed())[0]?.problem())?.brief;
    expect(brief).toStartWith("v1.7.0 is a release's tag");
    expect(brief).toContain("failed on branch v1.7.0");
    expect(brief).toContain("commit your fix and it goes through review");
    expect(brief).not.toContain("YOU PUSH YOUR FIX");
});

// That publish failed on one missing field of the store's dashboard for forty releases in a row, with one agent's step for it.
test("a later release that fails on what an earlier one's agent left a step for starts nobody and wears that step; one that fails on something else gets an agent", async () => {
    const { state, repair, release, fixer, owed } = harness();
    const refused = (version: string): string => `Error: publish failed (400): ${version} does not meet the requirements`;
    const agent = ciFixConversationId("web", 7);
    state.logs = { 7: refused("1.7.0"), 8: refused("1.8.0"), 9: refused("1.9.0"), 10: "Error: publish failed (401): the token has expired" };
    await release(7);
    state.agents.push(agentCard(agent, { status: "idle" }));
    state.left[agent] = { step: "Fill the privacy field, then Re-run.", at: 1 };
    for (const runId of [8, 9]) {
        const run = await release(runId);
        expect(await releaseAgents(repair, state.runs)).toEqual([]);
        expect(await owed()).toEqual([ciFixConversationId("web", runId)]);
        expect(await (await fixer.owed())[0]?.problem()).toBeUndefined();
        expect(await owed()).toEqual([]);
        expect(await releaseAgents(repair, state.runs)).toEqual([{ repo: "web", runId: run.runId, conversationId: agent }]);
    }
    await release(10);
    const [different] = await fixer.owed();
    expect(different?.id).toBe(ciFixConversationId("web", 10));
    expect((await different?.problem())?.brief).toStartWith(`Fix agents already worked on the releases' webstore publish since it last passed, and it still fails: ${agent}.`);
});
