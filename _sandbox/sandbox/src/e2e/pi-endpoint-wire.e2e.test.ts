import { readFile,mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type FakeModel, type ScriptedStep, startFakeModel } from "@intentic/fake-model";
import type { ResponsesRequest } from "@intentic/fake-model/responses";
import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import { e2eTier } from "@intentic/testing/e2e";
import { z } from "zod";
import { parkedCards } from "../conversations/actor/parked-cards.js";
import { memoryFleet } from "../conversations/registry/agents-registry.testing.js";
import { onPath } from "../image/on-path.js";
import { opt } from "../opt.js";
import { createPiAgent } from "../runtimes/pi/pi-agent.js";
import { PI_CORE_TOOLS } from "../runtimes/pi/pi-endpoint-plan.js";
import { PI_ENDPOINT_PROVIDER, type PiEndpointTurn, piEndpointFiles } from "../runtimes/pi/pi-endpoint.js";
import { piSpawner } from "../runtimes/pi/pi-rpc.js";
import { rootExecution } from "../workload/agent-execution.testing.js";

// The real `pi` and the daemon's Pi loop on an endpoint turn, against a scripted OpenAI-compatible server: what a lean
// turn on a local model sends, straight from Pi, with no translator between. The config is the one pi-endpoint.ts
// renders; the launch the one pi-endpoint-plan.ts hands the loop.

const tier = e2eTier("pi endpoint wire", { enabledBy: "INTENTIC_E2E_PROVIDERS" });

const KEY = "intentic-pi-endpoint-wire";
// A model id as Ollama lists one, slash and colon included: it must reach the server whole.
const MODEL_ID = "library/qwen3.5:9b";
const SYSTEM = "PI-ENDPOINT-SENTINEL: you are a terse agent.";

const cards = parkedCards(memoryFleet().conversations);

let model: FakeModel | undefined;

const runTurn = async (
    marker: string,
    cwd: string,
    overrides?: { readonly turn?: Partial<PiEndpointTurn>; readonly effort?: string },
): Promise<{ readonly events: readonly AgentEvent[]; readonly requests: readonly ResponsesRequest[] }> => {
    const turn: PiEndpointTurn = {
        config: { baseUrl: model!.baseUrl, protocol: "openai", apiKey: KEY },
        row: { id: MODEL_ID, label: "Qwen 3.5 9B", contextWindow: 32_768 },
        server: { kind: "ollama" },
        profile: "lean",
        timeouts: "local",
        ...overrides?.turn,
    };
    const agentDir = piEndpointFiles(turn);
    const controller = new AbortController();
    const lease = rootExecution({ localCwd: cwd });
    const events: AgentEvent[] = [];
    const before = model!.requests.length;
    try {
        for await (const event of createPiAgent(piSpawner(join(cwd, ".pi-sessions")))(
            { command: "pi" },
            {
                execution: lease.context,
                spec: {
                    prompt: `${marker}: do the thing`,
                    cwd,
                    systemPrompt: SYSTEM,
                    conversationId: marker,
                    timeouts: "local",
                    ...opt("effort", overrides?.effort),
                },
                policy: {},
                tools: {},
                credential: { kind: "container" },
                hooks: { cards },
                signal: controller.signal,
            },
            { outputRepair: "full", endpoint: { agentDir, model: { provider: PI_ENDPOINT_PROVIDER, id: turn.row.id }, tools: PI_CORE_TOOLS } },
        )) {
            events.push(event);
        }
    } finally {
        controller.abort();
        lease.release();
    }
    return { events, requests: model!.requests.slice(before).filter((request) => JSON.stringify(request).includes(marker)) };
};

const ChatSchema = z.object({
    model: z.string(),
    max_tokens: z.number().optional(),
    tools: z.array(z.object({ function: z.object({ name: z.string() }) })).optional(),
    input: z.array(z.object({ role: z.string(), content: z.array(z.object({ text: z.string() })) })),
});

const proseIn = (events: readonly AgentEvent[]): string => events.flatMap((event) => (event.kind === "delta" ? [event.text] : [])).join("");
const errorsIn = (events: readonly AgentEvent[]): readonly string[] => events.flatMap((event) => (event.kind === "error" ? [event.message] : []));

// One step per request, read off what the request already holds: the call first, then prose once its result is back.
const answer = (request: ResponsesRequest): ScriptedStep | undefined => {
    const asked = JSON.stringify(request);
    if (asked.includes("MARKER-WRITE")) {
        return asked.includes("Successfully wrote") || asked.includes("toolResult") || asked.includes('"role":"tool"') ? { text: "written" } : { call: { name: "write", args: { path: "out.txt", content: "from pi" } } };
    }
    if (asked.includes("MARKER-ADAPTIVE")) {
        return { text: "adaptive ok" };
    }
    return asked.includes("MARKER-PLAIN") ? { text: "the answer is 42" } : undefined;
};

describe.skipIf(!tier.runs)(tier.title, () => {
    beforeAll(async () => {
        if (!(await onPath("pi"))) {
            throw new Error(
                "the pi endpoint tier was asked for but no pi binary is on PATH: install the pi pack (image-packs/pi.Dockerfile), or unset INTENTIC_E2E_PROVIDERS to stand the tier down deliberately",
            );
        }
        model = await startFakeModel({ requireKey: KEY, respond: answer });
    });

    afterAll(async () => {
        await model?.close();
    });

    test("a turn reaches the server as Pi's own chat request: the model id whole, the lean surface, the local flags", async () => {
        const cwd = await mkdtemp(join(tmpdir(), "pi-endpoint-wire-"));
        const { events, requests } = await runTurn("MARKER-PLAIN", cwd);
        expect(errorsIn(events)).toEqual([]);
        expect(proseIn(events)).toContain("the answer is 42");
        const [first] = requests;
        const sent = ChatSchema.parse(first);
        // Pi's own share of the opening request (its four tools, the question, the working directory) is about a thousand
        // tokens (3.8k characters on Pi 1.7.0); the rest is what the daemon sends, the lean prompt and its mounts.
        expect(JSON.stringify(first).length).toBeLessThan(6_000);
        expect(sent.model).toBe(MODEL_ID);
        expect(sent.input.find((message) => message.role === "system")?.content[0]?.text).toContain(SYSTEM);
        // The four built-ins and the question, nothing Pi would add by itself (no MCP servers on this turn).
        expect(sent.tools?.map((tool) => tool.function.name).toSorted()).toEqual(["ask_user", "bash", "edit", "read", "write"]);
        expect(sent.max_tokens).toBeGreaterThan(0);
        expect(first).not.toHaveProperty("store");
        expect(first).not.toHaveProperty("reasoning_effort");
        expect(first).not.toHaveProperty("max_completion_tokens");
    });

    test("a tool call the model makes runs in the turn's directory, and its result goes back to the model", async () => {
        const cwd = await mkdtemp(join(tmpdir(), "pi-endpoint-wire-"));
        const { events } = await runTurn("MARKER-WRITE", cwd);
        expect(errorsIn(events)).toEqual([]);
        expect(await readFile(join(cwd, "out.txt"), "utf8")).toBe("from pi");
        expect(proseIn(events)).toContain("written");
    });

    test("an Anthropic-protocol endpoint running Claude 5.6 sends adaptive thinking and output_config.effort, never thinking.type.enabled", async () => {
        const cwd = await mkdtemp(join(tmpdir(), "pi-endpoint-wire-"));
        const { events, requests } = await runTurn("MARKER-ADAPTIVE", cwd, {
            effort: "xhigh",
            turn: {
                config: { baseUrl: model!.baseUrl, protocol: "anthropic", apiKey: KEY },
                row: { id: "claude-opus-5-6", label: "Claude Opus 5.6" },
                server: { kind: "hosted" },
                profile: "standard",
                timeouts: undefined,
            },
        });
        expect(errorsIn(events)).toEqual([]);
        expect(proseIn(events)).toContain("adaptive ok");
        const [first] = requests;
        expect(first).toMatchObject({
            model: "claude-opus-5-6",
            thinking: { type: "adaptive" },
            output_config: { effort: "xhigh" },
        });
        expect(first).not.toHaveProperty("temperature");
    });
});
