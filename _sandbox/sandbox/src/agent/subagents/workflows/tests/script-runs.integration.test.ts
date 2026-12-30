import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SETTLES, waitFor } from "@intentic/testing/bun";
import { unstubbed } from "@intentic/testing";
import { WORKSPACE_ROOT } from "@intentic/constants";
import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import type { Services } from "../../../../composition.js";
import { spawnServices } from "../../../../harness/spawn-services.testing.js";
import { drivenBy } from "../../../../seams/turn-starter.testing.js";
import type { TurnInput, TurnStarter } from "../../../../seams/turn-starter.js";
import { memoryFleet } from "../../../../conversations/registry/agents-registry.testing.js";
import { conversationEntry } from "../../../../conversations/registry/agents-store.testing.js";
import { childActor } from "../../../../auth/principal.js";
import { resetChildrenForTest, spawnChild } from "../../children.js";
import { cancelChild } from "../../family/child-cancel.js";
import { stopFamily } from "../../family/family-stop.js";
import { childResultDoor, CHILDREN, isWorker } from "../../child-records.js";
import { childRecordOf } from "../../child-spec.js";
import { resetSubagents, waitForSubagent } from "../../subagents.js";
import { awaitScriptRun, resetScriptRunsForTest, type ScriptRunStatus, scriptRunsInFlight, startScriptRun, stopScriptRun, parentsAwaitingRuns } from "../script-runs.js";
import { recoverKinds } from "../../../../seams/restart/in-flight.testing.js";
import { callKey } from "../script-run-calls.js";
import { HEARD_GRACE_MS } from "../../waiting/work-wait.js";
import { scriptRunsDocument } from "../script-run-store.js";
import { openDirectory } from "../../../../store/open-document.js";
import { SteeringQueue } from "../../../checkpoints/agent-steering.js";
import { STEER_HEARD } from "../../../../conversations/actor/conversation-holdings.js";

// A fan-out end to end over the real child engine: its workers are spawned children, its calls are kept, and its
// ending reaches its parent once.

const actors = memoryFleet().conversations;
const parent = { conversationId: "conv-parent", cwd: WORKSPACE_ROOT };
const told: string[] = [];

beforeEach(() => {
    told.length = 0;
    resetScriptRunsForTest();
    resetSubagents(actors);
    resetChildrenForTest(actors);
});

// The daemon over a history volume of the test's own, whose registry names the parent and every child of it, and whose
// parent hears what it is told.
const daemon = async (body: TurnStarter["stream"]): Promise<{ readonly services: Services; readonly root: string }> => {
    const root = await mkdtemp(join(tmpdir(), "script-runs-"));
    const driven = drivenBy(spawnServices({}, [], actors), body);
    const services = unstubbed<Services>("services", {
        ...driven,
        config: unstubbed<Services["config"]>("config", { historyRoot: root }),
        agents: unstubbed<Services["agents"]>("agents", {
            // The family a Stop all reads beside the spawn records, which already hold every worker of a run here.
            ids: () => [],
            entry: (id: string) =>
                id === parent.conversationId
                    ? conversationEntry({ id })
                    : id.startsWith("sub-")
                      ? conversationEntry({ id, identity: { startedBy: childActor(parent.conversationId) } })
                      : undefined,
        }),
        turns: {
            ...driven.turns,
            say: async (said) => {
                told.push(said.turn.prompt);
                return { delivered: "steered", run: "run-parent" };
            },
        },
    });
    return { services, root };
};

// A child that answers its prompt back, each turn.
const echoing = (turns: TurnInput[]): TurnStarter["stream"] =>
    async function* echo(input: TurnInput): AsyncGenerator<AgentEvent> {
        turns.push(input);
        yield { kind: "delta", text: `Checked: ${input.prompt.split("\n")[0] ?? ""}` };
        yield { kind: "text_end" };
        yield { kind: "done" };
    };

const silent = (turns: TurnInput[] = []): TurnStarter["stream"] =>
    async function* hang(input: TurnInput): AsyncGenerator<AgentEvent> {
        turns.push(input);
        await new Promise(() => {});
        yield { kind: "done" };
    };

const finished = async (services: Services, run: string): Promise<ScriptRunStatus> => {
    const status = await awaitScriptRun(services, parent.conversationId, run, 10_000, new AbortController().signal);
    if ("ok" in status) {
        throw new Error(status.message);
    }
    return status;
};

const started = async (services: Services, script: string, over: Partial<Parameters<typeof startScriptRun>[2]> = {}): Promise<string> => {
    const run = await startScriptRun(services, parent, { script, defaults: { provider: "claude", model: "claude-sonnet-4-6" }, ...over });
    if (!run.ok) {
        throw new Error(run.message);
    }
    return run.run;
};

describe("a fan-out", () => {
    it("fans its calls out as children, returns what its script returns, and wakes its parent once with it", async () => {
        const turns: TurnInput[] = [];
        const { services } = await daemon(echoing(turns));
        const run = await started(
            services,
            `export const meta = { name: "review", phases: [{ title: "Review" }] };
             phase("Review");
             const found = await parallel(args.files.map((file) => () => agent("review " + file, { label: file })));
             return { found };`,
            { args: { files: ["a.ts", "b.ts"] } },
        );

        expect(await finished(services, run)).toMatchObject({
            state: "done",
            phase: "Review",
            calls: { total: 2, running: 0, done: 2, failed: 0, cached: 0 },
            result: { found: ["Checked: review a.ts", "Checked: review b.ts"] },
        });
        expect(turns.map((turn) => turn.prompt).toSorted()).toEqual(["review a.ts", "review b.ts"]);
        expect(turns[0]).toMatchObject({ agent: "claude", model: "claude-sonnet-4-6", isolated: true, unattended: true });
        expect(told).toHaveLength(1);
        expect(told[0]).toContain('"Checked: review a.ts"');
        // Its workers' endings are the run's: a wait of the parent's on "any" has nothing to hand over.
        expect(await waitForSubagent(actors, parent.conversationId, { until: ["finished"], timeoutMs: 100 })).toMatchObject({ outcome: "unknown-target" });
    });

    it("starts a worker that only answers with no folders, and fails a call that names some as well", async () => {
        const turns: TurnInput[] = [];
        const { services } = await daemon(echoing(turns));
        const run = await started(
            services,
            `export const meta = { name: "sort" };
             const said = await agent("sort this", { answerOnly: true });
             return { said, both: await agent("sort that", { answerOnly: true, paths: ["ui"] }).catch((error) => error.message) };`,
        );
        expect(await finished(services, run)).toMatchObject({ state: "done", result: { said: "Checked: sort this", both: expect.stringContaining("pass one of them") } });
        expect(turns.map(({ prompt, checkoutPaths }) => ({ prompt, checkoutPaths }))).toEqual([{ prompt: "sort this", checkoutPaths: [] }]);
    });

    it("hands the script the value a worker submitted before its provider refused the rest of its turn", async () => {
        const { services } = await daemon(async function* (input: TurnInput): AsyncGenerator<AgentEvent> {
            if (input.prompt.startsWith("hand it in")) {
                childResultDoor(services, input.conversationId)?.take({ ok: true });
            }
            yield { kind: "error", message: "No capacity available for this model" };
        });
        const run = await started(
            services,
            `export const meta = { name: "refused" };
             const schema = { type: "object", properties: { ok: { type: "boolean" } }, required: ["ok"], additionalProperties: false };
             const handed = await agent("hand it in", { schema });
             const silent = await agent("say nothing", { schema }).catch((error) => error.message);
             return { handed, silent };`,
        );

        expect((await finished(services, run)).result).toEqual({ handed: { ok: true }, silent: expect.stringContaining("No capacity available") });
    });

    it("sends a worker back to fix a result that does not match its schema, and hands the script the fixed value", async () => {
        const turns: TurnInput[] = [];
        const body = async function* (input: TurnInput): AsyncGenerator<AgentEvent> {
            turns.push(input);
            yield { kind: "delta", text: turns.length === 1 ? "It is real." : '```json\n{"verdict": "real"}\n```' };
            yield { kind: "text_end" };
            yield { kind: "done" };
        };
        const { services } = await daemon(body);
        const run = await started(
            services,
            `export const meta = { name: "verify" };
             return await agent("verify finding 3", { schema: { type: "object", properties: { verdict: { type: "string" } }, required: ["verdict"] } });`,
        );

        expect(await finished(services, run)).toMatchObject({ state: "done", result: { verdict: "real" } });
        expect(turns).toHaveLength(2);
    });

    it("ends failed with its script's error when a call fails and nothing catches it", async () => {
        const body = async function* (): AsyncGenerator<AgentEvent> {
            yield { kind: "error", message: "Provider refused." };
            yield { kind: "done" };
        };
        const { services } = await daemon(body);
        const run = await started(services, `export const meta = { name: "fragile" };\nreturn await agent("go", { label: "the one" });`);

        expect(await finished(services, run)).toMatchObject({ state: "failed", error: expect.stringContaining("the one: Provider refused."), calls: { failed: 1 } });
        expect(told).toHaveLength(1);
    });

    // A runner from before 2026-12-28 offers a spawned child the tool and hands the call here.
    it("is refused to a conversation another one spawned", async () => {
        const turns: TurnInput[] = [];
        const { services } = await daemon(echoing(turns));
        services.conversations.holdings(CHILDREN).hold(parent.conversationId, "sub-away", childRecordOf({ prompt: "Port it", provider: "claude", model: "claude-sonnet-4-6" }, 1), "sub-away");
        const script = `export const meta = { name: "x" };\nreturn await agent("go");`;
        expect(await startScriptRun(services, { ...parent, conversationId: "sub-away" }, { script })).toEqual({ ok: false, message: expect.stringContaining("another conversation spawned it") });
        expect(turns).toEqual([]);
    });

    it("starts nothing for a script with no meta, and fails a call that names no provider when the run has no defaults", async () => {
        const turns: TurnInput[] = [];
        const { services } = await daemon(echoing(turns));
        for (const script of ["return 1;", `export const meta = { description: "no name" };`]) {
            expect(await startScriptRun(services, parent, { script })).toMatchObject({ ok: false });
        }
        const run = await startScriptRun(services, parent, { script: `export const meta = { name: "bare" };\nreturn await agent("go");` });
        expect(await finished(services, run.ok ? run.run : "")).toMatchObject({ state: "failed", error: expect.stringContaining("needs a provider") });
        expect(turns).toEqual([]);
    });
});

describe("a resumed run", () => {
    it("hands back every call whose prompt and options are unchanged, and pays only for the edited one", async () => {
        const turns: TurnInput[] = [];
        const { services } = await daemon(echoing(turns));
        const first = await started(services, `export const meta = { name: "audit" };\nreturn await parallel([() => agent("a"), () => agent("b"), () => agent("c")]);`);
        expect(await finished(services, first)).toMatchObject({ state: "done", result: ["Checked: a", "Checked: b", "Checked: c"] });
        turns.length = 0;

        const second = await started(services, `export const meta = { name: "audit" };\nreturn await parallel([() => agent("a"), () => agent("B, again"), () => agent("c")]);`, {
            resume: first,
        });

        expect(await finished(services, second)).toMatchObject({
            state: "done",
            result: ["Checked: a", "Checked: B, again", "Checked: c"],
            calls: { total: 3, cached: 2 },
        });
        expect(turns.map((turn) => turn.prompt)).toEqual(["B, again"]);
    });

    // bb's replay stops at the first call that comes back in another order (server-harness.test.ts there): a pipeline's
    // later stages are asked in the order the earlier ones finish, which differs run to run.
    it("replays a pipeline whose stages finished in another order", async () => {
        // Which "find" ends first: the other one is held until that one has gone out.
        let first = "find y";
        let ended = Promise.withResolvers<void>();
        const turns: TurnInput[] = [];
        const { services } = await daemon(async function* (input: TurnInput): AsyncGenerator<AgentEvent> {
            turns.push(input);
            // Said first: a provider with no reading starts one child, and the next once it answers.
            yield { kind: "delta", text: `done ${input.prompt}` };
            if (input.prompt.startsWith("find ") && input.prompt !== first) {
                await ended.promise;
            }
            if (input.prompt === `check done ${first}`) {
                ended.resolve();
            }
            yield { kind: "text_end" };
            yield { kind: "done" };
        });
        const script = `export const meta = { name: "pipe" };\nreturn await pipeline(["x", "y"], (item) => agent("find " + item), (found) => agent("check " + found));`;
        const run = await started(services, script);
        expect(await finished(services, run)).toMatchObject({ state: "done", result: ["done check done find x", "done check done find y"] });
        turns.length = 0;
        first = "find x";
        ended = Promise.withResolvers<void>();

        const again = await started(services, script, { resume: run });

        expect(await finished(services, again)).toMatchObject({ state: "done", calls: { total: 4, cached: 4 } });
        expect(turns).toEqual([]);
    });

    it("is refused for a run of another conversation's, or one still running", async () => {
        const { services } = await daemon(silent());
        const running = await started(services, `export const meta = { name: "slow" };\nreturn await agent("go");`);
        expect(await startScriptRun(services, parent, { script: `export const meta = { name: "x" };`, resume: running })).toMatchObject({ ok: false, message: expect.stringContaining("still running") });
        stopScriptRun(parent.conversationId, running);
        await finished(services, running);
        expect(await startScriptRun(services, { ...parent, conversationId: "conv-other" }, { script: `export const meta = { name: "x" };`, resume: running })).toMatchObject({ ok: false });
    });
});

describe("a run across a restart", () => {
    it("waits on the worker its cut call already had rather than starting it twice", async () => {
        const gate = Promise.withResolvers<void>();
        const turns: TurnInput[] = [];
        const body = async function* (input: TurnInput): AsyncGenerator<AgentEvent> {
            turns.push(input);
            await gate.promise;
            yield { kind: "delta", text: "Ported." };
            yield { kind: "text_end" };
            yield { kind: "done" };
        };
        const { services, root } = await daemon(body);
        // The worker the run had started before the daemon went down, still working.
        const worker = await spawnChild(services, parent, { prompt: "port it", provider: "claude", model: "claude-sonnet-4-6", run: { id: "wfr-cut" } });
        if (!worker.ok) {
            throw new Error(worker.message);
        }
        expect(isWorker(actors, worker.id)).toBe(true);
        const now = Date.now();
        await openDirectory(scriptRunsDocument, join(root, scriptRunsDocument.path)).write("wfr-cut", {
            parent: parent.conversationId,
            cwd: parent.cwd,
            name: "port",
            source: `export const meta = { name: "port" };\nreturn await agent("port it");`,
            args: null,
            defaults: { provider: "claude", model: "claude-sonnet-4-6" },
            concurrency: 8,
            state: "running",
            log: [],
            calls: [
                {
                    key: callKey("port it", { provider: "claude", model: "claude-sonnet-4-6", harness: null, effort: null, schema: null }),
                    occurrence: 0,
                    label: "port it",
                    child: worker.id,
                    state: "running",
                    repairs: 0,
                },
            ],
            startedAt: now,
            at: now,
        });

        await recoverKinds(services, [scriptRunsInFlight]);
        gate.resolve();

        expect(await finished(services, "wfr-cut")).toMatchObject({ state: "done", result: "Ported.", calls: { total: 1 } });
        expect(turns.map((turn) => turn.prompt)).toEqual(["port it"]);
    });

    it("ends saying so, keeping its calls for a resume, where the restart resumes nothing", async () => {
        const { services, root } = await daemon(echoing([]));
        const now = Date.now();
        await openDirectory(scriptRunsDocument, join(root, scriptRunsDocument.path)).write("wfr-left", {
            parent: parent.conversationId,
            cwd: parent.cwd,
            name: "left",
            source: `export const meta = { name: "left" };`,
            args: null,
            concurrency: 8,
            state: "running",
            log: [],
            calls: [],
            startedAt: now,
            at: now,
        });

        await recoverKinds(services, [scriptRunsInFlight], { resume: false, why: "off" });

        await waitFor(() => expect(told).toHaveLength(1), SETTLES);
        expect(told[0]).toContain('resume: "wfr-left"');
    });
});

describe("stopping a run", () => {
    it("ends its script and stops its workers still working", async () => {
        const turns: TurnInput[] = [];
        const { services } = await daemon(silent(turns));
        const run = await started(services, `export const meta = { name: "endless" };\nreturn await agent("forever");`);
        await waitFor(() => expect(turns).toHaveLength(1), SETTLES);

        expect(stopScriptRun("conv-other", run)).toMatchObject({ ok: false });
        expect(stopScriptRun(parent.conversationId, run)).toMatchObject({ ok: true });
        expect(await finished(services, run)).toMatchObject({ state: "stopped" });
        expect(told).toHaveLength(1);
    });
});

// 2026-11-22, marta: a run kept starting workers while its owner stopped them one by one, with its parent at rest and no
// press that reached the run. Its card now lists it, and Stop all ends it without waking the parent.
describe("a run its owner stops", () => {
    // A worker that works until it is stopped, as a real turn does: its engine registers the abort a stop calls.
    const hanging = (turns: TurnInput[]): TurnStarter["stream"] =>
        async function* (input: TurnInput): AsyncGenerator<AgentEvent> {
            turns.push(input);
            const stopped = Promise.withResolvers<void>();
            actors.registerTurn(input.conversationId ?? "", { abort: () => stopped.resolve(), steering: new SteeringQueue() });
            await stopped.promise;
            yield { kind: "done" };
        };
    const script = `export const meta = { name: "materialize" };\nreturn await parallel(args.folders.map((folder) => () => agent("write " + folder, { label: folder })));`;

    it("is on its parent's card while it goes, and starts the next worker when one is stopped by hand", async () => {
        const turns: TurnInput[] = [];
        const { services } = await daemon(hanging(turns));
        const run = await started(services, script, { args: { folders: ["a", "b", "c"] }, concurrency: 1 });
        await waitFor(() => expect(turns).toHaveLength(1), SETTLES);
        await waitFor(() => expect(actors.state(parent.conversationId)?.scriptRuns).toMatchObject([{ id: run, name: "materialize", calls: 1, working: 1 }]), SETTLES);

        expect(await cancelChild(services, parent, turns[0]?.conversationId ?? "")).toMatchObject({ ok: true });

        await waitFor(() => expect(turns.map((turn) => turn.prompt)).toEqual(["write a", "write b"]), SETTLES);
        await waitFor(() => expect(actors.state(parent.conversationId)?.scriptRuns).toMatchObject([{ id: run, calls: 2, working: 1, failed: 1 }]), SETTLES);
        stopScriptRun(parent.conversationId, run);
        await finished(services, run);
    });

    it("ends with Stop all: no worker after it, off the card, and its parent is not woken to start it again", async () => {
        const turns: TurnInput[] = [];
        const { services } = await daemon(hanging(turns));
        const run = await started(services, script, { args: { folders: ["a", "b", "c"] }, concurrency: 1 });
        await waitFor(() => expect(turns).toHaveLength(1), SETTLES);

        expect(await stopFamily(services, parent.conversationId)).toMatchObject({ turn: false, runs: 1 });

        expect(await finished(services, run)).toMatchObject({ state: "stopped" });
        expect(actors.state(parent.conversationId)?.scriptRuns).toEqual([]);
        expect(turns).toHaveLength(1);
        expect(told).toEqual([]);
    });
});

describe("waiting on a run", () => {
    // fanout_status with waitSeconds parks up to half an hour; words said into the turn meanwhile must not sit unread.
    it("hands the turn back with waitOutcome `message` when words are said into it, and stops listening with the wait", async () => {
        const turns: TurnInput[] = [];
        const { services } = await daemon(silent(turns));
        actors.registerTurn(parent.conversationId, { abort: () => {}, steering: new SteeringQueue() });
        const run = await started(services, `export const meta = { name: "endless" };\nreturn await agent("forever");`);
        await waitFor(() => expect(turns).toHaveLength(1), SETTLES);
        const turn = new AbortController();
        const waiting = awaitScriptRun(services, parent.conversationId, run, 600_000, turn.signal, actors);
        await waitFor(() => expect(actors.holdings(STEER_HEARD).of(parent.conversationId)).toHaveLength(1), SETTLES);
        // Parked, it runs nothing: it holds no room its workers could start in (bootstrap/daemon-metrics.ts).
        expect([...parentsAwaitingRuns(actors)]).toEqual([parent.conversationId]);
        jest.useFakeTimers();
        expect(actors.steer(parent.conversationId, "Stop after this phase.")).toBe(true);
        jest.advanceTimersByTime(HEARD_GRACE_MS);
        jest.useRealTimers();
        expect(await waiting).toMatchObject({ state: "running", waitOutcome: "message" });
        expect(actors.holdings(STEER_HEARD).of(parent.conversationId)).toHaveLength(0);
        expect(parentsAwaitingRuns(actors).size).toBe(0);
        stopScriptRun(parent.conversationId, run);
        expect(await finished(services, run)).toMatchObject({ state: "stopped", waitOutcome: "ended" });
    });
});
