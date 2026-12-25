import type { AgentTurn } from "@intentic/sandbox-contract/schemas/agent";
import type { Workflow } from "@intentic/sandbox-contract/schemas/workflows";
import { unstubbed } from "@intentic/testing";
import { SETTLES, waitFor } from "@intentic/testing/bun";
import { Hono } from "hono";
import { memoryDoorTokens } from "../auth/tokens/door-tokens.testing.js";
import { PAYLOAD_MAX } from "../automations/fire/run-fire.js";
import type { Services } from "../composition.js";
import { guardrailsAt } from "../guardrails/guardrails.testing.js";
import { compressResponses } from "../http/compress-responses.js";
import { loopDaemon, tempRoot, writing } from "../loops/loop-daemon.testing.js";
import type { TurnStarter } from "../seams/turn-starter.js";
import { drivenBy } from "../seams/turn-starter.testing.js";
import { createGateRoute } from "./gate.routes.js";

// The gate end to end: a runner with no identity posts, waits, and is told whether to ship.

const REPOS = [{ repo: "root", base: "1111111111111111111111111111111111111111" }];

const gated = (over: Partial<Workflow> = {}): Workflow => ({
    id: "wf",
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

interface GateSetup {
    readonly workflow?: Workflow;
    readonly release?: string;
    readonly guardrails?: Parameters<typeof guardrailsAt>[0];
    // What the judge's turn waits for before it writes its verdict.
    readonly until?: Promise<void>;
}

const gate = async ({ workflow = gated(), release = "pass", guardrails, until }: GateSetup = {}) => {
    const root = tempRoot();
    const doorTokens = memoryDoorTokens();
    const services = loopDaemon(root, {
        doorTokens,
        guardrails: guardrailsAt(guardrails),
        config: unstubbed<Services["config"]>("config", { historyRoot: root }),
        agentWorktrees: unstubbed<Services["agentWorktrees"]>("agentWorktrees", { conversationDir: () => root, snapshot: async () => REPOS }),
    });
    await services.workflows.save(workflow, true);
    const token = await doorTokens.ensure("gate", workflow.id);
    const turns: AgentTurn[] = [];
    const judge = writing(root, () => ({ done: true, reason: `judged ${release}`, data: { release } }), turns);
    const judging: TurnStarter["stream"] = async function* judging(input, signal) {
        await until;
        yield* judge(input, signal);
    };
    const app = new Hono().use("*", compressResponses()).post("/workflows/:id/gate", createGateRoute(drivenBy(services, judging), 5));
    const post = async (init: RequestInit = {}, path = `/workflows/${workflow.id}/gate`): Promise<Response> =>
        app.request(path, { method: "POST", ...init, headers: { authorization: `Bearer ${token}`, "accept-encoding": "gzip, br", ...init.headers } });
    return { services, turns, token, post, runs: () => services.workflowRuns.list() };
};

test.each(["pass", "fail"])("a judgment of %s answers it over a 200, from the run the call's body was handed to", async (release) => {
    const { post, runs, turns } = await gate({ release });
    const response = await post({ body: "url=https://preview.example" });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ outcome: release, value: release, runId: (await runs())[0]?.runId });
    expect(turns[0]?.prompt).toContain("https://preview.example");
});

test("a wrong token, an unknown workflow and one with no gate are refused before a run starts", async () => {
    const { post, runs, token } = await gate();
    expect((await post({ headers: { authorization: "Bearer not-the-token" } })).status).toBe(401);
    expect((await post({ headers: { authorization: "" } }, "/workflows/wf/gate?token=not-the-token")).status).toBe(401);
    expect((await post({}, "/workflows/nothing/gate")).status).toBe(404);
    expect(await runs()).toEqual([]);
    // A webhook sender's way in: the credential rides the URL.
    expect((await post({ headers: { authorization: "" } }, `/workflows/wf/gate?token=${token}`)).status).toBe(200);

    const { gate: _gate, ...ungated } = gated();
    expect((await (await gate({ workflow: ungated })).post()).status).toBe(404);
});

test("a gate the owner's guardrails set to Never, by its own rule or for every kind of start, starts nothing", async () => {
    for (const guardrails of [{ items: { "work.starts:workflow": "never" } }, { useCases: { "work.starts": "never" } }] as const) {
        const { post, runs } = await gate({ guardrails });
        expect((await post()).status).toBe(403);
        expect(await runs()).toEqual([]);
    }
});

test("a gate past its daily ceiling refuses without starting a run", async () => {
    const { post, runs } = await gate({ workflow: gated({ gate: { step: "judge", field: "release", pass: ["pass"], dailyMax: 1 } }) });
    expect((await post()).status).toBe(200);
    expect((await post()).status).toBe(429);
    expect(await runs()).toHaveLength(1);
});

test("a gate pointed at a field nobody declares is refused at call time", async () => {
    const { post } = await gate({ workflow: gated({ gate: { step: "judge", field: "shipit", pass: ["pass"] } }) });
    const response = await post();
    expect(response.status).toBe(400);
    expect((await response.json()).error).toContain("shipit");
});

// Cloudflare asks every origin for a compressed answer, and the daemon's compressor reads a JSON body whole; behind it a
// verdict held for minutes left no byte for the edge to see, which gave up with a 524 on every audit past ~100 s.
test("headers and a heartbeat leave before the verdict, compressor or not, and the body still parses", async () => {
    const { promise: until, resolve: judge } = Promise.withResolvers<void>();
    const { post } = await gate({ until });
    // The verdict waits on this test, so an answer in hand at all left before it.
    const response = await post();
    expect(response.headers.get("content-encoding")).toBeNull();
    expect(response.headers.get("cache-control")).toBe("no-store, no-transform");
    const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader();
    let text = (await reader.read()).value ?? "";
    expect(text).toBe(" ");
    judge();
    for (let read = await reader.read(); !read.done; read = await reader.read()) {
        text += read.value;
    }
    expect(JSON.parse(text).outcome).toBe("pass");
});

test("a caller that hangs up stops the run it started, and one past its deadline is answered blocked", async () => {
    const { promise: until, resolve: judge } = Promise.withResolvers<void>();
    try {
        const left = await gate({ until });
        await (await left.post()).body?.cancel();
        const late = await gate({ until });
        expect((await (await late.post({}, "/workflows/wf/gate?wait=0.05")).json()).outcome).toBe("blocked");
        judge();
        await waitFor(async () => expect([...(await left.runs()), ...(await late.runs())].map((run) => run.state)).toEqual(["stopped", "stopped"]), SETTLES);
    } finally {
        judge();
    }
});

test("an oversized request sent chunked, with no length declared, is refused 413 before a run starts", async () => {
    const { post, runs } = await gate();
    const body = new ReadableStream<Uint8Array>({
        start: (controller) => {
            for (let sent = 0; sent <= PAYLOAD_MAX; sent += 4_096) {
                controller.enqueue(new Uint8Array(4_096).fill(120));
            }
            controller.close();
        },
    });
    // `duplex` is required of a stream body and unknown to this lib's RequestInit.
    const init: RequestInit & { duplex: "half" } = { body, duplex: "half" };
    expect((await post(init)).status).toBe(413);
    expect(await runs()).toEqual([]);
});
