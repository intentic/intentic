import { type FakeExtension, fakeExtensionApi, type FakeManifest, projectedOutsideSubset } from "@intentic/extension-api/testing";
import type { AgentSummary } from "@intentic/sandbox-contract/schemas/agents";
import type { CiFailedStep, CiFailure, CiRepairHandOver, PipelineRun } from "@intentic/sandbox-contract/schemas/ci";
import { SETTLES, waitFor } from "@intentic/testing/bun";
import manifestFile from "../../intentic-extension.json";
import { resetBranchFixer } from "./branch-fixer/branch-fixer.js";
import { resetMainFixer } from "./main-fixer.js";
import { opt } from "./opt.js";
import { repairStore } from "./repair-store.js";
import { activateServer, MAIN_FAILURES_TOOL } from "./server.js";

/* The backend as the daemon runs it, on the real extension api against a fake daemon that judges every call by this
   manifest's reach: CI heard on its event stream, its fix agent started and told through POST /agent, main lines claimed
   as the owner's switch says, what the daemon kept of main's repair taken over at the update, and (2026-12-21) a failing
   branch that is no main line given its fix agent without a press. */

// SAFETY: the manifest as this extension ships it, which compliance.test.ts holds to the daemon's own schema; JSON reads its
// lists' literals as strings.
const manifest = manifestFile as FakeManifest;

const NO_ATTENTION = { plan: false, question: false, permission: false, capability: false, credential: false, conflict: false };

const run = (runId: number, status: PipelineRun["status"]): PipelineRun => ({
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
});

const summary = (id: string, status: AgentSummary["status"] = "running"): AgentSummary => ({
    id,
    status,
    provider: "claude",
    harness: "native",
    attention: { ...NO_ATTENTION },
    updatedAt: 1,
});

interface Daemon {
    // Every POST /agent, as the daemon was asked.
    readonly said: { readonly conversationId?: string | undefined; readonly prompt?: string | undefined; readonly job?: string | undefined; readonly isolated?: boolean | undefined }[];
    readonly claims: boolean[];
    readonly agents: Map<string, AgentSummary>;
    handedOver: Omit<CiRepairHandOver, "autoRepair"> | undefined;
    // What POST /ci/runs/failed-steps answers; absent, one job that failed in a test step of its own.
    failedSteps?: readonly CiFailedStep[];
    // The runs the board shows (GET /ci/runs); absent, none.
    runs?: readonly PipelineRun[];
    // The setup the `pipeline-fix` job is on, as GET /settings/model-roles serves it; absent is "Not assigned", where
    // nothing starts a branch's fix agent unasked.
    jobOn?: string;
}

const json = (body: unknown, status = 200): Response => Response.json(body, { status });

const daemonOf = (state: Daemon) => async (request: Request): Promise<Response | undefined> => {
    const { pathname } = new URL(request.url);
    const route = `${request.method} ${pathname}`;
    switch (route) {
        case "GET /ci/main-lines":
            return json({ lines: [{ repo: "web", host: "github", project: "acme/web", branches: ["main"], named: true, concluded: [] }] });
        case "POST /ci/main-lines/claim":
            // SAFETY: the extension's own claim, as its daemon adapter sends it.
            state.claims.push(((await request.json()) as { claimed: boolean }).claimed);
            return json({ ok: true });
        case "POST /ci/repair/hand-over": {
            const handed = state.handedOver ?? { failures: {}, passes: {}, fleetReruns: {}, ownerSteps: {} };
            state.handedOver = undefined;
            return json(handed);
        }
        case "GET /ci/runs":
            return json({ repos: [], runs: state.runs ?? [] });
        case "GET /settings/model-roles":
            return json({
                roles: [
                    {
                        id: "pipeline-fix",
                        label: "Pipeline fixes",
                        blurb: "The agent started by Fix on a failed pipeline.",
                        kind: "run",
                        icon: "wave-pulse",
                        setup: "high",
                        extension: "intentic.pipelines",
                        enabled: true,
                        ...opt("on", state.jobOn),
                    },
                ],
            });
        case "POST /ci/runs/list":
            return json({ runs: [] });
        case "POST /ci/runs/failed-steps":
            return json({ steps: state.failedSteps ?? [{ job: "verify-core", id: 410, step: "Run tests", steps: ["Run tests"] }] });
        case "POST /ci/runs/passed-jobs":
            return json({ jobs: [] });
        case "POST /ci/jobs/log":
            return json({ log: "FAIL src/a.test.ts > adds" });
        case "POST /ci/jobs/annotations":
            return json({ annotations: [] });
        case "GET /ci/main/local":
            return json({ local: [], text: "" });
        case "GET /agents":
        case "GET /agents/archived":
            return json({ agents: route === "GET /agents" ? [...state.agents.values()] : [], rev: 1 });
        case "POST /agent": {
            // SAFETY: a test reads back only the fields it names.
            const turn = (await request.json()) as Daemon["said"][number];
            state.said.push(turn);
            const id = turn.conversationId ?? "";
            const live = state.agents.get(id)?.status === "running";
            state.agents.set(id, summary(id));
            return json({ delivered: live ? "steered" : "started", run: "r1" });
        }
        default: {
            const agent = /^GET \/agents\/([^/]+)$/u.exec(route)?.[1];
            if (agent !== undefined) {
                const found = state.agents.get(decodeURIComponent(agent));
                return found === undefined ? json({ message: "not found" }, 404) : json(found);
            }
            return undefined;
        }
    }
};

const started = async (state: Daemon, settings: Readonly<Record<string, boolean>> = {}, stateDir?: string): Promise<FakeExtension> => {
    resetMainFixer({ handoverDelayMs: 60_000 });
    // A burst's wait short enough for a test to see the pass it ends in.
    resetBranchFixer({ passDelayMs: 20 });
    const fake = await fakeExtensionApi({ manifest, daemon: daemonOf(state), settings, ...opt("stateDir", stateDir) });
    await fake.activate({ activateServer });
    return fake;
};

const failingMain = (fake: FakeExtension, runId: number): void => fake.emit({ kind: "ci", event: { kind: "run", run: run(runId, "failed") } });

// The record as the backend keeps it, read through the same store.
const repairOf = (fake: FakeExtension): Promise<Readonly<Record<string, CiFailure>>> => repairStore(fake.api).failures();

const fresh = (): Daemon => ({ said: [], claims: [], agents: new Map(), handedOver: undefined });

// The whole point of the move: a run that fails on main, heard on the extension's own stream, puts exactly one agent on
// it, under this extension's job, and a second hearing of the same run puts nobody else on it.
test("a failing run on main wakes exactly one fix agent, through the extension", async () => {
    const state = fresh();
    const fake = await started(state);
    try {
        await waitFor(() => expect(state.claims).toEqual([true]), SETTLES);
        failingMain(fake, 41);
        failingMain(fake, 41);
        await waitFor(() => expect(state.said).toHaveLength(1), SETTLES);
        // Named for the run the streak began in, in the ci-fix family the board groups attempts by.
        expect(state.said[0]).toMatchObject({ conversationId: expect.stringMatching(/^fix-web-/u), isolated: true, job: "pipeline-fix" });
        expect(state.said[0]?.prompt).toContain(`run 41 failed 1 job: "verify-core", on main of "web"`);
        await waitFor(async () => expect((await repairOf(fake))["web\nmain"]).toMatchObject({ turns: 1, heard: ["41/410"] }), SETTLES);
        expect(fake.activities.map(({ type }) => type)).toEqual(["ci.repair_started"]);
        // What `agents ci` reads through the turn's shell: the failing job, under its run.
        // SAFETY: the tool answers CiMainResponse as JSON (server.ts); only its words are read.
        const answer = JSON.parse(String(await fake.callTool(MAIN_FAILURES_TOOL))) as { text: string };
        expect(answer.text).toContain("web · main: FAILING since");
    } finally {
        await fake.dispose();
    }
});

// The update that moved main's fix agent out of the daemon: its streak, with the turns its agent was given, is taken over
// once, so the next failure goes to the agent already on it; and a restart of the backend keeps it as well.
test("the streak survives the update and a restart: the next failure goes to the agent already on it", async () => {
    const state = fresh();
    state.agents.set("fix-web-40", summary("fix-web-40", "ready"));
    state.handedOver = {
        failures: {
            "web\nmain": {
                since: 1,
                findings: [{ id: "f", source: "CI", text: "verify-core" }],
                decisions: [{ kind: "fix-up", conversationId: "fix-web-40", at: 2 }],
                firstRunId: 40,
                runId: 40,
                count: 1,
                workflows: { CI: 40 },
                spans: {},
                heard: ["40/400"],
                turns: 2,
                changed: true,
            },
        },
        passes: {},
        fleetReruns: {},
        ownerSteps: {},
    };
    const first = await started(state);
    await waitFor(async () => expect(Object.keys(await repairOf(first))).toEqual(["web\nmain"]), SETTLES);
    const stateDir = first.api.stateDir;
    await first.deactivate();
    // The backend restarted: what it kept is read back from its own record, and the daemon hands nothing over twice.
    const second = await started(state, {}, stateDir);
    try {
        await waitFor(() => expect(state.claims).toEqual([true, true]), SETTLES);
        failingMain(second, 41);
        await waitFor(() => expect(state.said).toHaveLength(1), SETTLES);
        expect(state.said[0]).toMatchObject({ conversationId: "fix-web-40", job: "pipeline-fix" });
        expect(state.said[0]?.isolated).toBeUndefined();
        await waitFor(async () => expect((await repairOf(second))["web\nmain"]).toMatchObject({ turns: 3, heard: ["40/400", "41/410"] }), SETTLES);
    } finally {
        await first.dispose();
        await second.dispose();
    }
});

// The owner's switch: off, main's failure is only reported, nobody is sent, and main lines are let go of, so the owner's
// own `ci` automations hear main fail again.
test("with autoRepair off, main's failure is only reported and main lines are not claimed", async () => {
    const state = fresh();
    const fake = await started(state, { autoRepair: false });
    try {
        await waitFor(() => expect(state.claims).toEqual([false]), SETTLES);
        failingMain(fake, 41);
        await waitFor(async () => expect((await repairOf(fake))["web\nmain"]?.decisions.map(({ kind }) => kind)).toEqual(["reported"]), SETTLES);
        expect(state.said).toEqual([]);
        // Switched on again: claimed again.
        fake.setSettings({ autoRepair: true });
        await waitFor(() => expect(state.claims).toEqual([false, true]), SETTLES);
    } finally {
        await fake.dispose();
    }
});

// A branch that is no main line (2026-12-21): its failed run gets the board's own Fix pressed by the backend, as the
// extension, once, while the `pipeline-fix` job is on a rung; four failed runs on bump branches had sat in the Inbox at
// "nobody is on it" for twelve hours.
const failedOnBranch = (runId: number): PipelineRun => ({ ...run(runId, "failed"), branch: "bump/kit", createdAt: Date.now() - 60_000 });
// Every POST /agent the backend sent, with the caller it asserted (none: the extension itself).
const agentCalls = (fake: FakeExtension) => fake.calls.filter(({ line }) => line === "POST /agent");

test("a branch that failed while nothing was heard gets one fix agent at activation, as the extension", async () => {
    const state = fresh();
    state.jobOn = "high";
    state.runs = [failedOnBranch(51)];
    const fake = await started(state);
    try {
        await waitFor(() => expect(state.said).toHaveLength(1), SETTLES);
        expect(state.said[0]).toMatchObject({ conversationId: expect.stringMatching(/^fix-web-/u), isolated: true, job: "pipeline-fix" });
        expect(state.said[0]?.prompt).toContain("failed on branch bump/kit");
        // Through the manifest's own reach, and with no person asserted: nobody pressed.
        expect(agentCalls(fake)).toEqual([{ line: "POST /agent", admitted: true }]);
        expect(fake.calls).toContainEqual({ line: "GET /settings/model-roles", admitted: true });
        // The run heard again asks for another pass, which finds the attempt and starts nothing more.
        fake.emit({ kind: "ci", event: { kind: "run", run: failedOnBranch(51) } });
        await waitFor(() => expect(fake.calls.filter(({ line }) => line === "GET /settings/model-roles")).toHaveLength(2), SETTLES);
        await Bun.sleep(50);
        expect(state.said).toHaveLength(1);
        // Main's own record knows nothing of it.
        expect(await repairOf(fake)).toEqual({});
    } finally {
        await fake.dispose();
    }
});

test("a run that fails on a branch is heard on the stream and gets its agent; with the job on no rung it waits for a press", async () => {
    const waiting = fresh();
    waiting.runs = [failedOnBranch(52)];
    const unplaced = await started(waiting);
    try {
        unplaced.emit({ kind: "ci", event: { kind: "run", run: failedOnBranch(52) } });
        // Asked where the job sits at activation and again for the run it heard, and both times left it to a press.
        await waitFor(() => expect(unplaced.calls.filter(({ line }) => line === "GET /settings/model-roles")).toHaveLength(2), SETTLES);
        await Bun.sleep(50);
        expect(waiting.said).toEqual([]);
    } finally {
        await unplaced.dispose();
    }
    const state = fresh();
    state.jobOn = "high";
    const fake = await started(state);
    try {
        await waitFor(() => expect(state.claims).toEqual([true]), SETTLES);
        state.runs = [failedOnBranch(53)];
        fake.emit({ kind: "ci", event: { kind: "run", run: failedOnBranch(53) } });
        await waitFor(() => expect(state.said).toHaveLength(1), SETTLES);
        expect(agentCalls(fake)).toEqual([{ line: "POST /agent", admitted: true }]);
    } finally {
        await fake.dispose();
    }
});

test("the owner's switch gates the branches too, and switching it on asks for a pass", async () => {
    const state = fresh();
    state.jobOn = "high";
    state.runs = [failedOnBranch(54)];
    const fake = await started(state, { autoRepair: false });
    try {
        await waitFor(() => expect(state.claims).toEqual([false]), SETTLES);
        fake.emit({ kind: "ci", event: { kind: "run", run: failedOnBranch(54) } });
        await Bun.sleep(80);
        expect(state.said).toEqual([]);
        fake.setSettings({ autoRepair: true });
        await waitFor(() => expect(state.said).toHaveLength(1), SETTLES);
        expect(state.said[0]).toMatchObject({ isolated: true, job: "pipeline-fix" });
    } finally {
        await fake.dispose();
    }
});

// The board asks before it offers Fix: a run cancelled under its jobs, no step of its own failing, is no code failure and
// its reasons come back to say so, while a test that failed is the code's. A press without `force` on the first is refused
// in the same words, naming the button that forces it.
test("the verdict route tells a cancelled run from a code failure, as the press would", async () => {
    const state = fresh();
    const fake = await started(state);
    const post = (route: string, body: object): Promise<Response> =>
        fake.route(route, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    try {
        expect(await (await post("verdict", { repo: "web", runId: 41 })).json()).toEqual({ notCode: [] });
        state.failedSteps = [{ job: "verify-core / verify", id: 411, step: "Run tests", steps: [], annotations: ["The operation was canceled."] }];
        expect(await (await post("verdict", { repo: "web", runId: 42 })).json()).toEqual({
            notCode: ["it was cancelled mid-run with no step of its own failing (verify-core / verify)"],
        });
        expect((await post("verdict", { repo: "nowhere", runId: 42 })).status).toBe(404);
    } finally {
        await fake.dispose();
    }
});

// A turn on a local model is listed these tools in the JSON Schema llama.cpp reads: a tool whose schema could not be
// held there would be listed as an object of any arguments, its parameters' names and types lost to the model.
test("every tool is listed to a local model inside what llama.cpp reads", async () => {
    const fake = await started(fresh());
    try {
        expect(projectedOutsideSubset(await fake.tools())).toEqual([]);
    } finally {
        await fake.dispose();
    }
});
