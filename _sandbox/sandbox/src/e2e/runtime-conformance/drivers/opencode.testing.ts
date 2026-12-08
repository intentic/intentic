import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { type FakeModel, type ScriptedStep, startFakeModel } from "@intentic/fake-model";
import type { ResponsesRequest } from "@intentic/fake-model/responses";
import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import { OPENCODE_GEMINI_PROVIDER } from "@intentic/sandbox-contract/models/provider-specs";
import { z } from "zod";
import { SteeringQueue } from "../../../agent/checkpoints/agent-steering.js";
import { opt } from "../../../opt.js";
import { DEFAULT_TURN_TIMEOUTS } from "../../../runtimes/decorators/turn-watchdog.js";
import { createOpenCodeAgent, createOpenCodeRunner } from "../../../runtimes/opencode/opencode-agent.js";
import { openCodeMounts } from "../../../runtimes/opencode/opencode-mcp.js";
import { createOpenCodeService, type OpenCodeService } from "../../../runtimes/opencode/opencode.js";
import { rootExecution } from "../../../workload/agent-execution.testing.js";
import { conformanceCards, promptOf, type RuntimeDriver, scriptFor, type TurnAsk, type TurnControls, type TurnSeen, turnMarker, turnTools } from "../kit.testing.js";

// OpenCode as the Gemini arm runs it (composition.ts: createOpenCodeAgent over createOpenCodeRunner on the shared
// `opencode serve`): the real server from PATH (image-packs/opencode.Dockerfile's pin), booted once for every turn, with
// the Gemini provider pointed at the scripted model. One model serves every turn, so each turn's requests are told apart
// by the marker its prompt carries, and its script is consumed per turn.

const MODEL_ID = "conformance-model";
const KEY = "intentic-opencode-conformance";
// Every turn's conversation, so the MCP tool names the vocabulary scripts are the ones the turn mounts.
const CONVERSATION = "opencode-conformance";

// One turn's share of the model: its script, how many of its requests were answered, and who to tell of each.
interface Booked {
    readonly script: readonly ScriptedStep[];
    answered: number;
    readonly onRequest?: TurnAsk["onRequest"];
    readonly controls: TurnControls;
}

let service: OpenCodeService | undefined;
let model: FakeModel | undefined;
let workspace = "";
const booked = new Map<string, Booked>();

const start = async (): Promise<void> => {
    workspace = await mkdtemp(join(tmpdir(), "opencode-conformance-"));
    model = await startFakeModel({
        requireKey: KEY,
        respond: (request) => {
            const asked = JSON.stringify(request);
            const turn = [...booked.entries()].find(([marker]) => asked.includes(marker))?.[1];
            if (turn === undefined) {
                return undefined;
            }
            const index = turn.answered;
            turn.answered += 1;
            turn.onRequest?.(index, turn.controls);
            return turn.script[Math.min(index, turn.script.length - 1)] ?? { text: "ok" };
        },
    });
    service = createOpenCodeService(join(workspace, "xdg"), {
        // Text only, and the three tiers the effort scenario names, as the translator publishes a thinking model.
        gemini: { baseUrl: model.baseUrl, token: KEY, models: async () => [{ id: MODEL_ID, inputModalities: ["text"], efforts: ["low", "medium", "high"] }] },
        workspaceRoot: workspace,
        // OpenCode's shell runs through the daemon's script, as composition.ts wires it: the secret references, the masking
        // and the terminal pane all live there (runtimes/opencode/shell/opencode-shell.ts).
        shellDir: join(workspace, "opencode-shell"),
    });
    // Booted here, so a server that cannot start fails as setup rather than as whichever scenario ran first.
    await service.client();
};

const stop = async (): Promise<void> => {
    await service?.stop();
    await model?.close();
};

const turn = async (ask: TurnAsk): Promise<TurnSeen> => {
    if (service === undefined || model === undefined) {
        throw new Error("the OpenCode driver was asked for a turn before it started");
    }
    const marker = turnMarker();
    // The server's workspace is every turn's directory, the way the daemon's shared server serves one root.
    for (const [path, content] of Object.entries(ask.files ?? {})) {
        await mkdir(dirname(join(workspace, path)), { recursive: true });
        await writeFile(join(workspace, path), content);
    }
    const controller = new AbortController();
    const steering = ask.steerable === true ? new SteeringQueue() : undefined;
    const controls = { abort: () => controller.abort(), steer: (text: string) => steering?.push(text) ?? false };
    booked.set(marker, { script: scriptFor(ask, workspace), answered: 0, ...opt("onRequest", ask.onRequest), controls });
    const timeouts = ask.silenceMs === undefined ? DEFAULT_TURN_TIMEOUTS : { ...DEFAULT_TURN_TIMEOUTS, inactivityMs: ask.silenceMs };
    const agent = createOpenCodeAgent(createOpenCodeRunner(service, timeouts), OPENCODE_GEMINI_PROVIDER);
    const lease = rootExecution({ localCwd: workspace });
    const events: AgentEvent[] = [];
    const before = model.requests.length;
    const started = Date.now();
    try {
        for await (const event of agent({
            execution: lease.context,
            spec: { prompt: promptOf(marker), cwd: workspace, model: MODEL_ID, conversationId: CONVERSATION, ...ask.spec, ...opt("steering", steering) },
            policy: { ...ask.policy },
            tools: turnTools(ask),
            credential: { kind: "container" },
            hooks: { cards: conformanceCards, ...ask.hooks },
            signal: controller.signal,
        })) {
            events.push(event);
            await ask.onFrame?.(event);
        }
    } finally {
        controller.abort();
        lease.release();
        booked.delete(marker);
    }
    const mine = model.requests.slice(before).filter((request) => JSON.stringify(request).includes(marker));
    return { events, requests: mine, cwd: workspace, tookMs: Date.now() - started };
};

// A chat body's tools are `{ type: "function", function: { name } }`, which the Responses readers do not read.
const ChatToolsSchema = z.object({ tools: z.array(z.object({ function: z.object({ name: z.string() }) })) });
const chatTools = (request: ResponsesRequest): readonly string[] => ChatToolsSchema.safeParse(request).data?.tools.map((tool) => tool.function.name) ?? [];

// The system role's messages, as fake-model recorded them from the chat body.
const SystemSchema = z.object({ input: z.array(z.object({ role: z.string().optional(), content: z.array(z.object({ text: z.string() })).optional() })) });
const system = (request: ResponsesRequest): string =>
    (SystemSchema.safeParse(request).data?.input ?? [])
        .filter((item) => item.role === "system")
        .flatMap((item) => (item.content ?? []).map((part) => part.text))
        .join("\n");

const EffortSchema = z.object({ reasoning_effort: z.string() });

const call = (name: string, args: Readonly<Record<string, string>>): ScriptedStep => ({ call: { name, args } });

export const openCodeDriver = (): RuntimeDriver => ({
    needs: { met: Bun.which("opencode") !== null, what: "the opencode CLI on PATH (image-packs/opencode.Dockerfile)" },
    start,
    stop,
    turn,
    wire: { system, effort: (request) => EffortSchema.safeParse(request).data?.reasoning_effort },
    vocabulary: {
        // OpenCode retries a 429 on its own growing backoff unless the provider names a wait it will not sit out: 80s
        // idle, past the 300s budget on a loaded CI host (run 48166790462), whose stuck server failed every scenario
        // after it. A `retry-after` hours out ends the turn at once.
        spentWindowHeaders: (resetSeconds) => ({ "retry-after": String(resetSeconds) }),
        // The tool list is read in the Claude loop's names and mapped onto OpenCode's actions (opencode-allowlist.ts).
        shellListName: "Bash",
        readListName: "Read",
        offersQuestions: (request) => chatTools(request).includes("question"),
        // OpenCode 2's file tools name their file `path` (`filePath` before it).
        readFile: (path) => call("read", { path }),
        writeFile: (path, content) => call("write", { path, content }),
        callMcp: (server, tool, args) => call(`${openCodeMounts(CONVERSATION, []).prefix}${server}_${tool}`, args),
        // OpenCode 2's base prompt; `You are opencode` before it.
        stockPrompt: /You are (opencode|an AI agent running in OpenCode)/iu,
    },
});
