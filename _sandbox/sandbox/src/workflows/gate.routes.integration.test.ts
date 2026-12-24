import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mkdir, writeFile } from "node:fs/promises";
import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import type { AgentTurn } from "@intentic/sandbox-contract/schemas/agent";
import { LOOP_DIR } from "@intentic/sandbox-contract/schemas/loops";
import type { Workflow } from "@intentic/sandbox-contract/schemas/workflows";
import { SETTLES, waitFor } from "@intentic/testing/bun";
import { unstubbed } from "@intentic/testing";
import { Hono } from "hono";
import { memoryDoorTokens } from "../auth/tokens/door-tokens.js";
import type { Services } from "../composition.js";
import { guardrailsAt } from "../guardrails/guardrails.testing.js";
import { compressResponses } from "../http/compress-responses.js";
import { fileLoopsStore } from "../loops/loops-store.js";
import { createGateRoute, settledWithin } from "./gate.routes.js";
import { PAYLOAD_MAX } from "../automations/fire/run-fire.js";
import { fileWorkflowRunsStore, fileWorkflowsStore } from "./workflows-store.js";
import type { TurnStarter } from "../seams/turn-starter.js";
import { drivenBy } from "../seams/turn-starter.testing.js";
import { memoryFleet } from "../conversations/registry/agents-registry.testing.js";
import { unpinnedRouting } from "../agent/run/turn/turn-routing.testing.js";
import { createDomainEvents } from "../seams/domain-events.js";

// Gate route end to end: an identity-less runner posts, waits, and is told whether to ship. Each test uses its own
// workflow id, since the door credentials below are kept by it.

const REPOS = [{ repo: "root", base: "1111111111111111111111111111111111111111" }] as const;

// One door store for the file: each test names its own workflow id, so credentials never collide.
const DOORS = memoryDoorTokens();
const token = (id: string): Promise<string> => DOORS.ensure("gate", id);

const fakeServices = (root: string): Services => {
    const fleet = memoryFleet();
    return unstubbed<Services>("services", {
        // A step's turn names its run role, so the door looks for the model that role pins; none does here.
        ...unpinnedRouting(),
        loops: fileLoopsStore(join(root, "loops.json")),
        workflows: fileWorkflowsStore(join(root, "workflows.json")),
        workflowRuns: fileWorkflowRunsStore(join(root, "workflow-runs.json")),
        doorTokens: DOORS,
        guardrails: guardrailsAt(),
        config: unstubbed<Services["config"]>("config", { historyRoot: join(root, "history") }),
        workspace: unstubbed<Services["workspace"]>("workspace", { root }),
        // Real actors, since the runner stops a turn through them; none is ever registered here.
        agents: fleet.agents,
        conversations: fleet.conversations,
        // Heard by nobody: what reacts to a settled run is composition's to subscribe.
        events: createDomainEvents(() => {}),
        agentWorktrees: unstubbed<Services["agentWorktrees"]>("agentWorktrees", { conversationDir: () => root, snapshot: async () => REPOS }),
        transcripts: unstubbed<Services["transcripts"]>("transcripts", { append: async () => {} }),
        logger: unstubbed<Services["logger"]>("logger", { error: () => {}, warn: () => {}, info: () => {} }),
    });
};

const gated = (id: string, over: Partial<Workflow> = {}): Workflow => ({
    id,
    name: "release gate",
    maxParallel: 1,
    gate: { step: "judge", field: "release", pass: ["pass"] },
    steps: [
        {
            id: "judge",
            title: "Judge",
            goal: "a release decision exists",
            prompt: "decide whether this ships",
            needs: [],
            handoff: "fresh",
            output: { kind: "json", fields: [{ name: "release", type: "string", description: "pass | fail", required: true }] },
            checks: [],
            context: "fresh",
        },
    ],
    ...over,
});

// Writes the step's verdict file and converges on the first iteration; `release` is the judge's decision, `prompts`
// collects what it was asked.
const judging = (root: string, release: string, prompts: string[] = []): TurnStarter["stream"] =>
    async function* turn(input: AgentTurn) {
        prompts.push(input.prompt);
        const conversationId = input.conversationId ?? "";
        const n = /Iteration (\d+)/.exec(input.prompt)?.[1] ?? "1";
        await mkdir(join(root, LOOP_DIR, conversationId), { recursive: true });
        await writeFile(
            join(root, LOOP_DIR, conversationId, `iteration-${n}.json`),
            JSON.stringify({ done: true, reason: `judged ${release}`, data: { release } }),
        );
        yield { kind: "delta", text: "judged" } as AgentEvent;
        yield { kind: "done" } as AgentEvent;
    };

// The same judgment, handed in only after `delayMs`: a run that outlasts at least one heartbeat. `judged` is told when.
const judgingAfter = (root: string, release: string, delayMs: number, judged: number[] = []): TurnStarter["stream"] => {
    const judge = judging(root, release);
    return async function* turn(input, signal) {
        await new Promise((resolve) => setTimeout(resolve, delayMs));
        judged.push(Date.now());
        yield* judge(input, signal);
    };
};

const appFor = (services: Services, wake: TurnStarter["stream"], heartbeatMs?: number): Hono =>
    new Hono().post("/workflows/:id/gate", createGateRoute(drivenBy(services, wake), heartbeatMs));

const tempRoot = (): string => mkdtempSync(join(tmpdir(), "gate-"));

const THREE_HOURS = 3 * 60 * 60 * 1000;

// No query uses the door's own credential as the bearer header; a query supplies the test's own wording (wrong token,
// deadline) riding the URL like a webhook sender's would.
const post = async (app: Hono, id: string, query?: string, body = ""): Promise<Response> =>
    query === undefined
        ? app.request(`/workflows/${id}/gate`, { method: "POST", body, headers: { authorization: `Bearer ${await token(id)}` } })
        : app.request(`/workflows/${id}/gate?${query}`, { method: "POST", body });

// What a Request with a stream body needs besides RequestInit: without it the runtime refuses to send one.
const STREAMED = { duplex: "half" };

test("a passing judgment ships, and the run is the one the gate started", async () => {
    const root = tempRoot();
    const services = fakeServices(root);
    await services.workflows.save(gated("wf-pass"), true);
    const response = await post(appFor(services, judging(root, "pass")), "wf-pass");

    expect(response.status).toBe(200);
    const verdict = (await response.json()) as { outcome: string; value: string; runId: string };
    expect(verdict.outcome).toBe("pass");
    expect(verdict.value).toBe("pass");
    expect((await services.workflowRuns.get(verdict.runId))?.state).toBe("done");
});

test("a gate the owner's guardrails set to Never, by its own rule or for every kind of start, is refused before a run starts", async () => {
    const root = tempRoot();
    for (const document of [{ items: { "work.starts:workflow": "never" } }, { useCases: { "work.starts": "never" } }] as const) {
        const services = Object.assign(fakeServices(root), { guardrails: guardrailsAt(document) });
        await services.workflows.save(gated("wf-never"), true);
        expect((await post(appFor(services, judging(root, "pass")), "wf-never")).status).toBe(403);
        expect(await services.workflowRuns.list()).toEqual([]);
    }
});

test("a failing judgment answers fail over a 200, not an HTTP error", async () => {
    const root = tempRoot();
    const services = fakeServices(root);
    await services.workflows.save(gated("wf-fail"), true);
    const response = await post(appFor(services, judging(root, "fail")), "wf-fail");

    expect(response.status).toBe(200);
    expect((await response.json()).outcome).toBe("fail");
});

test("the request body reaches the step as the run's request", async () => {
    const root = tempRoot();
    const services = fakeServices(root);
    const prompts: string[] = [];
    await services.workflows.save(gated("wf-body"), true);
    const response = await post(
        appFor(services, judging(root, "pass", prompts)),
        "wf-body",
        `token=${await token("wf-body")}`,
        "sha=deadbeef url=https://preview.example",
    );
    await response.text();

    expect(prompts[0]).toContain("https://preview.example");
});

test("an unknown id and a workflow with no gate are the same 404", async () => {
    const root = tempRoot();
    const services = fakeServices(root);
    const { gate: _gate, ...ungated } = gated("wf-ungated");
    await services.workflows.save(ungated, true);
    const app = appFor(services, judging(root, "pass"));

    expect((await post(app, "wf-nothing")).status).toBe(404);
    expect((await post(app, "wf-ungated")).status).toBe(404);
});

test("a wrong token is refused before anything is spent", async () => {
    const root = tempRoot();
    const services = fakeServices(root);
    const prompts: string[] = [];
    await services.workflows.save(gated("wf-auth"), true);
    const response = await post(appFor(services, judging(root, "pass", prompts)), "wf-auth", "token=not-the-token");

    expect(response.status).toBe(401);
    expect(prompts).toEqual([]);
    expect(await services.workflowRuns.list()).toEqual([]);
});

test("a gate past its daily ceiling refuses without starting a run", async () => {
    const root = tempRoot();
    const services = fakeServices(root);
    await services.workflows.save(gated("wf-ceiling", { gate: { step: "judge", field: "release", pass: ["pass"], dailyMax: 1 } }), true);
    const app = appFor(services, judging(root, "pass"));

    expect((await post(app, "wf-ceiling")).status).toBe(200);
    const second = await post(app, "wf-ceiling");
    expect(second.status).toBe(429);
    expect(await services.workflowRuns.list()).toHaveLength(1);
});

test("a gate pointed at a field nobody declares is refused at call time", async () => {
    const root = tempRoot();
    const services = fakeServices(root);
    await services.workflows.save(gated("wf-broken", { gate: { step: "judge", field: "shipit", pass: ["pass"] } }), true);
    const response = await post(appFor(services, judging(root, "pass")), "wf-broken");

    expect(response.status).toBe(400);
    expect((await response.json()).error).toContain("shipit");
});

test("headers leave before the verdict and spaces keep a long hold talking, and the body still parses", async () => {
    const root = tempRoot();
    const services = fakeServices(root);
    await services.workflows.save(gated("wf-heartbeat"), true);

    // Before the verdict is measured against the verdict itself, not a wall clock: a loaded runner took 668 ms to get
    // the headers of a hold the judge had not yet ended (run 38309408964's verify-clocks).
    const judged: number[] = [];
    const response = await post(appFor(services, judgingAfter(root, "pass", 400, judged), 20), "wf-heartbeat");
    const judgedBeforeHeaders = judged.length;
    const text = await response.text();

    expect(response.status).toBe(200);
    expect(judgedBeforeHeaders).toBe(0);
    expect(judged).toHaveLength(1);
    expect(text).toMatch(/^ +\{/);
    expect(JSON.parse(text).outcome).toBe("pass");
});

// Cloudflare asks every origin for a compressed answer, and the daemon's compressor reads a JSON body whole; behind it a
// verdict held for minutes left no byte for the edge to see, which gave up with a 524 on every audit past ~100 s.
test("behind the daemon's compressor, with a caller that accepts gzip, headers still leave before the verdict", async () => {
    const root = tempRoot();
    const services = fakeServices(root);
    await services.workflows.save(gated("wf-compressed"), true);
    const judged: number[] = [];
    const app = new Hono()
        .use("*", compressResponses())
        .post("/workflows/:id/gate", createGateRoute(drivenBy(services, judgingAfter(root, "pass", 400, judged)), 20));

    const response = await app.request(`/workflows/wf-compressed/gate`, {
        method: "POST",
        body: "",
        headers: { authorization: `Bearer ${await token("wf-compressed")}`, "accept-encoding": "gzip, br" },
    });
    const judgedBeforeHeaders = judged.length;
    const text = await response.text();

    expect(judgedBeforeHeaders).toBe(0);
    expect(judged).toHaveLength(1);
    expect(response.headers.get("content-encoding")).toBeNull();
    expect(response.headers.get("cache-control")).toBe("no-store, no-transform");
    expect(text).toMatch(/^ +\{/);
    expect(JSON.parse(text).outcome).toBe("pass");
});

test("a caller that hangs up stops the run it started", async () => {
    const root = tempRoot();
    const services = fakeServices(root);
    await services.workflows.save(gated("wf-hangup"), true);

    const response = await post(appFor(services, judgingAfter(root, "pass", 5_000), 20), "wf-hangup");
    await response.body?.cancel();

    await waitFor(async () => expect((await services.workflowRuns.list())[0]?.state).toBe("stopped"), SETTLES);
});

test("a run that outlasts the deadline is stopped and answers blocked", async () => {
    const root = tempRoot();
    const services = fakeServices(root);
    await services.workflows.save(gated("wf-slow"), true);
    const finish = Promise.withResolvers<void>();
    let finished = false;
    const slow: TurnStarter["stream"] = async function* () {
        await finish.promise;
        finished = true;
        yield { kind: "done" } as AgentEvent;
    };
    try {
        const response = await post(appFor(services, slow), "wf-slow", `token=${await token("wf-slow")}&wait=0.05`);
        expect((await response.json()).outcome).toBe("blocked");
        expect(finished).toBe(false);
    } finally {
        finish.resolve();
    }
});

// The deadline runs up to three hours; the race used to leave its timer armed that long behind a run that settled in
// seconds. Counted by hand: every timer the wait arms is cleared by the time it answers.
test("the gate's wait clears its deadline timer the moment the run settles", async () => {
    const armed = jest.spyOn(globalThis, "setTimeout");
    const cleared = jest.spyOn(globalThis, "clearTimeout");
    try {
        expect(await settledWithin(Promise.resolve(), THREE_HOURS)).toBe(true);
        const deadline = armed.mock.calls.findIndex((args) => args[1] === THREE_HOURS);
        expect(deadline).toBeGreaterThanOrEqual(0);
        const timer: unknown = armed.mock.results[deadline]?.value;
        expect(cleared.mock.calls.some((args) => args[0] === timer)).toBe(true);
        expect(await settledWithin(new Promise(() => {}), 5)).toBe(false);
    } finally {
        armed.mockRestore();
        cleared.mockRestore();
    }
});

test("an oversized request sent chunked, with no length declared, is refused 413 before a run starts", async () => {
    const root = tempRoot();
    const services = fakeServices(root);
    await services.workflows.save(gated("chunked"), true);
    const app = appFor(services, judging(root, "ship"));
    const bytes = new TextEncoder().encode("x".repeat(PAYLOAD_MAX + 1));
    const body = new ReadableStream<Uint8Array>({
        start: (controller) => {
            for (let at = 0; at < bytes.length; at += 4096) {
                controller.enqueue(bytes.slice(at, at + 4096));
            }
            controller.close();
        },
    });
    // A stream body needs `duplex: "half"`, which this lib's RequestInit does not name, so it rides in from outside.
    const init: RequestInit = { method: "POST", headers: { authorization: `Bearer ${await token("chunked")}` }, body };
    const request = new Request("http://door/workflows/chunked/gate", { ...init, ...STREAMED });
    expect(request.headers.get("content-length")).toBeNull();
    const res = await app.request(request);
    expect(res.status).toBe(413);
    expect(await services.workflowRuns.list()).toEqual([]);
});
