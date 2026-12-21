import { type FakeExtension, fakeExtensionApi, type FakeManifest, projectedOutsideSubset } from "@intentic/extension-api/testing";
import type { AgentSummary } from "@intentic/sandbox-contract/schemas/agents";
import type { CiFailedStep, CiFailure, CiRepairHandOver, PipelineRun } from "@intentic/sandbox-contract/schemas/ci";
import { SETTLES, waitFor } from "@intentic/testing/bun";
import manifestFile from "../../intentic-extension.json";
import { FIX_ROUTE } from "../backendRoutes.js";
import { resetBranchFixer } from "./branch-fixer/branch-fixer.js";
import { resetMainFixer } from "./main-fixer.js";
import { opt } from "./opt.js";
import { repairStore } from "./repair-store.js";
import { resetRepairSwitch } from "./repair-switch/repair-switch.js";
import { activateServer, MAIN_FAILURES_TOOL } from "./server.js";

/* The backend as the daemon runs it, on the real extension api against a fake daemon that judges every call by this
   manifest's reach: CI heard on its event stream, its fix agent started and told through POST /agent, main lines claimed
   as the owner's switch says, what the daemon kept of main's repair taken over at the update, and (2026-12-21) a failing
   branch that is no main line given its fix agent without a press, each of the two under its own job, whose being on a
   rung of the model ladder is its switch, and the `autoRepair` setting main's repair asked until then carried onto its
   job once. */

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
    // Where the owner placed this extension's jobs, by job id (the sandbox's `roleSetups`): a job absent from it is "Not
    // assigned", where nothing starts its agent unasked. Undefined is a sandbox whose owner never placed a job, where
    // each runs on its suggested setup.
    placed?: Record<string, string>;
    // Every POST /settings/model-roles/own, as the daemon was asked, and whether it refuses them.
    readonly owned: { readonly job: string; readonly beside?: string }[];
    refuseOwn?: boolean;
}

const FIX = "pipeline-fix";
const REPAIR = "pipeline-repair";
const SUGGESTED = "high";
const rungOf = (state: Daemon, job: string): string | undefined => (state.placed === undefined ? SUGGESTED : state.placed[job]);

const role = (state: Daemon, id: string, label: string) => ({
    id,
    label,
    blurb: label,
    kind: "run",
    icon: "wave-pulse",
    setup: SUGGESTED,
    extension: "intentic.pipelines",
    enabled: true,
    ...opt("on", rungOf(state, id)),
});

// The daemon's own arranging of a job its extension declares (the contract's `withOwnJobPlaced`): beside another of its
// jobs, where that one is; with none named, off every rung, the other job written down where it ran.
const arrange = (state: Daemon, { job, beside }: Daemon["owned"][number]): void => {
    if (state.placed === undefined) {
        if (beside === undefined) {
            state.placed = Object.fromEntries([FIX, REPAIR].filter((id) => id !== job).map((id) => [id, SUGGESTED]));
        }
        return;
    }
    const { [job]: _was, ...others } = state.placed;
    const target = beside === undefined ? undefined : state.placed[beside];
    state.placed = target === undefined ? others : { ...others, [job]: target };
};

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
            return json({ roles: [role(state, FIX, "Pipeline fixes"), role(state, REPAIR, "Main CI repair")] });
        case "POST /settings/model-roles/own": {
            // SAFETY: the extension's own placement, as its daemon adapter sends it.
            const placement = (await request.json()) as Daemon["owned"][number];
            state.owned.push(placement);
            if (state.refuseOwn === true) {
                return json({ message: "the settings could not be written" }, 500);
            }
            arrange(state, placement);
            return json({ ...opt("on", rungOf(state, placement.job)) });
        }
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

interface Start {
    // What the owner stored in this extension's settings; `autoRepair` is one the manifest no longer declares.
    readonly settings?: Readonly<Record<string, boolean>>;
    readonly stateDir?: string;
    // The `autoRepair` setting was carried onto the repair job at an earlier activation: the jobs are as `placed` says.
    readonly carried?: boolean;
}

const started = async (state: Daemon, { settings = {}, stateDir, carried = false }: Start = {}): Promise<FakeExtension> => {
    resetMainFixer({ handoverDelayMs: 60_000 });
    // A burst's wait short enough for a test to see the pass it ends in.
    resetBranchFixer({ passDelayMs: 20 });
    // Where the repair job sits is read afresh at every ask, so a test that moves it sees the move at the next frame.
    resetRepairSwitch({ memoMs: 0 });
    const fake = await fakeExtensionApi({ manifest, daemon: daemonOf(state), settings, ...opt("stateDir", stateDir) });
    if (carried) {
        await repairStore(fake.api).markJobCarried();
    }
    await fake.activate({ activateServer });
    return fake;
};

afterAll(() => resetRepairSwitch());

const failingMain = (fake: FakeExtension, runId: number): void => fake.emit({ kind: "ci", event: { kind: "run", run: run(runId, "failed") } });

// The record as the backend keeps it, read through the same store.
const repairOf = (fake: FakeExtension): Promise<Readonly<Record<string, CiFailure>>> => repairStore(fake.api).failures();

const fresh = (): Daemon => ({ said: [], claims: [], agents: new Map(), handedOver: undefined, owned: [] });

const ownCalls = (fake: FakeExtension) => fake.calls.filter(({ line }) => line === "POST /settings/model-roles/own");
const rolesAsked = (fake: FakeExtension): number => fake.calls.filter(({ line }) => line === "GET /settings/model-roles").length;

// The whole point of the move: a run that fails on main, heard on the extension's own stream, puts exactly one agent on
// it, under this extension's repair job, and a second hearing of the same run puts nobody else on it.
test("a failing run on main wakes exactly one fix agent, through the extension", async () => {
    const state = fresh();
    const fake = await started(state);
    try {
        await waitFor(() => expect(state.claims).toEqual([true]), SETTLES);
        failingMain(fake, 41);
        failingMain(fake, 41);
        await waitFor(() => expect(state.said).toHaveLength(1), SETTLES);
        // Named for the run the streak began in, in the ci-fix family the board groups attempts by.
        expect(state.said[0]).toMatchObject({ conversationId: expect.stringMatching(/^fix-web-/u), isolated: true, job: REPAIR });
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
    const second = await started(state, { stateDir });
    try {
        await waitFor(() => expect(state.claims).toEqual([true, true]), SETTLES);
        failingMain(second, 41);
        await waitFor(() => expect(state.said).toHaveLength(1), SETTLES);
        // A message to main's agent is the repair job's turn, like its start.
        expect(state.said[0]).toMatchObject({ conversationId: "fix-web-40", job: REPAIR });
        expect(state.said[0]?.isolated).toBeUndefined();
        await waitFor(async () => expect((await repairOf(second))["web\nmain"]).toMatchObject({ turns: 3, heard: ["40/400", "41/410"] }), SETTLES);
    } finally {
        await first.dispose();
        await second.dispose();
    }
});

// The owner's switch for main's repair (2026-12-21) is its job being on a rung: on none, main's failure is only reported,
// nobody is sent, and main lines are let go of, so the owner's own `ci` automations hear main fail again. Nothing says a
// job moved on the Jobs page, so the next frame of the CI feed finds it out and the claim follows.
test("main's repair starts only while the Main CI repair job is on a rung, and the claim on main lines follows it on and off", async () => {
    const state = fresh();
    state.placed = { [FIX]: SUGGESTED };
    const fake = await started(state, { carried: true });
    try {
        await waitFor(() => expect(state.claims).toEqual([false]), SETTLES);
        failingMain(fake, 41);
        await waitFor(
            async () =>
                expect((await repairOf(fake))["web\nmain"]?.decisions).toMatchObject([
                    { kind: "reported", detail: "The Main CI repair job is on no rung of the model ladder (Sandbox ▸ Agent ▸ Jobs), so nobody was sent." },
                ]),
            SETTLES,
        );
        expect(state.said).toEqual([]);
        // Put on a rung: the frames of the next run, still going, claim main lines before it fails, and its failure
        // starts the agent.
        state.placed = { ...state.placed, [REPAIR]: SUGGESTED };
        fake.emit({ kind: "ci", event: { kind: "run", run: run(42, "running") } });
        await waitFor(() => expect(state.claims).toEqual([false, true]), SETTLES);
        failingMain(fake, 42);
        await waitFor(() => expect(state.said).toHaveLength(1), SETTLES);
        expect(state.said[0]).toMatchObject({ isolated: true, job: REPAIR });
        // Taken off again: a turn settling finds it out as a frame does, and main lines are let go of, once.
        state.placed = { [FIX]: SUGGESTED };
        fake.emit({ kind: "run", conversationId: state.said[0]?.conversationId ?? "", run: "r1", outcome: "done", closing: "" });
        await waitFor(() => expect(state.claims).toEqual([false, true, false]), SETTLES);
        fake.emit({ kind: "ci", event: { kind: "run", run: run(43, "running") } });
        await Bun.sleep(50);
        expect(state.claims).toEqual([false, true, false]);
        // The setting is gone: nothing was carried here, and nothing asked to be.
        expect(ownCalls(fake)).toEqual([]);
    } finally {
        await fake.dispose();
    }
});

// What each sandbox had is carried onto the new job once (repair-switch.ts). A sandbox whose owner had switched
// `autoRepair` off keeps main's repair off: the job is taken off the ladder before anything is claimed or caught up, and
// from then on only where the owner puts the job says anything.
test("a sandbox that had autoRepair off has the Main CI repair job taken off the ladder once, and the setting is never asked again", async () => {
    const state = fresh();
    const first = await started(state, { settings: { autoRepair: false } });
    await waitFor(() => expect(state.claims).toEqual([false]), SETTLES);
    expect(state.owned).toEqual([{ job: REPAIR }]);
    expect(state.placed).toEqual({ [FIX]: SUGGESTED });
    failingMain(first, 41);
    await waitFor(async () => expect((await repairOf(first))["web\nmain"]?.decisions.map(({ kind }) => kind)).toEqual(["reported"]), SETTLES);
    expect(state.said).toEqual([]);
    const stateDir = first.api.stateDir;
    await first.deactivate();
    // The owner then puts the job on a rung. The setting still stored as off is not read again: nothing takes it back off.
    state.placed = { [FIX]: SUGGESTED, [REPAIR]: SUGGESTED };
    const second = await started(state, { settings: { autoRepair: false }, stateDir });
    try {
        await waitFor(() => expect(state.claims).toEqual([false, true]), SETTLES);
        failingMain(second, 42);
        await waitFor(() => expect(state.said).toHaveLength(1), SETTLES);
        expect(state.said[0]).toMatchObject({ job: REPAIR });
        expect(state.owned).toEqual([{ job: REPAIR }]);
        expect(ownCalls(second)).toEqual([]);
    } finally {
        await first.dispose();
        await second.dispose();
    }
});

// Everywhere else the job goes where main's repair ran: on the rung `pipeline-fix` is on, since in a sandbox whose owner
// placed its jobs the new one would otherwise read as "Not assigned" and main's repair would stop without a word.
test("a sandbox that had repairs on has the Main CI repair job placed beside Pipeline fixes once", async () => {
    const state = fresh();
    state.placed = { [FIX]: "setup-2" };
    const first = await started(state);
    await waitFor(() => expect(state.claims).toEqual([true]), SETTLES);
    expect(state.owned).toEqual([{ job: REPAIR, beside: FIX }]);
    expect(state.placed).toEqual({ [FIX]: "setup-2", [REPAIR]: "setup-2" });
    // Through the manifest's own reach, before the claim.
    const lines = first.calls.map(({ line }) => line);
    expect(ownCalls(first)).toEqual([{ line: "POST /settings/model-roles/own", admitted: true }]);
    expect(lines.indexOf("POST /settings/model-roles/own")).toBeLessThan(lines.indexOf("POST /ci/main-lines/claim"));
    const stateDir = first.api.stateDir;
    await first.deactivate();
    const second = await started(state, { stateDir });
    try {
        await waitFor(() => expect(state.claims).toEqual([true, true]), SETTLES);
        expect(state.owned).toHaveLength(1);
    } finally {
        await first.dispose();
        await second.dispose();
    }
});

test("a carry the daemon refused is tried again at the next activation, and a stored off holds main's repair off until it is made", async () => {
    // The ladder itself says the job is on (nobody placed a job here): only the off not yet carried holds repairs off.
    const state = fresh();
    state.refuseOwn = true;
    const first = await started(state, { settings: { autoRepair: false } });
    await waitFor(() => expect(state.claims).toEqual([false]), SETTLES);
    expect(state.owned).toEqual([{ job: REPAIR }]);
    failingMain(first, 41);
    await waitFor(async () => expect((await repairOf(first))["web\nmain"]?.decisions.map(({ kind }) => kind)).toEqual(["reported"]), SETTLES);
    expect(state.said).toEqual([]);
    const stateDir = first.api.stateDir;
    await first.deactivate();
    state.refuseOwn = false;
    const second = await started(state, { settings: { autoRepair: false }, stateDir });
    try {
        await waitFor(() => expect(state.claims).toEqual([false, false]), SETTLES);
        expect(state.owned).toEqual([{ job: REPAIR }, { job: REPAIR }]);
        expect(state.placed).toEqual({ [FIX]: SUGGESTED });
    } finally {
        await first.dispose();
        await second.dispose();
    }
});

test("a refused carry in a sandbox that had repairs on leaves the ladder's own answer, and is tried again too", async () => {
    const state = fresh();
    state.refuseOwn = true;
    const first = await started(state);
    await waitFor(() => expect(state.claims).toEqual([true]), SETTLES);
    const stateDir = first.api.stateDir;
    await first.deactivate();
    state.refuseOwn = false;
    const second = await started(state, { stateDir });
    try {
        await waitFor(() => expect(state.claims).toEqual([true, true]), SETTLES);
        expect(state.owned).toEqual([
            { job: REPAIR, beside: FIX },
            { job: REPAIR, beside: FIX },
        ]);
    } finally {
        await first.dispose();
        await second.dispose();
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
    state.runs = [failedOnBranch(51)];
    const fake = await started(state);
    try {
        await waitFor(() => expect(state.said).toHaveLength(1), SETTLES);
        expect(state.said[0]).toMatchObject({ conversationId: expect.stringMatching(/^fix-web-/u), isolated: true, job: FIX });
        expect(state.said[0]?.prompt).toContain("failed on branch bump/kit");
        // Through the manifest's own reach, and with no person asserted: nobody pressed.
        expect(agentCalls(fake)).toEqual([{ line: "POST /agent", admitted: true }]);
        expect(fake.calls).toContainEqual({ line: "GET /settings/model-roles", admitted: true });
        // The run heard again asks for another pass, which reads the board again, finds the attempt and starts nothing more.
        const boardRead = (): number => fake.calls.filter(({ line }) => line === "GET /ci/runs").length;
        const before = boardRead();
        fake.emit({ kind: "ci", event: { kind: "run", run: failedOnBranch(51) } });
        await waitFor(() => expect(boardRead()).toBeGreaterThan(before), SETTLES);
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
    waiting.placed = {};
    waiting.runs = [failedOnBranch(52)];
    const unplaced = await started(waiting, { carried: true });
    try {
        await waitFor(() => expect(waiting.claims).toEqual([false]), SETTLES);
        const asked = rolesAsked(unplaced);
        unplaced.emit({ kind: "ci", event: { kind: "run", run: failedOnBranch(52) } });
        // Asked where the job sits at activation and again for the run it heard, and both times left it to a press.
        await waitFor(() => expect(rolesAsked(unplaced)).toBeGreaterThan(asked), SETTLES);
        await Bun.sleep(80);
        expect(waiting.said).toEqual([]);
    } finally {
        await unplaced.dispose();
    }
    const state = fresh();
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

// The two jobs are two switches (2026-12-21): until then the branches' agent also asked main's `autoRepair` setting.
test("a branch gets its fix agent with Pipeline fixes on a rung and Main CI repair on none, and none with the reverse", async () => {
    const state = fresh();
    state.placed = { [FIX]: SUGGESTED };
    state.runs = [failedOnBranch(54)];
    const fake = await started(state, { carried: true });
    try {
        await waitFor(() => expect(state.said).toHaveLength(1), SETTLES);
        expect(state.said[0]).toMatchObject({ isolated: true, job: FIX });
        expect(state.said[0]?.prompt).toContain("failed on branch bump/kit");
        // Main's repair is off all the while.
        expect(state.claims).toEqual([false]);
    } finally {
        await fake.dispose();
    }
    const reverse = fresh();
    reverse.placed = { [REPAIR]: SUGGESTED };
    reverse.runs = [failedOnBranch(55)];
    const other = await started(reverse, { carried: true });
    try {
        await waitFor(() => expect(reverse.claims).toEqual([true]), SETTLES);
        const asked = rolesAsked(other);
        other.emit({ kind: "ci", event: { kind: "run", run: failedOnBranch(55) } });
        await waitFor(() => expect(rolesAsked(other)).toBeGreaterThan(asked), SETTLES);
        await Bun.sleep(80);
        expect(reverse.said).toEqual([]);
    } finally {
        await other.dispose();
    }
});

// Which job a press runs as (board.ts): a press on a run of a failing main line continues main's one fix agent, so its
// turn is the repair job's, as whoever pressed; a press on any other run opens that run's own attempt, a pipeline fix.
test("a press on a failing main's run continues its agent as the Main CI repair job, and a press on another branch's run is a pipeline fix", async () => {
    const state = fresh();
    state.placed = {};
    const fake = await started(state, { carried: true });
    const press = (runId: number): Promise<Response> =>
        fake.route(FIX_ROUTE, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ repo: "web", runId }) });
    try {
        await waitFor(() => expect(state.claims).toEqual([false]), SETTLES);
        // With both jobs under Not assigned nothing starts by itself: main's failure is only reported.
        failingMain(fake, 41);
        await waitFor(async () => expect((await repairOf(fake))["web\nmain"]?.decisions.map(({ kind }) => kind)).toEqual(["reported"]), SETTLES);
        state.runs = [run(41, "failed"), failedOnBranch(56)];
        expect((await press(41)).status).toBe(200);
        expect((await press(56)).status).toBe(200);
        expect(state.said.map(({ job }) => job)).toEqual([REPAIR, FIX]);
        expect(state.said[0]?.conversationId).not.toBe(state.said[1]?.conversationId);
        // Both as the person who pressed, never as the extension.
        expect(agentCalls(fake).map(({ caller }) => caller?.kind)).toEqual(["person", "person"]);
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
