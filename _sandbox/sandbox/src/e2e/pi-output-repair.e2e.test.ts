import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type FakeModel, type ScriptedStep, startFakeModel } from "@intentic/fake-model";
import type { ResponsesRequest } from "@intentic/fake-model/responses";
import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import { e2eTier } from "@intentic/testing/e2e";
import { parkedCards } from "../conversations/actor/parked-cards.js";
import { memoryFleet } from "../conversations/registry/agents-registry.testing.js";
import { onPath } from "../image/on-path.js";
import { createPiAgent } from "../runtimes/pi/pi-agent.js";
import { PI_CORE_TOOLS } from "../runtimes/pi/pi-endpoint-plan.js";
import { PI_ENDPOINT_PROVIDER, piEndpointFiles } from "../runtimes/pi/pi-endpoint.js";
import { piSpawner } from "../runtimes/pi/pi-rpc.js";
import { rootExecution } from "../workload/agent-execution.testing.js";

// The weak-model repairs (runtimes/pi/pi-output.ts) in the real `pi`, on a lean endpoint turn against a scripted server
// that fails the way local models fail: a misspelt tool, a call written as text, an empty reply, an announcement with no
// call, leaked reasoning, the same failing call over and over, a tool that does not exist, a reply that loops. Each turn
// has to end where the repair takes it, and the turn's usage frame has to say which repair fired.

const tier = e2eTier("pi output repair", { enabledBy: "INTENTIC_E2E_PROVIDERS" });

const KEY = "intentic-pi-output-repair";
const MODEL_ID = "library/qwen3.5:9b";

const cards = parkedCards(memoryFleet().conversations);

let model: FakeModel | undefined;

const WRITE: ScriptedStep = { call: { name: "write", args: { path: "out.txt", content: "from pi" } } };

// How many tool results the request carries back to the model.
const resultsIn = (request: ResponsesRequest): number => JSON.stringify(request).split('"role":"tool"').length - 1;

// One step per request, by the scenario its prompt names and what the request already holds.
const answer = (request: ResponsesRequest): ScriptedStep | undefined => {
    const asked = JSON.stringify(request);
    const results = resultsIn(request);
    if (asked.includes("MARKER-NAME")) {
        return results === 0 ? { call: { name: "Write", args: { path: "out.txt", content: "fixed name" } } } : { text: "written" };
    }
    if (asked.includes("MARKER-TEXT")) {
        return results === 0 ? { text: 'Writing it.\n<tool_call>{"name": "write", "arguments": {"path": "out.txt", "content": "from text"}}</tool_call>' } : { text: "written" };
    }
    if (asked.includes("MARKER-EMPTY")) {
        return results === 0 ? WRITE : asked.includes("Answer the person now") ? { text: "all done" } : { text: "" };
    }
    if (asked.includes("MARKER-STALL")) {
        return results > 0 ? { text: "written" } : asked.includes("Continue now: call the tool.") ? WRITE : { text: "I'll now write out.txt." };
    }
    if (asked.includes("MARKER-THINK")) {
        return { text: "<think>secret musing</think>\n\nThe answer is 42" };
    }
    if (asked.includes("MARKER-LOOP")) {
        return { call: { name: "read", args: { path: "missing.txt" } } };
    }
    if (asked.includes("MARKER-UNKNOWN")) {
        return { call: { name: "search_files", args: { pattern: "parseInvoice" } } };
    }
    return asked.includes("MARKER-RUNAWAY") ? { text: "Checking the file once more to be sure it is right.\n".repeat(300) } : undefined;
};

const runTurn = async (marker: string): Promise<{ readonly events: readonly AgentEvent[]; readonly requests: readonly ResponsesRequest[]; readonly cwd: string }> => {
    const cwd = await mkdtemp(join(tmpdir(), "pi-output-repair-"));
    const agentDir = piEndpointFiles({
        config: { baseUrl: model!.baseUrl, protocol: "openai", apiKey: KEY },
        row: { id: MODEL_ID, label: "Qwen 3.5 9B", contextWindow: 32_768 },
        server: { kind: "ollama" },
        profile: "lean",
        timeouts: "local",
    });
    const controller = new AbortController();
    const lease = rootExecution({ localCwd: cwd });
    const events: AgentEvent[] = [];
    const before = model!.requests.length;
    try {
        for await (const event of createPiAgent(piSpawner(join(cwd, ".pi-sessions")))(
            { command: "pi" },
            {
                execution: lease.context,
                spec: { prompt: `${marker}: do the thing`, cwd, systemPrompt: "You are a terse agent.", conversationId: marker, timeouts: "local" },
                policy: {},
                tools: {},
                credential: { kind: "container" },
                hooks: { cards },
                signal: controller.signal,
            },
            { outputRepair: "full", endpoint: { agentDir, model: { provider: PI_ENDPOINT_PROVIDER, id: MODEL_ID }, tools: PI_CORE_TOOLS } },
        )) {
            events.push(event);
        }
    } finally {
        controller.abort();
        lease.release();
    }
    return { events, requests: model!.requests.slice(before).filter((request) => JSON.stringify(request).includes(marker)), cwd };
};

const repairsIn = (events: readonly AgentEvent[]) => events.flatMap((event) => (event.kind === "usage" ? [event.outputRepairs] : []))[0];
const proseIn = (events: readonly AgentEvent[]): string => events.flatMap((event) => (event.kind === "delta" ? [event.text] : [])).join("");
const thinkingIn = (events: readonly AgentEvent[]): string => events.flatMap((event) => (event.kind === "thinking" ? [event.text] : [])).join("");
const noticesIn = (events: readonly AgentEvent[]): readonly string[] => events.flatMap((event) => (event.kind === "agent_notice" ? [event.text] : []));
const errorsIn = (events: readonly AgentEvent[]): readonly string[] => events.flatMap((event) => (event.kind === "error" ? [event.message] : []));

describe.skipIf(!tier.runs)(tier.title, () => {
    beforeAll(async () => {
        if (!(await onPath("pi"))) {
            throw new Error("the pi output repair tier was asked for but no pi binary is on PATH: install the pi pack (image-packs/pi.Dockerfile), or unset INTENTIC_E2E_PROVIDERS");
        }
        model = await startFakeModel({ requireKey: KEY, respond: answer });
    });

    afterAll(async () => {
        await model?.close();
    });

    test("a misspelt tool runs under its real name", async () => {
        const { events, cwd } = await runTurn("MARKER-NAME");
        expect(errorsIn(events)).toEqual([]);
        expect(await readFile(join(cwd, "out.txt"), "utf8")).toBe("fixed name");
        expect(repairsIn(events)).toEqual({ toolNameFixed: 1 });
    });

    test("a tool call written as text runs as a real call", async () => {
        const { events, cwd } = await runTurn("MARKER-TEXT");
        expect(errorsIn(events)).toEqual([]);
        expect(await readFile(join(cwd, "out.txt"), "utf8")).toBe("from text");
        expect(proseIn(events)).toContain("written");
        expect(repairsIn(events)).toEqual({ textCallPromoted: 1 });
    });

    test("an empty reply after a tool is nudged into an answer", async () => {
        const { events } = await runTurn("MARKER-EMPTY");
        expect(proseIn(events)).toContain("all done");
        expect(repairsIn(events)).toEqual({ emptyNudged: 1 });
    });

    test("a reply that only announces the call is nudged into making it", async () => {
        const { events, cwd } = await runTurn("MARKER-STALL");
        expect(await readFile(join(cwd, "out.txt"), "utf8")).toBe("from pi");
        expect(repairsIn(events)).toEqual({ continueNudged: 1 });
    });

    test("leaked reasoning is shown as thinking, not as the answer", async () => {
        const { events } = await runTurn("MARKER-THINK");
        expect(proseIn(events)).toBe("The answer is 42");
        expect(thinkingIn(events)).toContain("secret musing");
        expect(repairsIn(events)).toEqual({ thinkStripped: 1 });
    });

    test("the same failing call is noted from its third time and stopped at its sixth", async () => {
        const { events, requests } = await runTurn("MARKER-LOOP");
        expect(requests).toHaveLength(6);
        expect(JSON.stringify(requests[3])).toContain("Stop repeating this call");
        expect(noticesIn(events).some((text) => text.startsWith("Stopped: the model kept repeating a call"))).toBe(true);
        expect(repairsIn(events)).toEqual({ repeatNoted: 3, repeatStop: 1 });
    });

    test("a tool that does not exist is answered with the real ones, and the third call ends the turn", async () => {
        const { events, requests } = await runTurn("MARKER-UNKNOWN");
        expect(requests).toHaveLength(3);
        expect(JSON.stringify(requests[1])).toContain('There is no tool \\"search_files\\". Did you mean \\"bash\\"?');
        expect(noticesIn(events).some((text) => text.startsWith("Stopped: the model called tools that do not exist 3 times"))).toBe(true);
        expect(repairsIn(events)).toMatchObject({ toolNameUnknown: 3, toolNameStop: 1 });
    });

    test("a reply that loops on itself is cut off", async () => {
        const { events } = await runTurn("MARKER-RUNAWAY");
        expect(noticesIn(events)).toContain("Repetitive output stopped: the model kept writing the same text, so its reply was cut off.");
        expect(repairsIn(events)).toEqual({ repetitionCut: 1 });
    });
});
