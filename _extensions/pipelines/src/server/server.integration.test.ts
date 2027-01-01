import type { ProblemAttempt } from "@intentic/extension-api";
import { type FakeExtension, fakeExtensionApi, type FakeExtensionOptions, type FakeManifest, projectedOutsideSubset } from "@intentic/extension-api/testing";
import type { AgentSummary } from "@intentic/sandbox-contract/schemas/agents";
import { ciFixConversationId } from "@intentic/sandbox-contract/ids/conversation-ids";
import type { CiFailedStep, CiFailure, CiRepairHandOver, PipelineRun } from "@intentic/sandbox-contract/schemas/ci";
import { SETTLES, waitFor } from "@intentic/testing/bun";
import manifestFile from "../../intentic-extension.json";
import { FIX_ROUTE, RUN_ROUTE, RUNS_ROUTE } from "../backendRoutes.js";
import { resetMainFixer } from "./main-fixer.js";
import { opt } from "./opt.js";
import { repairStore } from "./repair-store.js";
import { activateServer, MAIN_FAILURES_TOOL } from "./server.js";

/* The backend as the daemon runs it, on the real extension api against a fake daemon that judges every call by this
   manifest's reach: CI heard on its event stream, its fix agents asked for as any problem gets one and told more through
   POST /agent, main lines claimed as the owner's switch says, what the daemon kept of main's repair taken over at the
   update, and (2026-12-21) a failing branch that is no main line owed its fix agent without a press, each of the two
   under its own job: main's being on a rung of the model ladder is its switch, onto which the `autoRepair` setting it
   asked until then is carried once; the branches' the sandbox asks itself. */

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
    // Every POST /agent, as the daemon was asked: words to an agent already on main's failure.
    readonly said: { readonly conversationId?: string | undefined; readonly prompt?: string | undefined; readonly job?: string | undefined; readonly isolated?: boolean | undefined }[];
    readonly claims: boolean[];
    readonly agents: Map<string, AgentSummary>;
    handedOver: Omit<CiRepairHandOver, "autoRepair"> | undefined;
    // What POST /ci/runs/failed-steps answers; absent, one job that failed in a test step of its own.
    failedSteps?: readonly CiFailedStep[];
    // The runs the board shows (GET /ci/runs); absent, none.
    runs?: readonly PipelineRun[];
    // The runs the forge answers one by one (POST /ci/runs/run), listed or not; absent, it has none of them.
    forge?: readonly PipelineRun[];
    // Where the owner placed this extension's jobs, by job id (the sandbox's `roleSetups`): a job absent from it is "Not
    // assigned", where nothing starts its agent unasked. Undefined is a sandbox whose owner never placed a job, where
    // each runs on its suggested setup.
    placed?: Record<string, string>;
    // Every POST /settings/model-roles/own, as the daemon was asked, and whether it refuses them.
    readonly owned: { readonly job: string; readonly beside?: string }[];
    refuseOwn?: boolean;
    // How the sandbox runs (GET /settings `mode`); absent, hands-on.
    mode?: string;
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
        case "GET /settings":
            return json({ mode: state.mode ?? "hands-on" });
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
        case "POST /ci/runs/run": {
            // SAFETY: the extension's own question, as its daemon adapter sends it.
            const { repo, runId } = (await request.json()) as { repo: string; runId: number };
            const held = state.forge?.find((candidate) => candidate.repo === repo && candidate.runId === runId);
            return held === undefined ? json({ message: "not found" }, 404) : json({ run: held });
        }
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
    // What the sandbox answers each ask for an agent; absent, each is started.
    readonly attempt?: FakeExtensionOptions["attempt"];
}

// Each extension a test started, let go of when it ends.
const running: FakeExtension[] = [];
afterEach(async () => {
    await Promise.all(running.splice(0).map((fake) => fake.dispose()));
    jest.restoreAllMocks();
});

// Where the repair job sits is remembered for a few seconds: past them, a test's move of it is read.
const later = (): void => {
    const now = Date.now();
    jest.spyOn(Date, "now").mockImplementation(() => now + 10_000);
};

const started = async (state: Daemon, { settings = {}, stateDir, carried = false, attempt }: Start = {}): Promise<FakeExtension> => {
    resetMainFixer({ handoverDelayMs: 60_000 });
    const fake = await fakeExtensionApi({ manifest, daemon: daemonOf(state), settings, ...opt("stateDir", stateDir), ...opt("attempt", attempt) });
    running.push(fake);
    if (carried) {
        await repairStore(fake.api).markJobCarried();
    }
    await fake.activate({ activateServer });
    return fake;
};

const failingMain = (fake: FakeExtension, runId: number): void => fake.emit({ kind: "ci", event: { kind: "run", run: run(runId, "failed") } });

// The record as the backend keeps it, read through the same store.
const repairOf = (fake: FakeExtension): Promise<Readonly<Record<string, CiFailure>>> => repairStore(fake.api).failures();

const fresh = (): Daemon => ({ said: [], claims: [], agents: new Map(), handedOver: undefined, owned: [] });

const ownCalls = (fake: FakeExtension) => fake.calls.filter(({ line }) => line === "POST /settings/model-roles/own");

// The whole point of the move: a run that fails on main, heard on the extension's own stream, puts exactly one agent on
// it, under this extension's repair job, and a second hearing of the same run puts nobody else on it.
test("a failing run on main wakes exactly one fix agent, through the extension", async () => {
    const state = fresh();
    const fake = await started(state);
    await waitFor(() => expect(state.claims).toEqual([true]), SETTLES);
    failingMain(fake, 41);
    failingMain(fake, 41);
    await waitFor(() => expect(fake.attempts).toHaveLength(1), SETTLES);
    // Named for the run the streak began in, in the ci-fix family the board groups attempts by; nobody pressed.
    expect(fake.attempts[0]).toMatchObject({ job: REPAIR, problem: { id: expect.stringMatching(/^fix-web-/u) } });
    expect(fake.attempts[0]?.caller).toBeUndefined();
    expect(fake.attempts[0]?.problem.brief).toContain(`run 41 failed 1 job: "verify-core", on main of "web"`);
    await waitFor(async () => expect((await repairOf(fake))["web\nmain"]).toMatchObject({ turns: 1, heard: ["41/410"] }), SETTLES);
    expect(fake.activities.map(({ type }) => type)).toEqual(["ci.repair_started"]);
    // What `agents ci` reads through the turn's shell: the failing job, under its run.
    // SAFETY: the tool answers CiMainResponse as JSON (server.ts); only its words are read.
    const answer = JSON.parse(String(await fake.callTool(MAIN_FAILURES_TOOL))) as { text: string };
    expect(answer.text).toContain("web · main: FAILING since");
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
    await waitFor(() => expect(state.claims).toEqual([true, true]), SETTLES);
    failingMain(second, 41);
    await waitFor(() => expect(state.said).toHaveLength(1), SETTLES);
    // A message to main's agent is the repair job's turn, like its start.
    expect(state.said[0]).toMatchObject({ conversationId: "fix-web-40", job: REPAIR });
    expect(second.attempts).toEqual([]);
    await waitFor(async () => expect((await repairOf(second))["web\nmain"]).toMatchObject({ turns: 3, heard: ["40/400", "41/410"] }), SETTLES);
});

// The owner's switch for main's repair (2026-12-21) is its job being on a rung: on none, main's failure is only reported,
// nobody is sent, and main lines are let go of, so the owner's own `ci` automations hear main fail again. Nothing says a
// job moved on the Jobs page, so the next frame of the CI feed finds it out and the claim follows.
test("main's repair starts only while the Main CI repair job is on a rung, and the claim on main lines follows it on and off", async () => {
    const state = fresh();
    state.placed = { [FIX]: SUGGESTED };
    const fake = await started(state, { carried: true });
    await waitFor(() => expect(state.claims).toEqual([false]), SETTLES);
    failingMain(fake, 41);
    await waitFor(
        async () =>
            expect((await repairOf(fake))["web\nmain"]?.decisions).toMatchObject([
                {
                    kind: "reported",
                    detail: "The Main CI repair job is not on a model level (Sandbox ▸ Agent ▸ Jobs), so nobody was sent.",
                },
            ]),
        SETTLES,
    );
    expect(fake.attempts).toEqual([]);
    // Put on a rung: the frames of the next run, still going, claim main lines before it fails, and its failure
    // starts the agent.
    state.placed = { ...state.placed, [REPAIR]: SUGGESTED };
    later();
    fake.emit({ kind: "ci", event: { kind: "run", run: run(42, "running") } });
    await waitFor(() => expect(state.claims).toEqual([false, true]), SETTLES);
    failingMain(fake, 42);
    await waitFor(() => expect(fake.attempts).toHaveLength(1), SETTLES);
    expect(fake.attempts[0]).toMatchObject({ job: REPAIR });
    // Taken off again: a turn settling finds it out as a frame does, and main lines are let go of, once.
    state.placed = { [FIX]: SUGGESTED };
    later();
    fake.emit({ kind: "run", conversationId: fake.attempts[0]?.problem.id ?? "", run: "r1", outcome: "done", closing: "" });
    await waitFor(() => expect(state.claims).toEqual([false, true, false]), SETTLES);
    // The setting is gone: nothing was carried here, and nothing asked to be.
    expect(ownCalls(fake)).toEqual([]);
});

// What each sandbox had is carried onto the new job once (repair-switch.ts). A sandbox whose owner had switched
// `autoRepair` off keeps main's repair off, also while the daemon refuses the carry: it is tried again at the next
// activation, before anything is claimed or caught up, and from then on only where the owner puts the job says anything.
test("a sandbox that had autoRepair off has the Main CI repair job taken off the ladder once, however long that takes", async () => {
    const state = fresh();
    state.refuseOwn = true;
    const settings = { autoRepair: false };
    // The ladder itself says the job is on (nobody placed a job here): only the off not yet carried holds repairs off.
    const first = await started(state, { settings });
    await waitFor(() => expect(state.claims).toEqual([false]), SETTLES);
    failingMain(first, 41);
    await waitFor(async () => expect((await repairOf(first))["web\nmain"]?.decisions.map(({ kind }) => kind)).toEqual(["reported"]), SETTLES);
    expect(first.attempts).toEqual([]);
    const stateDir = first.api.stateDir;
    await first.deactivate();

    state.refuseOwn = false;
    const second = await started(state, { settings, stateDir });
    await waitFor(() => expect(state.claims).toEqual([false, false]), SETTLES);
    expect(state.owned).toEqual([{ job: REPAIR }, { job: REPAIR }]);
    expect(state.placed).toEqual({ [FIX]: SUGGESTED });
    await second.deactivate();

    // The owner then puts the job on a rung. The setting still stored as off is not read again: nothing takes it back off.
    state.placed = { [FIX]: SUGGESTED, [REPAIR]: SUGGESTED };
    const third = await started(state, { settings, stateDir });
    await waitFor(() => expect(state.claims).toEqual([false, false, true]), SETTLES);
    failingMain(third, 42);
    await waitFor(() => expect(third.attempts).toHaveLength(1), SETTLES);
    expect(ownCalls(third)).toEqual([]);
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
    await started(state, { stateDir });
    await waitFor(() => expect(state.claims).toEqual([true, true]), SETTLES);
    expect(state.owned).toHaveLength(1);
});

// A branch that is no main line (2026-12-21): its failed run is owed the board's own Fix without a press; four failed runs
// on bump branches had sat in the Inbox at "nobody is on it" for twelve hours. The two jobs are two switches: main's
// repair is on no rung here, and what `pipeline-fix` is on the sandbox asks itself (its extensions/problems/ suites).
const failedOnBranch = (runId: number): PipelineRun => ({ ...run(runId, "failed"), branch: "bump/kit", createdAt: Date.now() - 60_000 });

test("a failing branch is owed a fix agent, said at activation and as its runs fail, with Main CI repair on no rung", async () => {
    const state = fresh();
    state.placed = { [FIX]: SUGGESTED };
    state.runs = [failedOnBranch(51)];
    const fake = await started(state, { carried: true });
    await waitFor(() => expect(fake.owedChanges).toEqual([FIX]), SETTLES);
    expect(state.claims).toEqual([false]);
    const [owed] = await fake.owed(FIX);
    expect(owed?.id).toMatch(/^fix-web-/u);
    expect((await fake.openOwed(FIX, owed?.id ?? ""))?.brief).toContain("failed on branch bump/kit");
    // Main's repair starts by its own policy, so it names nothing owed.
    await expect(fake.owed(REPAIR)).rejects.toThrow("is owed no agent");
    fake.emit({ kind: "ci", event: { kind: "run", run: failedOnBranch(51) } });
    await waitFor(() => expect(fake.owedChanges).toEqual([FIX, FIX]), SETTLES);
    // Nothing here starts it, and main's own record knows nothing of it.
    expect(fake.attempts).toEqual([]);
    expect(await repairOf(fake)).toEqual({});
});

const DEV = { kind: "person" as const, email: "dev@example.com", tier: "collaborator" as const };
const pressFix = (fake: FakeExtension, runId: number, body: object = {}): Promise<Response> =>
    fake.route(FIX_ROUTE, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ repo: "web", runId, ...body }) }, { caller: DEV });

// Which job a press runs as (board.ts): a press on a run of a failing main line continues main's one fix agent, so its
// turn is the repair job's, as whoever pressed; a press on any other run opens that run's own attempt, a pipeline fix.
test("a press on a failing main's run continues its agent as the Main CI repair job, and a press on another branch's run is a pipeline fix", async () => {
    const state = fresh();
    state.placed = {};
    const fake = await started(state, { carried: true });
    await waitFor(() => expect(state.claims).toEqual([false]), SETTLES);
    // With both jobs under Not assigned nothing starts by itself: main's failure is only reported.
    failingMain(fake, 41);
    await waitFor(async () => expect((await repairOf(fake))["web\nmain"]?.decisions.map(({ kind }) => kind)).toEqual(["reported"]), SETTLES);
    state.runs = [run(41, "failed"), failedOnBranch(56)];
    expect((await pressFix(fake, 41)).status).toBe(200);
    expect((await pressFix(fake, 56)).status).toBe(200);
    // Both as the person who pressed, never as the extension.
    expect(fake.attempts).toMatchObject([
        { job: REPAIR, caller: DEV },
        { job: FIX, caller: DEV },
    ]);
    expect(fake.attempts[0]?.problem.id).not.toBe(fake.attempts[1]?.problem.id);
    // Each pushes its own fix where it failed, both settings on until the owner says otherwise.
    expect(fake.attempts[0]?.problem.brief).toContain("YOU PUSH YOUR FIX TO main YOURSELF");
    expect(fake.attempts[1]?.problem.brief).toContain("YOU PUSH YOUR FIX TO bump/kit YOURSELF");
});

// 2026-12-30: the sandbox refuses a push from a conversation's checkout while it runs hands-off, and sends what lands
// itself. Told to push there, main's agent reported each fix as stuck.
test("no agent is told to push in a hands-off sandbox, with both settings on", async () => {
    const state = fresh();
    state.placed = {};
    state.mode = "hands-off";
    const fake = await started(state, { carried: true });
    failingMain(fake, 41);
    await waitFor(async () => expect((await repairOf(fake))["web\nmain"]?.decisions.map(({ kind }) => kind)).toEqual(["reported"]), SETTLES);
    state.runs = [run(41, "failed"), failedOnBranch(56)];
    expect([(await pressFix(fake, 41)).status, (await pressFix(fake, 56)).status]).toEqual([200, 200]);
    const briefs = fake.attempts.map(({ problem }) => problem.brief);
    expect(briefs).toHaveLength(2);
    for (const brief of briefs) {
        expect(brief).not.toContain("git push");
        expect(brief).toContain("your landed fix is committed and pushed from the main tree");
    }
});

test("Fix on the board asks for an agent as whoever pressed, with what they picked; one in play, or one the sandbox will not start, is said", async () => {
    const answers: ProblemAttempt[] = [
        { kind: "started", conversationId: "fix-web-1f", attempt: 1 },
        { kind: "busy", conversationId: "fix-web-1f", reason: "An agent is already working on this failure." },
        { kind: "refused", reason: "The earlier attempt could not be set aside: it is still stopping" },
    ];
    const state = fresh();
    state.runs = [failedOnBranch(51)];
    const fake = await started(state, { attempt: () => answers.shift()! });
    const pick = { agent: "claude", model: "claude-opus-5-5" };
    const pressed = await pressFix(fake, 51, { pick, mode: "start-over", sendAt: 1_900_000_000_000, sendAtReopen: true });
    expect(await pressed.json()).toEqual({ conversationId: "fix-web-1f" });
    expect(fake.attempts).toMatchObject([
        { job: FIX, caller: DEV, pick, mode: "start-over", sendAt: 1_900_000_000_000, sendAtReopen: true, problem: { id: "fix-web-1f" } },
    ]);
    const busy = await pressFix(fake, 51);
    expect([busy.status, await busy.json()]).toEqual([409, { error: "An agent is already working on this failure." }]);
    const refused = await pressFix(fake, 51);
    expect([refused.status, await refused.json()]).toEqual([409, { error: "The earlier attempt could not be set aside: it is still stopping" }]);
});

// 2027-01-01: a step outside the repository ("fill the privacy field in the store's dashboard") was the owner's alone, though
// the sandbox has a browser and accounts of its own. A maintainer's yes, to the words they read, sends its agent to take it.
test("a maintainer has an agent take the step one left, in the words they read, and nobody below may", async () => {
    const state = fresh();
    state.runs = [failedOnBranch(51)];
    // Its failure reads as the fleet's, which no Fix is started on; an agent sent to take a step is not sent after the code.
    state.failedSteps = [{ job: "publish", id: 511, step: "Set up job", steps: [] }];
    const fake = await started(state, { carried: true });
    const fixer = ciFixConversationId("web", 51);
    state.agents.set(fixer, summary(fixer, "idle"));
    const step = "In the store's dashboard, fill in `privacy`, then Re-run.";
    fake.emit({ kind: "run", conversationId: fixer, run: "r1", outcome: "done", closing: `Owner step: ${step}` });
    await waitFor(async () => expect((await repairStore(fake.api).ownerSteps())[fixer]?.step).toBe(step), SETTLES);

    const press = (body: object, tier: "collaborator" | "maintainer"): Promise<Response> =>
        fake.route(
            FIX_ROUTE,
            { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ repo: "web", runId: 51, ...body }) },
            { caller: { ...DEV, tier } },
        );
    expect((await press({ step }, "collaborator")).status).toBe(403);
    const moved = await press({ step: "Delete the listing." }, "maintainer");
    expect([moved.status, await moved.json()]).toEqual([409, { error: "that step has changed since you read it" }]);
    expect((await press({}, "maintainer")).status).toBe(412);
    expect(fake.attempts).toEqual([]);

    expect((await press({ step }, "maintainer")).status).toBe(200);
    expect(fake.attempts).toMatchObject([{ job: FIX, problem: { id: fixer } }]);
    for (const words of [fake.attempts[0]?.problem.brief, fake.attempts[0]?.problem.nudge]) {
        expect(words).toContain(step);
        expect(words).toContain("That is their yes to this step");
        // Not beside the words that call a store's dashboard the owner's alone.
        expect(words).not.toContain("IF THE CAUSE IS OUTSIDE THIS REPOSITORY");
    }
});

// 2027-01-01: each release is a run of its own, so the step one release's agent left was nowhere on the next one's row, which
// offered a fresh fix for it. The board now says whose step it is, and the press on the later run goes to that agent.
test("a later release that failed the same is shown with the earlier one's agent, and a press for its step continues that agent", async () => {
    const state = fresh();
    const release = (runId: number): PipelineRun => ({ ...run(runId, "failed"), branch: `v1.${runId}.0`, workflow: "webstore publish", createdAt: Date.now() - 60_000 + runId });
    const fake = await started(state, { carried: true });
    const fixer = ciFixConversationId("web", 51);
    for (const runId of [51, 52]) {
        fake.emit({ kind: "ci", event: { kind: "run", run: release(runId) } });
    }
    await waitFor(async () => expect((await repairStore(fake.api).releases())["web\nwebstore publish"]).toHaveLength(2), SETTLES);
    state.agents.set(fixer, summary(fixer, "idle"));
    const step = "In the store's dashboard, fill in `privacy`, then Re-run.";
    fake.emit({ kind: "run", conversationId: fixer, run: "r1", outcome: "done", closing: `Owner step: ${step}` });
    await waitFor(async () => expect((await repairStore(fake.api).ownerSteps())[fixer]?.step).toBe(step), SETTLES);

    // The board lists the newest few runs, the earlier release's no longer among them.
    state.runs = [release(52)];
    const [owed] = await fake.owed(FIX);
    expect(owed?.id).toBe(ciFixConversationId("web", 52));
    expect(await fake.openOwed(FIX, owed?.id ?? "")).toBeUndefined();
    const board = await fake.route(RUNS_ROUTE, { method: "GET" }, { caller: DEV });
    expect(await board.json()).toMatchObject({ releaseAgents: [{ repo: "web", runId: 52, conversationId: fixer }] });

    const pressed = await fake.route(
        FIX_ROUTE,
        { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ repo: "web", runId: 52, step }) },
        { caller: { ...DEV, tier: "maintainer" } },
    );
    expect(pressed.status).toBe(200);
    expect(fake.attempts).toMatchObject([{ job: FIX, problem: { id: fixer } }]);
    expect(fake.attempts[0]?.problem.nudge).toContain("on branch v1.52.0");
});

// The board asks before it offers Fix: a run cancelled under its jobs, no step of its own failing, is no code failure and
// its reasons come back to say so, while a test that failed is the code's. A press without `force` on the first is refused
// in the same words, naming the button that forces it.
test("the verdict route tells a cancelled run from a code failure, as the press would", async () => {
    const state = fresh();
    const fake = await started(state);
    const post = (route: string, body: object): Promise<Response> =>
        fake.route(route, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    expect(await (await post("verdict", { repo: "web", runId: 41 })).json()).toEqual({ notCode: [] });
    state.failedSteps = [{ job: "verify-core / verify", id: 411, step: "Run tests", steps: [], annotations: ["The operation was canceled."] }];
    expect(await (await post("verdict", { repo: "web", runId: 42 })).json()).toEqual({
        notCode: ["it was cancelled mid-run with no step of its own failing (verify-core / verify)"],
    });
    expect((await post("verdict", { repo: "nowhere", runId: 42 })).status).toBe(404);
});

// A link to a run the list no longer holds opened on "isn't among the recent runs": the forge still has it.
test("the run route answers one run from its forge, on the list or not", async () => {
    const fake = await started({ ...fresh(), runs: [], forge: [run(41, "failed")] });
    const post = (body: object): Promise<Response> =>
        fake.route(RUN_ROUTE, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    expect(await (await post({ repo: "web", runId: 41 })).json()).toEqual({ run: run(41, "failed") });
    expect((await post({ repo: "nowhere", runId: 41 })).status).toBe(404);
    expect((await post({ repo: "web" })).status).toBe(400);
});

// A turn on a local model is listed these tools in the JSON Schema llama.cpp reads: a tool whose schema could not be
// held there would be listed as an object of any arguments, its parameters' names and types lost to the model.
test("every tool is listed to a local model inside what llama.cpp reads", async () => {
    const fake = await started(fresh());
    expect(projectedOutsideSubset(await fake.tools())).toEqual([]);
});
