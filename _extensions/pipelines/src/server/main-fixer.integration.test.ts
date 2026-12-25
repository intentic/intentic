import { readFileSync } from "node:fs";
import type { ActivityRow, ProblemDesk } from "@intentic/extension-api";
import { fakeExtensionApi } from "@intentic/extension-api/testing";
import type { AgentSummary } from "@intentic/sandbox-contract/schemas/agents";
import { fixAttemptId } from "@intentic/sandbox-contract/ids/conversation-ids";
import { type CiFailedStep, type CiMainLine, MAIN_FAILURE_STALE_MS, type PipelineRun } from "@intentic/sandbox-contract/schemas/ci";
import { planFixAttempt } from "@intentic/sandbox-contract/state/fix-attempt-plan";
import { SETTLES, waitFor } from "@intentic/testing/bun";
import type { FixJob } from "./ci-fix.js";
import type { AgentRun, CiFleet, PipelinesDaemon, UntestedFixes, UntestedParam } from "./daemon.js";
import { ciLogsRoot, jobLogPath } from "./job-logs.js";
import {
    fixerSettled,
    fixPressed,
    forgetFailure,
    jobFailed,
    mainFailures,
    resetMainFixer,
    RETRY_FIRST_MS,
    resumeMainFixer,
    retryFixer,
    runFinished,
    streakFixerFor,
} from "./main-fixer.js";
import { mainKnown } from "./main-known.js";
import type { FailedJob } from "./main-streak.js";
import type { Repair } from "./repair.js";
import { repairStore } from "./repair-store.js";
import { resumeRunnerWaits, runnerFailures } from "./runner-waits.js";

/* Main's CI has one fix agent: started with every job its first failed run failed, told each later run's failures as one
   message, and owning main's failure until main passes (2026-12-04): set going again when its turn breaks off, replaced
   when it is gone, and handing the failure to the owner only when a person stops it. (2026-11-26) The daemon's
   ci/main-fixer.integration.test.ts until main's fix agent moved into this extension: the daemon is stood in for by what
   the fixer asks of it (daemon.ts), and the record is the extension's own document. What the forge's API answers is the
   core's to read (its forge/ tests); here the forge's word arrives as the core hands it over, already read. */

const NO_ATTENTION = { plan: false, question: false, permission: false, capability: false, credential: false, conflict: false };
const FIXER = "fix-web-15";
// Said to a fix agent once main passes again: a word into its live turn, never a new turn's.
const MAY_STOP = "Finish what you are doing without starting anything new.";

const job = (runId: number, jobId: number, name = "verify-core", over: Partial<FailedJob> = {}): FailedJob => ({
    runId,
    jobId,
    name,
    branch: "main",
    workflow: "CI",
    sha: `sha${runId}`,
    url: `https://github.com/acme/web/actions/runs/${runId}/job/${jobId}`,
    step: "Run pnpm turbo run test",
    ...over,
});

const run = (runId: number, status: PipelineRun["status"], over: Partial<PipelineRun> = {}): PipelineRun => ({
    repo: "web",
    host: "github",
    project: "acme/web",
    runId,
    workflow: "CI",
    branch: "main",
    sha: `sha${runId}`,
    status,
    url: `https://github.com/acme/web/actions/runs/${runId}`,
    createdAt: runId,
    ...over,
});

const summary = (id: string, over: Partial<AgentSummary> = {}): AgentSummary => ({
    id,
    status: "running",
    provider: "claude",
    harness: "native",
    attention: { ...NO_ATTENTION },
    updatedAt: 1_000,
    ...over,
});

// A refusal as the daemon answers one: with its HTTP status.
const refusal = (status: number, message: string): Error & { readonly status: number } => Object.assign(new Error(message), { status });

interface Forge {
    // Each run's failed jobs as the core reads them off the forge (POST /ci/runs/failed-steps), and the names of its jobs
    // that passed.
    steps: Record<number, CiFailedStep[]>;
    passed: Record<number, string[]>;
    log: string;
    // What a job's check run says of it, by job id.
    annotations: Record<number, string[]>;
    // Runs read one by one, by id.
    runs: Record<number, PipelineRun>;
    // The token may not re-run: every re-run is refused.
    refuseRerun: boolean;
    // The fix agent's commits on main a run at each commit did not test, and what each was asked with.
    untested: Record<string, UntestedFixes>;
    asked: UntestedParam[];
}

const harness = async (repairOnLadder = true, line: Partial<CiMainLine> = {}) => {
    const fake = await fakeExtensionApi({ manifest: { publisher: "intentic", name: "pipelines", permissions: { work: true } } });
    // The fleet as the fixer sees it: who exists, who runs a turn now, and every word it was sent.
    const agents = new Map<string, AgentSummary>();
    const running = new Set<string>();
    // The attempts the sandbox started (`api.problems`), words said to the agent besides, and a word into its live turn that
    // it may stop.
    const started: { readonly job: FixJob; readonly conversationId: string; readonly prompt: string }[] = [];
    const said: { readonly turn: AgentRun }[] = [];
    const steered: { readonly conversationId: string; readonly text: string }[] = [];
    const told: string[] = [];
    const sentences: string[] = [];
    const logged: string[] = [];
    const reruns: string[] = [];
    const forge: Forge = { steps: {}, passed: {}, log: "FAIL src/a.test.ts > adds", annotations: {}, runs: {}, refuseRerun: false, untested: {}, asked: [] };
    const devices = new Map<string, { readonly distro?: string; readonly fleet: CiFleet }>();
    // The owner's two switches: whether the Main CI repair job is on a rung of the model ladder, and the `pushFixes`
    // setting. `refuseStarts`: the sandbox starts no agent now (no model can serve, it is full).
    const settings = { repairOnLadder, pushFixes: true, refuseStarts: false };
    // Conversations that refuse words said into them, as the daemon answers one that will not take a message.
    const refuseWords = new Set<string>();
    const project: CiMainLine = { repo: "web", host: "github", project: "acme/web", branches: ["main", "master"], named: false, concluded: [], ...line };
    const daemon: PipelinesDaemon = {
        mainLines: async () => [project],
        runs: async () => ({ repos: [], runs: [] }),
        listRuns: async () => Object.values(forge.runs).toSorted((a, b) => b.runId - a.runId),
        run: async (_repo, runId) => {
            const found = forge.runs[runId];
            if (found === undefined) {
                throw refusal(404, "Not Found");
            }
            return found;
        },
        failedSteps: async (_repo, runId) => forge.steps[runId] ?? [],
        passedJobs: async (_repo, runId) => forge.passed[runId] ?? [],
        allJobs: async () => [],
        workflow: async () => ({ called: {} }),
        jobLog: async () => forge.log,
        annotations: async (_repo, jobId) => forge.annotations[jobId] ?? [],
        rerunFailed: async (repo, runId) => {
            reruns.push(`${repo}/${runId}`);
            if (forge.refuseRerun) {
                throw refusal(502, "Resource not accessible by integration");
            }
        },
        untested: async (ask) => {
            forge.asked.push(ask);
            return forge.untested[ask.sha] ?? [];
        },
        localMain: async () => ({ local: [], text: "" }),
        claimMainLines: async () => {},
        handOverRepair: async () => ({ failures: {}, passes: {}, fleetReruns: {}, ownerSteps: {} }),
        // Its card as the daemon serves it: running while a turn is live; once that turn ended, with its work held on its
        // branch, unless a test settled it some other way.
        agent: async (id) => {
            const card = agents.get(id);
            if (card === undefined) {
                return undefined;
            }
            return running.has(id) ? { ...card, status: "running" } : card.status === "running" ? { ...card, status: "ready" } : card;
        },
        // The live roster leaves archived conversations out; the archive lists them, as the daemon's two reads do.
        roster: async () => [...agents.values()].filter((card) => card.archivedAt === undefined),
        archivedIds: async () => [...agents.values()].filter((card) => card.archivedAt !== undefined).map(({ id }) => id),
        latestTurn: async () => [],
        // Where the jobs sit is asked by the switch (repair-switch.ts); here the switch is `settings.repairOnLadder`.
        jobs: async () => [],
        placeOwnJob: async () => {},
        say: async (turn) => {
            const id = turn.conversationId ?? "";
            if (refuseWords.has(id)) {
                throw refusal(409, "this conversation takes no messages");
            }
            if (turn.prompt?.includes(MAY_STOP) === true) {
                steered.push({ conversationId: id, text: turn.prompt });
                return { delivered: "steered" };
            }
            said.push({ turn });
            if (running.has(id)) {
                return { delivered: "steered", run: "run-live" };
            }
            running.add(id);
            return { delivered: "started", run: "run-new" };
        },
        devices: async () =>
            [...devices].map(([id, device]) => ({
                id,
                hostId: id,
                label: id,
                online: true,
                facts: device.distro === undefined ? { features: ["ci-runners"] } : { features: ["ci-runners"], wsl: { distro: device.distro } },
            })) as never,
        ciFleet: async (id) => {
            const found = devices.get(id)?.fleet;
            if (found === undefined) {
                throw refusal(404, "no such computer");
            }
            return found;
        },
    };
    // The sandbox's own plan (its extensions/problems/): the attempt in play left alone, the newest one that ended carried
    // on, a fresh one beside one filed away.
    const deskOf = (as: FixJob): Pick<ProblemDesk, "start" | "owedChanged"> => ({
        owedChanged: () => undefined,
        start: async (problem, press = {}) => {
            if (settings.refuseStarts) {
                return { kind: "refused", reason: "no model can serve" };
            }
            const plan = planFixAttempt(problem.id, await daemon.roster(), [...agents.keys()], press.mode);
            if (plan.kind === "busy") {
                return { kind: "busy", conversationId: plan.conversationId, reason: plan.stance.hint };
            }
            const { conversationId, attempt } = plan;
            started.push({ job: as, conversationId, prompt: plan.kind === "continue" ? problem.nudge : problem.brief });
            agents.set(conversationId, summary(conversationId));
            running.add(conversationId);
            return { kind: "started", conversationId, attempt };
        },
    });
    const repair: Repair = {
        daemon,
        desks: { "pipeline-fix": deskOf("pipeline-fix"), "pipeline-repair": deskOf("pipeline-repair") },
        store: repairStore(fake.api),
        logger: {
            info: (_fields, message) => void logged.push(message),
            warn: (_fields, message) => void logged.push(message),
        },
        activity: async (row: ActivityRow) => {
            told.push(row.type);
            sentences.push(row.content);
        },
        repairOnLadder: async () => settings.repairOnLadder,
        pushFixes: async () => settings.pushFixes,
        pushBranchFixes: async () => expect.unreachable("main's fix agent goes by main's own push setting"),
        knownRun: () => undefined,
        hold: fake.api.work.hold,
        at: fake.api.work.at,
        logsRoot: ciLogsRoot(),
    };
    // The fix agent's turn ends, the way its card would read it.
    const settle = async (conversationId: string, over: Partial<AgentSummary>): Promise<void> => {
        running.delete(conversationId);
        agents.set(conversationId, summary(conversationId, over));
        await fixerSettled(repair, { conversationId });
    };
    const failure = async () => (await repair.store.failures())["web\nmain"];
    // A run finishing failed, as its frame says it: the forge lists the jobs it failed (one per name, ids from the run's
    // own), and the finished run hands them over.
    const failRun = async (runId: number, names: readonly string[] = ["verify-core"], over: Partial<PipelineRun> = {}): Promise<void> => {
        forge.steps[runId] = names.map((name, index) => ({ job: name, id: runId * 10 + index, step: "Run pnpm turbo run test", steps: ["Run pnpm turbo run test"] }));
        await runFinished(repair, run(runId, "failed", over));
    };
    return { fake, repair, project, agents, running, started, said, steered, told, sentences, logged, reruns, forge, devices, settings, settle, failure, failRun, refuseWords };
};

// Until a condition holds; the bound is a hang guard, never a measure of how long the handover takes.
const until = (holds: () => boolean): Promise<void> => waitFor(() => expect(holds()).toBe(true), { timeout: 5_000, interval: 10 });

beforeEach(() => resetMainFixer());

test("a run's failed jobs are parked while it goes on, and its finish starts one fix agent with all of them", async () => {
    const { repair, project, started, told, failure, failRun } = await harness();

    expect(await jobFailed(repair, project, job(41, 410))).toBe("code");
    expect(await jobFailed(repair, project, job(41, 411, "lint"))).toBe("code");
    expect(started).toEqual([]);
    // The banner reads the failure as it grows; nobody is on it yet, and nothing is heard until it is handed over.
    expect(await failure()).toMatchObject({ firstRunId: 41, runId: 41, count: 1, turns: 0, workflows: { CI: 41 }, heard: [] });
    expect((await mainFailures(repair))[0]).toMatchObject({ jobs: ["verify-core", "lint"] });

    await failRun(41, ["verify-core", "lint"]);

    expect(started.map(({ conversationId }) => conversationId)).toEqual([FIXER]);
    expect(started[0]!.prompt).toContain(`run 41 failed 2 jobs: "verify-core", "lint", on main of "web"`);
    expect(started[0]!.prompt).toContain("so this is the whole list of what it found wrong");
    expect(started[0]!.prompt).toContain("- [verify-core, lint] FAIL src/a.test.ts > adds");
    // Each whole log is kept on this machine and named, so a cause the digest cut off costs the agent no download, and
    // the API is named by the gateway address the placeholder token works through.
    const kept = jobLogPath(ciLogsRoot(), "web", 41, 410, "verify-core");
    expect(started[0]!.prompt).toContain(`whole log: ${kept}`);
    expect(readFileSync(kept, "utf8")).toBe("FAIL src/a.test.ts > adds");
    expect(started[0]!.prompt).toContain("$GITHUB_API_URL_<CONNECTION>");
    expect(started[0]!.job).toBe("pipeline-repair");
    // The brief is the sandbox's, and read as such by this opening (the contract's briefs/ci-fix-prompts.ts), so it stays
    // as it is.
    expect(started[0]!.prompt.startsWith(`Main's CI is failing: run 41 failed 2 jobs: "verify-core", "lint", on main of "web".`)).toBe(true);
    expect(told).toEqual(["ci.repair_started"]);
    expect(await failure()).toMatchObject({ count: 1, turns: 1, heard: ["41/410", "41/411"] });
    expect(await mainFailures(repair)).toEqual([
        {
            repo: "web",
            branch: "main",
            since: expect.any(Number),
            runId: 41,
            jobs: ["verify-core", "lint"],
            workflows: [{ name: "CI", runId: 41, jobs: ["verify-core", "lint"], since: expect.any(Number), failedAt: expect.any(Number) }],
            fixer: FIXER,
            decision: expect.objectContaining({ kind: "fix-up", conversationId: FIXER }),
            attempts: 1,
        },
    ]);
});

test("a fix agent the sandbox will not start leaves main's failure as it was, and the next failed run asks again", async () => {
    const { settings, started, told, logged, failure, failRun } = await harness();
    settings.refuseStarts = true;
    await failRun(41);
    expect(started).toEqual([]);
    expect(told).toEqual([]);
    expect(logged).toContain("ci repair: the fix agent did not start");
    expect(await failure()).toMatchObject({ turns: 0, heard: [], decisions: [] });
    settings.refuseStarts = false;
    await failRun(42);
    expect(started.map(({ conversationId }) => conversationId)).toEqual([FIXER]);
    expect(await failure()).toMatchObject({ turns: 1, heard: ["42/420"] });
});

test("a failed job is handed over while its run goes on, and the rest of the run follows without another turn", async () => {
    resetMainFixer({ handoverDelayMs: 20 });
    const { repair, project, running, started, said, failure, failRun } = await harness();

    await jobFailed(repair, project, job(41, 410));
    await until(() => started.length === 1);
    expect(started[0]!.prompt).toContain(`run 41 failed 1 job: "verify-core"`);
    expect(started[0]!.prompt).toContain("these are the jobs that have failed in it so far; any that fails later in it is sent to you as it fails");

    // The rest is the finish's to hand over, so the clock goes back to its real length once the first hand-over is on
    // file (nothing is parked or in flight then): the lint job the finish parks arms a clock of its own, and on a loaded
    // runner a 20 ms one beat the finish to it and said the run was still going.
    await waitFor(async () => expect((await failure())?.heard).toEqual(["41/410"]), SETTLES);
    resetMainFixer();
    running.delete(FIXER);
    await failRun(41, ["verify-core", "lint"]);
    expect(said.map((words) => words.turn.conversationId)).toEqual([FIXER]);
    expect(said[0]!.turn.prompt).toContain(`run 41 failed 1 job: "lint"`);
    expect(said[0]!.turn.prompt).toContain("It is the run this failure began in.");
    expect(said[0]!.turn.prompt).toContain("so this is the whole list of what it found wrong");
    // One run is one turn of the streak's count, however many messages it took.
    expect(await failure()).toMatchObject({ turns: 1, heard: ["41/410", "41/411"] });
});

test("each later run's failures go to the same agent as one message: into its live turn for free, a turn of its own when idle", async () => {
    const { agents, running, started, said, failure, failRun } = await harness();
    await failRun(41);

    await failRun(42, ["verify-core", "lint"]);
    expect(said.map((words) => [words.turn.conversationId, words.turn.job])).toEqual([[FIXER, "pipeline-repair"]]);
    // No model of its own: the sandbox runs an extension's own message on the job's setup (2026-12-14).
    expect(Object.keys(said[0]!.turn).toSorted()).toEqual(["conversationId", "errand", "job", "prompt"]);
    expect(said[0]!.turn.prompt).toContain(`run 42 failed 2 jobs: "verify-core", "lint"`);
    expect(said[0]!.turn.prompt).toContain("It is a later run, at commit sha42.");
    expect(said[0]!.turn.prompt).toContain("--- what failed ---\n2 failed jobs:");
    // Said as the sandbox's, never the owner's: named so, and read by this opening on a row from before the name (the
    // contract's briefs/ci-fix-prompts.ts).
    expect(said[0]!.turn.errand).toBe("ci-fix-nudge");
    expect(said[0]!.turn.prompt.startsWith(`More of main's CI failed: run 42 failed 2 jobs: "verify-core", "lint", on main of "web".`)).toBe(true);
    expect((await failure())?.turns).toBe(1);

    running.delete(FIXER);
    await failRun(43);
    expect(said).toHaveLength(2);
    expect(started).toHaveLength(1);
    expect(await failure()).toMatchObject({ runId: 43, count: 3, turns: 2, workflows: { CI: 43 } });
    // The jobs failing now are the newest finished run's word: lint passed in run 43.
    expect((await failure())?.findings.map(({ text }) => text)).toEqual(["verify-core"]);
    expect([...agents.values()].map(({ id }) => id)).toEqual([FIXER]);
});

// (2026-12-25) A run of main takes long enough that several started before a fix are still failing after it landed.
test("a run older than the fix agent's own fix, failing as it was told already, is heard and told to nobody", async () => {
    const { running, said, forge, logged, failure, failRun } = await harness();
    await failRun(41);
    running.delete(FIXER);
    forge.untested["sha42"] = [{ sha: "f1x", at: Date.now() + 60_000 }];

    await failRun(42);
    expect(said).toEqual([]);
    expect(forge.asked).toEqual([{ repo: "web", sha: "sha42", conversations: [FIXER] }]);
    expect(logged).toContain("ci repair: a run older than the fix failed as before, so nobody is told");
    // Main still fails, by its newest run, and the job is not judged a second time.
    expect(await failure()).toMatchObject({ runId: 42, count: 2, turns: 1, heard: ["41/410", "42/420"] });

    // The next run has the fix in it and fails the same: that is news.
    await failRun(43);
    expect(said).toHaveLength(1);
    expect(said[0]!.turn.prompt).toContain(`run 43 failed 1 job: "verify-core"`);
});

test("a run older than the fix is still told of what the fix was not made for: a new error, another job, a fix from before it was told", async () => {
    const { running, said, forge, failRun } = await harness();
    await failRun(41);
    running.delete(FIXER);
    const later = Date.now() + 60_000;

    // Another job beside the repeat: that one alone is told.
    forge.untested["sha42"] = [{ sha: "f1x", at: later }];
    await failRun(42, ["verify-core", "lint"]);
    expect(said.at(-1)!.turn.prompt).toContain(`run 42 failed 1 job: "lint"`);

    // The same job, with one error more than it was told.
    forge.untested["sha43"] = [{ sha: "f1x", at: later }];
    forge.log = "FAIL src/a.test.ts > adds\nFAIL src/b.test.ts > subtracts";
    await failRun(43);
    expect(said.at(-1)!.turn.prompt).toContain(`run 43 failed 1 job: "verify-core"`);

    // Both told now, and the only fix the run lacks is older than that.
    forge.untested["sha44"] = [{ sha: "0ld", at: 1 }];
    await failRun(44);
    expect(said.at(-1)!.turn.prompt).toContain(`run 44 failed 1 job: "verify-core"`);
    expect(said).toHaveLength(3);
});

test("a job heard twice, by its own webhook and by its finished run, is handed over once", async () => {
    const { repair, project, started, said, failRun } = await harness();

    await jobFailed(repair, project, job(41, 410));
    await failRun(41);
    await failRun(41);

    expect(started).toHaveLength(1);
    expect(said).toEqual([]);
});

// What the process held of a run that had not finished is gone after a restart; the forge's own list of the run's
// failed jobs, read when it finishes, is enough to hand it over whole.
test("a restart between a job failing and its run finishing loses nothing", async () => {
    const { repair, project, started, failure, failRun } = await harness();
    await jobFailed(repair, project, job(41, 410));

    resetMainFixer();
    await failRun(41);

    expect(started.map(({ conversationId }) => conversationId)).toEqual([FIXER]);
    expect(started[0]!.prompt).toContain(`run 41 failed 1 job: "verify-core"`);
    expect((await failure())?.heard).toEqual(["41/410"]);
});

test("a job of another branch is no failure of main's", async () => {
    const { repair, project, started, failure } = await harness();
    expect(await jobFailed(repair, project, job(41, 7, "verify-core", { branch: "agent/x" }))).toBe("skipped");
    expect(started).toEqual([]);
    expect(await failure()).toBeUndefined();
});

test("the fleet's failure is never the agent's: a run only the fleet failed is re-run once, then said", async () => {
    const { repair, project, forge, started, told, reruns, failure } = await harness();
    forge.steps[41] = [{ job: "verify-core", id: 8, step: "Set up job", steps: ["Set up job"] }];

    expect(await jobFailed(repair, project, job(41, 8, "verify-core", { step: "Set up job" }))).toBe("fleet");
    await runFinished(repair, run(41, "failed"));
    await runFinished(repair, run(41, "failed"));

    expect(started).toEqual([]);
    expect(await failure()).toBeUndefined();
    expect(reruns).toEqual(["web/41"]);
    expect(told).toEqual(["ci.fleet_rerun", "ci.fleet_failed"]);
});

test("a later pass of every workflow that failed ends the streak, and another workflow's pass does not", async () => {
    const { repair, running, steered, told, logged, failure, failRun } = await harness();
    await failRun(41);
    await failRun(43, ["analyze"], { workflow: "CodeQL" });

    await runFinished(repair, run(44, "success", { workflow: "Scorecard" }));
    expect(Object.keys((await failure())?.workflows ?? {})).toEqual(["CI", "CodeQL"]);
    // The board is told which workflow each job fails in, so a pass of CI is not read as main passing.
    expect((await mainFailures(repair))[0]?.workflows).toMatchObject([
        { name: "CI", runId: 41, jobs: ["verify-core"] },
        { name: "CodeQL", runId: 43, jobs: ["analyze"] },
    ]);
    await runFinished(repair, run(45, "success"));
    expect(await failure()).toMatchObject({ workflows: { CodeQL: 43 } });
    expect((await failure())?.findings.map(({ text }) => text)).toEqual(["analyze"]);
    expect((await mainFailures(repair))[0]?.workflows).toMatchObject([{ name: "CodeQL", runId: 43, jobs: ["analyze"] }]);

    await runFinished(repair, run(46, "success", { workflow: "CodeQL" }));
    expect(await failure()).toBeUndefined();
    expect(told).toContain("ci.repair_retired");
    expect(logged).toContain("ci repair: streak ended");
    // Still working when main passed: it is told it may stop.
    expect(running.has(FIXER)).toBe(true);
    expect(steered.map(({ conversationId }) => conversationId)).toEqual([FIXER]);
});

test("a failure older than main's newest pass of its workflow is not main's word", async () => {
    const { repair, project, started, failure } = await harness();
    await runFinished(repair, run(42, "success"));
    expect(await jobFailed(repair, project, job(41, 7))).toBe("skipped");
    expect(started).toEqual([]);
    expect(await failure()).toBeUndefined();
});

test("however many runs fail, each goes to the one agent: there is no turn budget, and nothing goes back to the owner", async () => {
    const { running, said, told, failure, failRun } = await harness();
    await failRun(41);
    for (let runId = 42; runId <= 47; runId += 1) {
        running.delete(FIXER);
        await failRun(runId);
    }
    expect(said.map((words) => words.turn.conversationId)).toEqual(Array.from({ length: 6 }, () => FIXER));
    expect(said.at(-1)?.turn.prompt).toContain("Every failure on main is yours until it passes, whatever commit brought it.");
    expect(await failure()).toMatchObject({ turns: 7, decisions: [expect.objectContaining({ kind: "fix-up", conversationId: FIXER })] });
    expect(told).toEqual(["ci.repair_started"]);
});

test("a turn that changed nothing waits for the next failure, which wakes it; a change is noted", async () => {
    const { running, said, told, settle, failure, failRun } = await harness();
    await failRun(41);
    await settle(FIXER, { status: "idle" });
    expect((await failure())?.decisions.at(-1)).toMatchObject({ kind: "fix-up", conversationId: FIXER });
    expect((await failure())?.retryAt).toBeUndefined();
    expect(told).toEqual(["ci.repair_started"]);

    await failRun(42);
    expect(said.map((words) => words.turn.conversationId)).toEqual([FIXER]);
    await settle(FIXER, { status: "landed" });
    expect((await failure())?.changed).toBe(true);
    running.delete(FIXER);
    await failRun(43);
    expect(said).toHaveLength(2);
});

test("a person's stop is the one hand-back: nothing more is sent until somebody presses Fix", async () => {
    const { repair, running, said, told, sentences, settle, failure, failRun } = await harness();
    await failRun(41);
    await settle(FIXER, { status: "stopped" });
    expect((await failure())?.decisions.at(-1)).toMatchObject({ kind: "spent", reason: "stopped", conversationId: FIXER, detail: "Its fix agent was stopped." });
    expect(told).toEqual(["ci.repair_started", "ci.repair_needs_you"]);
    expect(sentences.at(-1)).toBe("main of web still fails and waits for you: its fix agent was stopped.");
    await failRun(42);
    expect(said).toEqual([]);

    // The press starts its turn, which ends like any other.
    await fixPressed(repair, run(42, "failed"), [{ runId: 42, jobId: 420 }], async () => ({ kind: "started", conversationId: FIXER, attempt: 1 }));
    expect((await failure())?.decisions.at(-1)).toMatchObject({ kind: "fix-up", detail: "A person pressed Fix: the fix agent carries on until main passes." });
    running.add(FIXER);
    await settle(FIXER, { status: "idle" });
    await failRun(43);
    expect(said).toHaveLength(1);
});

test("a person who stopped the fix agent and then sets it going in its own chat gives the failure back to it", async () => {
    const { running, said, settle, failure, failRun } = await harness();
    await failRun(41);
    await settle(FIXER, { status: "stopped" });
    expect((await failure())?.decisions.at(-1)?.kind).toBe("spent");

    running.add(FIXER);
    await settle(FIXER, { status: "idle" });
    expect((await failure())?.decisions.at(-1)).toMatchObject({ kind: "fix-up", conversationId: FIXER });
    await failRun(42);
    expect(said.map((words) => words.turn.conversationId)).toEqual([FIXER]);
});

test("with pushFixes on the agent is told to push its own commits to the branch; off, its work lands for the owner", async () => {
    const pushing = await harness();
    await pushing.failRun(41);
    const brief = pushing.started[0]!.prompt;
    expect(brief).toContain("YOU PUSH YOUR FIX TO main YOURSELF");
    expect(brief).toContain("git rebase --onto origin/main <START>");
    expect(brief).toContain("git push origin HEAD:main");
    expect(brief).toContain("Pushed: <the full sha of the commit you pushed last>");
    expect(brief).toContain("You own main's CI from now until it passes");
    expect(brief).not.toContain("the owner commits and pushes your landed fix");
    // Each later failure carries how to push too: an agent briefed before the switch was told never to.
    pushing.running.delete(FIXER);
    await pushing.failRun(42);
    expect(pushing.said[0]?.turn.prompt).toContain("YOU PUSH YOUR FIX TO main YOURSELF");

    resetMainFixer();
    const landing = await harness();
    landing.settings.pushFixes = false;
    await landing.failRun(41);
    expect(landing.started[0]!.prompt).not.toContain("YOU PUSH YOUR FIX");
    expect(landing.started[0]!.prompt).toContain("the owner commits and pushes it");
    expect(landing.started[0]!.prompt).toContain("NEVER RUN CI ON YOUR BRANCH");
});

test("the commit a turn says it pushed is kept for the board", async () => {
    const { repair, agents, running, failure, failRun } = await harness();
    await failRun(41);
    running.delete(FIXER);
    agents.set(FIXER, summary(FIXER, { status: "idle" }));

    await fixerSettled(repair, { conversationId: FIXER, closing: "Fixed the parity test and pushed it.\n\nPushed: 0123abcd" });

    expect(await failure()).toMatchObject({ changed: true, pushed: { sha: "0123abcd", at: expect.any(Number) } });
    expect((await mainFailures(repair))[0]?.pushed).toEqual({ sha: "0123abcd", at: expect.any(Number) });
    expect((await failure())?.decisions.at(-1)?.kind).toBe("fix-up");
});

test("Fix now acknowledges its evidence and hands over only jobs that fail later, including after a restart", async () => {
    const { repair, project, agents, running, said, failure, failRun } = await harness();
    await failRun(41);
    const next = fixAttemptId(FIXER, 2);
    await jobFailed(repair, project, job(42, 420));
    await fixPressed(repair, run(42, "running"), [{ runId: 42, jobId: 420 }], async () => {
        agents.set(next, summary(next));
        running.add(next);
        return { kind: "started", conversationId: next, attempt: 2 };
    });
    expect((await failure())?.heard).toEqual(["41/410", "42/420"]);
    await failRun(42);
    expect(said).toEqual([]);

    resetMainFixer();
    await failRun(42, ["verify-core", "verify-platform"]);
    expect(said).toHaveLength(1);
    expect(said[0]?.turn.conversationId).toBe(next);
    expect(said[0]?.turn.prompt).toContain('run 42 failed 1 job: "verify-platform"');
    expect((await failure())?.heard).toEqual(["41/410", "42/420", "42/421"]);
});

test("a failure outside the manual snapshot remains parked, and completion waits for the press", async () => {
    const { repair, project, said, failure, failRun } = await harness();
    await failRun(41);
    await jobFailed(repair, project, job(42, 420));
    await jobFailed(repair, project, job(42, 421, "verify-platform"));
    let finishing: Promise<void> | undefined;
    await fixPressed(repair, run(42, "running"), [{ runId: 42, jobId: 420 }], async () => {
        finishing = failRun(42, ["verify-core", "verify-platform"]);
        return { kind: "started", conversationId: FIXER, attempt: 1 };
    });
    await finishing;
    expect(said).toHaveLength(1);
    expect(said[0]?.turn.prompt).toContain('run 42 failed 1 job: "verify-platform"');
    expect((await failure())?.heard).toEqual(["41/410", "42/420", "42/421"]);
});

test("a busy or refused manual start leaves the parked failures for automatic handover", async () => {
    const { repair, project, said, failure, failRun } = await harness();
    await failRun(41);
    await jobFailed(repair, project, job(42, 420));
    await fixPressed(repair, run(42, "running"), [{ runId: 42, jobId: 420 }], async () => ({ kind: "busy", conversationId: FIXER, reason: "Already working" }));
    await expect(fixPressed(repair, run(42, "running"), [{ runId: 42, jobId: 420 }], async () => { throw new Error("Provider unavailable"); })).rejects.toThrow("Provider unavailable");
    expect((await failure())?.heard).toEqual(["41/410"]);
    await failRun(42);
    expect(said).toHaveLength(1);
    expect(said[0]?.turn.prompt).toContain('run 42 failed 1 job: "verify-core"');
});

test("a turn that broke off books a retry that sets the agent going again, the wait doubling; a spent allowance's books none", async () => {
    const { fake, repair, agents, running, said, told, failure, failRun } = await harness();
    await failRun(41);
    running.delete(FIXER);
    // A turn the sandbox runs again by itself reads as waiting on its card: it is not over.
    agents.set(FIXER, summary(FIXER, { status: "error", failure: "usage limit", failureCode: "rate_limit", limitResetsAt: 9_999_999_999 }));
    await fixerSettled(repair, { conversationId: FIXER });
    expect((await failure())?.retryAt).toBeUndefined();

    const before = Date.now();
    agents.set(FIXER, summary(FIXER, { status: "error", failure: "the harness crashed" }));
    await fixerSettled(repair, { conversationId: FIXER });
    const booked = await failure();
    expect(booked).toMatchObject({ retries: 1, decisions: [expect.objectContaining({ kind: "fix-up" })] });
    expect(booked?.retryAt).toBeGreaterThanOrEqual(before + RETRY_FIRST_MS);
    expect((await mainFailures(repair))[0]?.retryAt).toBe(booked?.retryAt);
    // Promised to the sandbox, so a hosted one asleep is started again for it.
    await waitFor(() => expect(fake.promises).toEqual([{ label: "a CI fix to set going again", at: booked?.retryAt }]), SETTLES);
    // Read again by an activation, the retry on file is armed again rather than pushed further out.
    await fixerSettled(repair, { conversationId: FIXER });
    expect((await failure())?.retryAt).toBe(booked?.retryAt);

    await retryFixer(repair, "web", "main");
    expect(said.map((words) => words.turn.conversationId)).toEqual([FIXER]);
    expect(said[0]?.turn.prompt).toContain("Your last turn ended before it finished");
    expect(said[0]?.turn.prompt).toContain("Failing on main now: CI (\"verify-core\").");
    expect(said[0]?.turn.prompt).toContain("YOU PUSH YOUR FIX TO main YOURSELF");
    expect((await failure())?.retryAt).toBeUndefined();

    // It broke off again: the second wait is twice the first.
    running.delete(FIXER);
    const again = Date.now();
    agents.set(FIXER, summary(FIXER, { status: "interrupted" }));
    await fixerSettled(repair, { conversationId: FIXER });
    expect((await failure())?.retries).toBe(2);
    expect((await failure())?.retryAt).toBeGreaterThanOrEqual(again + 2 * RETRY_FIRST_MS);
    // A clean turn wipes the slate.
    agents.set(FIXER, summary(FIXER, { status: "idle" }));
    await fixerSettled(repair, { conversationId: FIXER });
    expect(await failure()).toMatchObject({ retries: 0 });
    expect((await failure())?.retryAt).toBeUndefined();
    await waitFor(() => expect(fake.promises).toEqual([]), SETTLES);
    expect(told).toEqual(["ci.repair_started"]);
});

test("a retry's clock sets the agent going by itself, and a failed turn's own error reaches only the log", async () => {
    resetMainFixer({ retryFirstMs: 20 });
    const { repair, settle, said, sentences, failure, failRun } = await harness();
    await failRun(41);
    const error = "Sandbox memory is low: 11.1 GiB resident + 5.0 GiB swapped, against 18.0 GiB";

    await settle(FIXER, { status: "error", failure: error });

    await until(() => said.length === 1);
    expect(said[0]?.turn.prompt).toContain("Your last turn ended before it finished");
    await waitFor(async () => expect((await failure())?.retryAt).toBeUndefined(), SETTLES);
    expect(JSON.stringify(await mainFailures(repair))).not.toContain("Sandbox memory");
    expect(sentences.join("\n")).not.toContain("Sandbox memory");
    expect(sentences.join("\n")).not.toContain("waits for you");
});

test("an archived fix agent is replaced by a fresh attempt that takes everything failing now", async () => {
    const { repair, agents, started, failure, failRun } = await harness();
    await failRun(41);
    agents.set(FIXER, summary(FIXER, { status: "idle", archivedAt: 2_000 }));

    await fixerSettled(repair, { conversationId: FIXER });
    expect((await failure())?.retryAt).toEqual(expect.any(Number));
    await retryFixer(repair, "web", "main");

    const next = fixAttemptId(FIXER, 2);
    expect(started.map(({ conversationId }) => conversationId)).toEqual([FIXER, next]);
    expect(started[1]!.prompt).toContain(`The fix agent this failure had (${FIXER}) was archived, so you take it over.`);
    expect(started[1]!.prompt).toContain("- CI / verify-core (run 41, commit sha41)");
    expect(await failure()).toMatchObject({ retries: 0, decisions: expect.arrayContaining([expect.objectContaining({ kind: "fix-up", conversationId: next })]) });
    expect((await failure())?.retryAt).toBeUndefined();
});

test("an agent that refuses the newest failure is set aside, and a fresh attempt takes the run", async () => {
    const { running, started, said, refuseWords, failure, failRun } = await harness();
    await failRun(41);
    running.delete(FIXER);
    refuseWords.add(FIXER);

    await failRun(42);

    const next = fixAttemptId(FIXER, 2);
    expect(said).toEqual([]);
    expect(started.map(({ conversationId }) => conversationId)).toEqual([FIXER, next]);
    expect(started[1]!.prompt).toContain(`The fix agent this failure had (${FIXER}) would not take the newest failure, so you take it over.`);
    expect((await failure())?.heard).toEqual(["41/410", "42/420"]);
});

// The update of 2026-12-04: a failure its agent handed back for spent turns sat until somebody pressed Continue, while
// later failures reached nobody. Picked up at activation, it reaches the agent with everything failing now.
test("a hand-back kept from before is nobody's wait: the board reads its agent, and the activation sets it going again", async () => {
    const { repair, agents, said, failure } = await harness();
    agents.set(FIXER, summary(FIXER, { status: "idle" }));
    const lately = Date.now() - 60_000;
    await repair.store.failure("web", "main", () => ({
        since: 1,
        findings: [{ id: "c", source: "CI", text: "verify-core", runId: 50, errors: ["(fail) adds"] }],
        decisions: [
            { kind: "fix-up", conversationId: FIXER, at: 2 },
            { kind: "spent", reason: "turns", conversationId: FIXER, at: 3, detail: "Its fix agent had its 3 turns and main still fails." },
        ],
        firstRunId: 41,
        runId: 50,
        count: 9,
        workflows: { CI: 50 },
        spans: { CI: { since: lately, failedAt: lately } },
        heard: ["50/500"],
        turns: 3,
        changed: true,
    }));
    expect((await mainFailures(repair))[0]?.decision).toMatchObject({ kind: "fix-up", conversationId: FIXER });

    await resumeMainFixer(repair);

    await until(() => said.length === 1);
    expect(said[0]?.turn.conversationId).toBe(FIXER);
    expect(said[0]?.turn.prompt).toContain("it is yours again");
    expect(said[0]?.turn.prompt).toContain("    (fail) adds");
    await waitFor(
        async () => expect((await failure())?.decisions.at(-1)).toMatchObject({ kind: "fix-up", detail: "Picked up again: the fix agent owns main's failure until it passes." }),
        SETTLES,
    );
    expect((await failure())?.retryAt).toBeUndefined();
});

// The owner's one switch (2026-12-21): the job being on a rung of the model ladder, read at each failure.
test("main's repair starts only while the Main CI repair job is on a rung; on none, a failing main is only reported", async () => {
    const { repair, project, started, settings, failure, failRun } = await harness(false);
    await jobFailed(repair, project, job(41, 410));
    await failRun(41, ["verify-core", "lint"]);
    expect(started).toEqual([]);
    expect((await failure())?.decisions.map(({ kind }) => kind)).toEqual(["reported"]);
    expect((await mainFailures(repair))[0]).toMatchObject({
        jobs: ["verify-core", "lint"],
        decision: { kind: "reported", detail: "The Main CI repair job is on no rung of the model ladder (Sandbox ▸ Agent ▸ Jobs), so nobody was sent." },
    });
    expect((await mainFailures(repair))[0]?.fixer).toBeUndefined();
    // Put on a rung: the next run that fails starts the agent, as the repair job.
    settings.repairOnLadder = true;
    await failRun(42);
    expect(started.map(({ conversationId, job: as }) => [conversationId, as])).toEqual([[FIXER, "pipeline-repair"]]);
    // Taken off again mid-failure: the next run's failures are sent to nobody.
    settings.repairOnLadder = false;
    await failRun(43);
    expect(started).toHaveLength(1);
});

// The streak is kept with the CI store, not in memory: a restart keeps it, and the agent on it stays its only one.
test("a restart keeps the streak: the next failure goes to the agent already on it, never a second", async () => {
    const { running, started, said, failRun } = await harness();
    await failRun(41);

    resetMainFixer();
    running.delete(FIXER);
    await failRun(42);
    expect(started).toHaveLength(1);
    expect(said.map((words) => words.turn.conversationId)).toEqual([FIXER]);
});

test("a press on a run of a failing main-line branch continues the streak's agent; any other run is its own", async () => {
    const { repair, project } = await harness();
    expect(await streakFixerFor(repair, run(41, "failed"))).toBeUndefined();
    await jobFailed(repair, project, job(41, 7));
    expect(await streakFixerFor(repair, run(42, "failed"))).toBe(FIXER);
    expect(await streakFixerFor(repair, run(42, "failed", { branch: "agent/x" }))).toBeUndefined();
});

// Which branch is main is the repository's own word, not a name: a repo whose default is `develop` is fixed there.
test("a repository whose default branch is not main or master has its fix agent there, and a press continues it", async () => {
    // What the core resolves of such a repository (GET /ci/main-lines): the clone's origin/HEAD names its default.
    const { repair, project, started, failRun } = await harness(true, { branches: ["develop"], named: true });

    expect(await jobFailed(repair, project, job(41, 410, "verify-core", { branch: "develop" }))).toBe("code");
    await failRun(41, ["verify-core"], { branch: "develop" });
    expect(started.map(({ conversationId }) => conversationId)).toEqual([FIXER]);
    expect(Object.keys(await repair.store.failures())).toEqual(["web\ndevelop"]);
    expect(await streakFixerFor(repair, run(42, "failed", { branch: "develop" }))).toBe(FIXER);
    // `main` is no main-line branch of this repository: somebody's work in progress.
    expect(await jobFailed(repair, project, job(43, 9, "verify-core", { branch: "main" }))).toBe("skipped");
});

// A restart forgets what only the process holds; a fleet run re-run before it is not re-run a second time after.
test("a run only the fleet failed is re-run once, across a restart too", async () => {
    const { repair, forge, told, reruns } = await harness();
    forge.steps[41] = [{ job: "verify-core", id: 8, step: "Set up job", steps: ["Set up job"] }];

    await runFinished(repair, run(41, "failed"));
    resetMainFixer();
    await runFinished(repair, run(41, "failed"));

    expect(reruns).toEqual(["web/41"]);
    expect(told).toEqual(["ci.fleet_rerun", "ci.fleet_failed"]);
});

// 2026-12-22: no macOS runner was free at the forge, the one re-run at once died of it too, and main's Mobile workflow
// stood in the Inbox at "failed, nobody is on it" until somebody pushed.
test("a run the runners fail again is re-run after a wait, longer each time, and is the owner's once those are spent", async () => {
    const { fake, repair, forge, reruns, told, started } = await harness();
    forge.steps[41] = [{ job: "ios", id: 8, annotations: ["The job was not acquired by Runner of type hosted even after multiple attempts"] }];
    const failsAgain = () => runFinished(repair, run(41, "failed"));
    await failsAgain();
    expect(await runnerFailures(repair)).toEqual([]);

    const before = Date.now();
    await failsAgain();
    const [booked] = await runnerFailures(repair);
    expect(booked).toMatchObject({ repo: "web", runId: 41, says: "no runner took it" });
    expect(booked?.retryAt).toBeGreaterThanOrEqual(before + 30 * 60_000);
    await waitFor(() => expect(fake.promises).toEqual([{ label: "a CI run to re-run", at: booked?.retryAt }]), SETTLES);
    // Heard again, as the replay after a restart does: nothing is booked or said twice.
    resetMainFixer();
    await failsAgain();
    expect((await runnerFailures(repair))[0]).toEqual(booked);
    expect(told).toEqual(["ci.fleet_rerun", "ci.fleet_failed"]);

    // Due: armed again from the record, as a start does.
    for (const _wait of ["1st", "2nd", "3rd", "4th"]) {
        await repair.store.runnerWait("web", 41, (wait) => wait && { ...wait, retryAt: 0 });
        const count = reruns.length;
        await resumeRunnerWaits(repair);
        await until(() => reruns.length > count);
        await failsAgain();
    }
    expect(reruns).toEqual(Array.from({ length: 5 }, () => "web/41"));
    expect(await runnerFailures(repair)).toEqual([{ repo: "web", runId: 41, says: "no runner took it", retryAt: undefined }]);
    expect(started).toEqual([]);

    await runFinished(repair, run(41, "success"));
    expect(await runnerFailures(repair)).toEqual([]);
});

test("a run the runners failed is let go of once a newer run of its workflow finished, or a person re-ran it", async () => {
    const { repair, forge, reruns } = await harness();
    const annotations = ["The job was not acquired by Runner of type hosted even after multiple attempts"];
    forge.steps[41] = [{ job: "ios", id: 8, annotations }];
    await runFinished(repair, run(41, "failed"));
    await runFinished(repair, run(41, "failed"));
    await runFinished(repair, run(42, "success", { workflow: "Scorecard" }));
    expect((await runnerFailures(repair))[0]?.retryAt).toBeDefined();

    await runFinished(repair, run(41, "running"));
    expect((await runnerFailures(repair))[0]?.retryAt).toBeUndefined();
    await runFinished(repair, run(43, "success"));
    expect(await runnerFailures(repair)).toEqual([]);
    expect(reruns).toEqual(["web/41"]);
});

// A runner's name alone says nothing of which computer it is on, and a PC's hostname is its WSL distros' too: the
// connected computer that has it is asked, and the notice names that computer, the runner's unit and its state.
test("a fleet failure names the connected computer that has the runner, with its unit and state", async () => {
    const { repair, forge, devices, sentences } = await harness();
    const runner = {
        name: "radarsu-worker-3",
        unit: "actions.runner.acme-web.radarsu-worker-3.service",
        dir: "/home/radarsu/actions-runner-3",
        user: "radarsu",
        url: "https://github.com/acme/web",
        light: false,
        state: "inactive" as const,
        busy: false,
        draining: false,
    };
    const fleet = (runners: CiFleet["runners"]): CiFleet => ({ service: { running: true, installed: true }, runners, cacheRoot: "/ci-cache", caches: [] });
    devices.set("z440", { fleet: fleet([{ ...runner, name: "z440-worker-1", unit: "actions.runner.acme-web.z440-worker-1.service" }]) });
    devices.set("omen", { distro: "archlinux", fleet: fleet([runner]) });
    forge.log = "Runner name: 'radarsu-worker-3'\nMachine name: 'omen'\nFAIL src/a.test.ts > adds";
    // The core reads a failed job's check run annotations with its failed steps (its forge/github-cancels.ts).
    forge.steps[56] = [{ job: "e2e", id: 560, runner: "radarsu-worker-3", annotations: ["The self-hosted runner: radarsu-worker-3 lost communication with the server."] }];

    await runFinished(repair, run(56, "failed"));

    expect(sentences[0]).toContain(
        `"e2e" (runner radarsu-worker-3 on omen (archlinux), actions.runner.acme-web.radarsu-worker-3.service, inactive): its runner lost its connection to the forge`,
    );
});

test("a workflow that has not failed for two weeks comes off, and a person can take one off, or the whole failure", async () => {
    const { repair, failure, failRun, sentences } = await harness();
    await failRun(91);
    await failRun(92, ["analyze"], { workflow: "CodeQL" });
    await failRun(93, ["smoke"], { workflow: "Nightly" });
    const longAgo = Date.now() - MAIN_FAILURE_STALE_MS - 1;
    await repair.store.failure("web", "main", (current) =>
        current === undefined ? current : { ...current, spans: { ...current.spans, CodeQL: { since: longAgo, failedAt: longAgo } } },
    );

    // Any pass on the branch sweeps them, whatever workflow passed.
    await runFinished(repair, run(94, "success", { workflow: "Scorecard" }));
    expect(Object.keys((await failure())?.workflows ?? {})).toEqual(["CI", "Nightly"]);

    expect(await forgetFailure(repair, { repo: "web", branch: "main", workflow: "Nightly" })).toBe(true);
    expect(Object.keys((await failure())?.workflows ?? {})).toEqual(["CI"]);
    expect((await failure())?.findings.map(({ text }) => text)).toEqual(["verify-core"]);
    expect(await forgetFailure(repair, { repo: "web", branch: "main", workflow: "Nightly" })).toBe(false);

    expect(await forgetFailure(repair, { repo: "web", branch: "main" })).toBe(true);
    expect(await failure()).toBeUndefined();
    expect(sentences.at(-1)).toContain("main of web was set aside by hand");
});

test("each workflow keeps its own times, and a failure kept before they were timed apart learns them at boot", async () => {
    const { repair, failure, failRun, forge } = await harness();
    await failRun(101);
    const since = (await failure())?.spans["CI"]?.since ?? 0;
    await failRun(102, ["analyze"], { workflow: "CodeQL" });
    await failRun(103);
    expect((await failure())?.spans["CI"]).toEqual({ since, failedAt: expect.any(Number) });
    expect((await failure())?.spans["CodeQL"]?.since).toBeGreaterThanOrEqual(since);

    // Kept before 2026-11-03: three workflows with no times, one of them a Dependabot update's.
    const recent = Date.now() - 60_000;
    const older = Date.now() - 3_600_000;
    forge.runs[110] = run(110, "failed", { trigger: "dynamic", createdAt: recent, workflow: "cargo in /app for glib - Update #1" });
    forge.runs[111] = run(111, "failed", { trigger: "schedule", createdAt: recent, workflow: "Nightly" });
    forge.runs[109] = run(109, "success", { trigger: "push", createdAt: older, workflow: "CI" });
    forge.runs[112] = run(112, "failed", { trigger: "push", createdAt: recent, workflow: "CI" });
    await repair.store.recordPass("web", "main", "CI", 109);
    await repair.store.failure("web", "main", () => ({
        since: 1,
        findings: [
            { id: "a", source: "cargo in /app for glib - Update #1", text: "Dependabot" },
            { id: "b", source: "Nightly", text: "smoke" },
            { id: "c", source: "CI", text: "verify-core" },
        ],
        decisions: [],
        firstRunId: 100,
        runId: 112,
        count: 3,
        workflows: { "cargo in /app for glib - Update #1": 110, Nightly: 111, CI: 112 },
        spans: {},
        heard: [],
        turns: 0,
        changed: false,
    }));
    resetMainFixer();

    await resumeMainFixer(repair);

    expect(Object.keys((await failure())?.workflows ?? {})).toEqual(["Nightly", "CI"]);
    expect((await failure())?.spans).toEqual({
        // Nothing passed on file: failing at most since the streak began.
        Nightly: { since: 1, failedAt: recent, trigger: "schedule" },
        // Failing since its newest pass.
        CI: { since: older, failedAt: recent, trigger: "push" },
    });
});

// 2026-11-17, the shinobi-society audit: agents re-ran main to tell whether a failure was theirs. `agents ci` answers from
// what the fixer already read of each failed job (main-known.ts), and says so when nothing was heard.
test("an agent asking what main fails on reads each job's run, commit and failing tests, and nothing heard reads as unknown", async () => {
    const { repair, project, forge, failRun } = await harness();
    expect((await mainKnown(repair)).branches).toEqual([{ repo: "web", state: "unread", jobs: [] }]);

    forge.log = "src/ci/poller.test.ts:\nerror: expect(received).toBe(expected)\n(fail) polls once [3.00ms]";
    await failRun(41);
    const failing = await mainKnown(repair);
    expect(failing.branches).toEqual([
        {
            repo: "web",
            branch: "main",
            state: "failing",
            since: expect.any(Number),
            fixer: FIXER,
            jobs: [
                {
                    workflow: "CI",
                    job: "verify-core",
                    runId: 41,
                    sha: "sha41",
                    readAt: expect.any(Number),
                    errors: ["(fail) polls once — expect(received).toBe(expected)"],
                },
            ],
        },
    ]);
    expect(failing.text).toContain("  CI / verify-core: run 41 at sha41, read ");
    expect(failing.text).toContain("    - (fail) polls once — expect(received).toBe(expected)");

    await runFinished(repair, run(42, "success"));
    // The core's word on the main line's newest run (GET /ci/main-lines `concluded`).
    project.concluded.push({ branch: "main", status: "success", at: Date.now() });
    expect((await mainKnown(repair)).branches).toEqual([
        { repo: "web", branch: "main", state: "clear", jobs: [], lastRun: { status: "success", at: expect.any(Number) } },
    ]);

    // A failure kept before findings kept their own run borrows its workflow's newest failed run, and says what is missing.
    await repair.store.failure("web", "main", () => ({
        since: 1,
        findings: [{ id: "c", source: "CI", text: "verify-core" }],
        decisions: [],
        firstRunId: 50,
        runId: 50,
        count: 1,
        workflows: { CI: 50 },
        spans: { CI: { since: 1, failedAt: 2 } },
        heard: [],
        turns: 0,
        changed: false,
    }));
    const kept = await mainKnown(repair);
    expect(kept.branches[0]?.jobs).toEqual([{ workflow: "CI", job: "verify-core", runId: 50, readAt: 2 }]);
    expect(kept.text).toContain("what its log named was not kept");
});
