import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ExtensionCaller } from "@intentic/extension-api";
import { ciFixConversationId } from "@intentic/sandbox-contract/ids/conversation-ids";
import type { AgentSummary } from "@intentic/sandbox-contract/schemas/agents";
import type { CiFailedStep, PipelineRun } from "@intentic/sandbox-contract/schemas/ci";
import { unstubbed } from "@intentic/testing";
import { SETTLES, waitFor } from "@intentic/testing/bun";
import { agentCard, pipelineRun } from "../../testing.js";
import { branchFixer, resetBranchFixer } from "./branch-fixer.js";
import type { AgentRun, Job, PipelinesDaemon } from "../daemon.js";
import { opt } from "../opt.js";
import type { CiProject, Repair } from "../repair.js";

/* A failing branch that is no main line gets the board's own Fix pressed for it by the backend (2026-12-21): while the
   `pipeline-fix` job is on a rung, once per failure, as the extension. Where main's repair job sits is none of its
   business: the stand-in for what main's fix agent works with (repair.ts) has no switch to ask. The daemon is stood in
   for by what the pass asks of it (daemon.ts); a failed job's log is kept on disk as the press keeps it. */

const WEB: CiProject = { repo: "web", host: "github", project: "acme/shop-web", branches: ["main"], named: true, concluded: [] };
// A job that died before a line of the repository ran: the runner's failure, which the press refuses as "Not the code".
const RUNNER_DIED: CiFailedStep = { job: "verify", id: 1, step: "Set up job", steps: ["Set up job"] };

interface State {
    // The setup the `pipeline-fix` job is on, as GET /settings/model-roles serves it; undefined is "Not assigned".
    on: string | undefined;
    // The same of main's `pipeline-repair` job.
    repairOn: string | undefined;
    readonly runs: PipelineRun[];
    // What each run's failed jobs died in; absent, a test step of the repository's own.
    readonly steps: Record<number, CiFailedStep[]>;
    readonly agents: Map<string, AgentSummary>;
    // Every turn the daemon was asked to start, and as whom.
    readonly said: { readonly turn: AgentRun; readonly as: ExtensionCaller | undefined }[];
    // Each run whose failed steps were read off the forge.
    readonly read: number[];
    // A conversation the daemon refuses to start.
    refuse: string | undefined;
    readonly logged: string[];
}

const harness = (switches: { readonly on?: string | undefined; readonly repairOn?: string | undefined } = {}) => {
    // A pass on a nudge within the test's patience; each test asks for its passes by hand besides.
    resetBranchFixer({ passDelayMs: 5 });
    const now = Date.now();
    const state: State = {
        on: "on" in switches ? switches.on : "high",
        repairOn: "repairOn" in switches ? switches.repairOn : "high",
        runs: [],
        steps: {},
        agents: new Map(),
        said: [],
        read: [],
        refuse: undefined,
        logged: [],
    };
    // A run that failed minutes ago on a branch of its own, `minutes` saying which is newest (the lowest).
    const fails = (runId: number, minutes: number): PipelineRun => {
        const run = pipelineRun({ runId, branch: `bump/${runId}`, sha: `sha${runId}`, workflow: "CI", createdAt: now - minutes * 60_000 });
        state.runs.push(run);
        return run;
    };
    const job = (id: string, label: string, on: string | undefined): Job => ({
        id,
        label,
        blurb: label,
        kind: "run",
        icon: "wave-pulse",
        setup: "high",
        extension: "intentic.pipelines",
        enabled: true,
        ...opt("on", on),
    });
    const daemon = unstubbed<PipelinesDaemon>("daemon", {
        jobs: async () => [job("pipeline-fix", "Pipeline fixes", state.on), job("pipeline-repair", "Main CI repair", state.repairOn)],
        runs: async () => ({ repos: [], runs: state.runs }),
        mainLines: async () => [WEB],
        roster: async () => [...state.agents.values()],
        archivedIds: async () => [],
        failedSteps: async (_repo, runId) => {
            state.read.push(runId);
            return state.steps[runId] ?? [{ job: "verify", id: runId * 10, step: "Run tests", steps: ["Run tests"] }];
        },
        jobLog: async () => "FAIL src/a.test.ts > adds",
        say: async (turn, as) => {
            const id = turn.conversationId ?? "";
            if (id === state.refuse) {
                throw Object.assign(new Error("no model can serve this job"), { status: 409 });
            }
            state.said.push({ turn, as });
            state.agents.set(id, agentCard(id));
            return { delivered: "started", run: `r${state.said.length}` };
        },
    });
    const repair = unstubbed<Repair>("repair", {
        daemon,
        logger: { info: (_fields, message) => void state.logged.push(message), warn: (_fields, message) => void state.logged.push(message) },
        knownRun: () => undefined,
        logsRoot: mkdtempSync(join(tmpdir(), "ci-logs-")),
    });
    return { state, fails, fixer: branchFixer(repair) };
};

const startedOn = (state: State): (string | undefined)[] => state.said.map(({ turn }) => turn.conversationId);

test("a code failure on a branch starts exactly one agent, under the pipeline-fix job, as the extension", async () => {
    const { state, fails, fixer } = harness();
    const run = fails(7, 5);
    expect(await fixer.pass()).toEqual([ciFixConversationId("web", 7)]);
    expect(state.said).toHaveLength(1);
    const [{ turn, as } = { turn: undefined, as: undefined }] = state.said;
    // The press's own turn with nobody pressing: no caller, no model of its own, an isolated worktree, the job's setup.
    expect(as).toBeUndefined();
    expect(turn).toMatchObject({ conversationId: ciFixConversationId("web", 7), isolated: true, job: "pipeline-fix", errand: "ci-fix", title: "Fix CI: web" });
    expect(turn?.model).toBeUndefined();
    expect(turn?.unattended).toBeUndefined();
    // Its fix goes through review like every pressed branch fix: nothing tells it to push.
    expect(turn?.prompt).toContain(`failed on branch ${run.branch} (${run.url})`);
    expect(turn?.prompt).toContain("commit your fix and it goes through review");
    expect(turn?.prompt).not.toContain("YOU PUSH YOUR FIX");
    // A second pass finds the attempt and starts nothing more, and reads no log again.
    expect(await fixer.pass()).toEqual([]);
    expect(state.said).toHaveLength(1);
    expect(state.read).toEqual([7]);
});

// The two jobs are two switches: until 2026-12-21 the branches' agent also asked the setting main's repair had.
test("with Pipeline fixes on a rung and Main CI repair on none a pass starts its agent, and with the reverse it starts nobody", async () => {
    const mainOff = harness({ repairOn: undefined });
    mainOff.fails(7, 5);
    expect(await mainOff.fixer.pass()).toEqual([ciFixConversationId("web", 7)]);
    expect(mainOff.state.said.map(({ turn }) => turn.job)).toEqual(["pipeline-fix"]);

    const { state, fails, fixer } = harness({ on: undefined, repairOn: "high" });
    fails(8, 5);
    expect(await fixer.pass()).toEqual([]);
    expect(state.read).toEqual([]);
    expect(state.said).toEqual([]);
});

test("with the job on no rung, a pass reads nothing and starts nobody", async () => {
    const { state, fails, fixer } = harness({ on: undefined });
    fails(7, 5);
    expect(await fixer.pass()).toEqual([]);
    expect(state.read).toEqual([]);
    expect(state.said).toEqual([]);
    // Placed on a rung in Sandbox ▸ Agent ▸ Jobs, the next pass starts on it.
    state.on = "medium";
    expect(await fixer.pass()).toHaveLength(1);
});

test("a run the runner failed starts nobody, and its logs are not read again", async () => {
    const { state, fails, fixer } = harness();
    const failed = fails(7, 5);
    state.steps[7] = [RUNNER_DIED];
    expect(await fixer.pass()).toEqual([]);
    expect(await fixer.pass()).toEqual([]);
    expect(state.said).toEqual([]);
    expect(state.read).toEqual([7]);
    // Re-run under the id it failed with, and failing on the code this time: read afresh.
    await fixer.heard({ kind: "run", run: { ...failed, status: "running" } });
    state.steps[7] = [{ job: "verify", id: 70, step: "Run tests", steps: ["Run tests"] }];
    expect(await fixer.pass()).toEqual([ciFixConversationId("web", 7)]);
    expect(state.read).toEqual([7, 7]);
});

test("a pick that was the runner's leaves its room to the failure behind it, in the same pass", async () => {
    const { state, fails, fixer } = harness();
    // Four failing branches, the three newest the runner's: three may start at once, and none of those does.
    fails(1, 40);
    for (const runId of [2, 3, 4]) {
        fails(runId, 10 * (5 - runId));
        state.steps[runId] = [RUNNER_DIED];
    }
    expect(await fixer.pass()).toEqual([ciFixConversationId("web", 1)]);
    expect(startedOn(state)).toEqual([ciFixConversationId("web", 1)]);
});

test("three run at once; the next starts when one of this extension's fix conversations settles", async () => {
    const { state, fails, fixer } = harness();
    for (const runId of [1, 2, 3, 4]) {
        fails(runId, 10 * (5 - runId));
    }
    // Newest first.
    expect(await fixer.pass()).toEqual([4, 3, 2].map((runId) => ciFixConversationId("web", runId)));
    // Somebody else's turn settling is none of this.
    fixer.settled("chat-about-lunch");
    // One of the three ends with its fix held for review: room for the fourth.
    const done = ciFixConversationId("web", 4);
    state.agents.set(done, agentCard(done, { status: "ready" }));
    fixer.settled(done);
    await waitFor(() => expect(startedOn(state)).toEqual([4, 3, 2, 1].map((runId) => ciFixConversationId("web", runId))), SETTLES);
    fixer.dispose();
});

test("a run that finished on a branch asks for a pass; one on a main line, a release or still going does not", async () => {
    const { state, fails, fixer } = harness();
    const failed = fails(7, 5);
    await fixer.heard({ kind: "run", run: pipelineRun({ runId: 8, branch: "main", createdAt: Date.now() }) });
    await fixer.heard({ kind: "run", run: pipelineRun({ runId: 9, branch: "v1.4.0", createdAt: Date.now() }) });
    await fixer.heard({ kind: "run", run: { ...failed, status: "running" } });
    // Nothing asked for a pass: none comes, however long the burst's wait.
    await Bun.sleep(60);
    expect(state.said).toEqual([]);
    await fixer.heard({ kind: "run", run: failed });
    await waitFor(() => expect(startedOn(state)).toEqual([ciFixConversationId("web", 7)]), SETTLES);
    fixer.dispose();
});

test("a start the daemon refuses is logged and left, and the other branches still get their agents", async () => {
    const { state, fails, fixer } = harness();
    fails(1, 20);
    fails(2, 10);
    state.refuse = ciFixConversationId("web", 2);
    expect(await fixer.pass()).toEqual([ciFixConversationId("web", 1)]);
    expect(state.logged).toContain("ci branch fix: the fix agent did not start");
    // Nothing was filed for the refused one, so the next pass tries it again.
    state.refuse = undefined;
    expect(await fixer.pass()).toEqual([ciFixConversationId("web", 2)]);
});

test("once disposed, nothing more is asked for or started", async () => {
    const { state, fails, fixer } = harness();
    fails(7, 5);
    fixer.dispose();
    fixer.nudge();
    expect(await fixer.pass()).toEqual([]);
    expect(state.said).toEqual([]);
});
