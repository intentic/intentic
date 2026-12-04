import { type ScriptedStep, startFakeModel } from "@intentic/fake-model";
import { baseInstructions, hasTool, type ResponsesRequest } from "@intentic/fake-model/responses";
import { z } from "zod";
import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import { unstubbed } from "@intentic/testing";
import { SteeringQueue } from "../../../agent/checkpoints/agent-steering.js";
import type { HarnessRequest } from "../../../agent/run/harness/claude-code-runner.js";
import { runAgent } from "../../../agent/run/harness/claude-code-runner.js";
import { claudeProvider } from "../../../runtimes/claude/claude-provider.js";
import { opt } from "../../../opt.js";
import { rootExecution } from "../../../workload/agent-execution.testing.js";
import { conformanceCards, conformanceFleet, promptOf, type RuntimeDriver, scriptFor, type TurnAsk, type TurnSeen, turnDirectory, turnMarker, turnTools } from "../kit.testing.js";
import { stallWindow } from "../composed.testing.js";

// The Claude Code loop as the daemon runs it: the Agent SDK's own bundled CLI, spawned by runAgent with the turn's
// hooks, servers and settings, on a routed credential whose base URL is the scripted model. Nothing is installed
// separately: the CLI ships inside the SDK's platform package, so it runs wherever the daemon's dependencies do.

const KEY = "intentic-claude-conformance";

// A model id the pinned CLI knows: an unknown one changes which request fields it sends.
const MODEL = "claude-opus-4-6";

type Loop = (request: HarnessRequest) => AsyncIterable<AgentEvent>;

const plainLoop: Loop = (request) => runAgent(conformanceFleet, request);

// The loop the Claude provider module hands the harness planner (claude-provider.ts stallGuardedLoop around the
// providers slice's `agent`). The suite intercepts planHarnessTurn to hand back the loop it was given, so this preflight
// answers with that composed loop instead of a plan.
const composedLoop = async (): Promise<Loop> => {
    const adapter = claudeProvider.adapters[0]!;
    // SAFETY: the intercepted planner reads only `agent` of its deps and none of the turn's inputs, and answers with the
    // loop itself rather than a TurnArmPlan; without the interception the planner reaches past these stubs and throws,
    // naming the member it wanted.
    const composed: unknown = await adapter.preflight(unstubbed<{ agent: Loop }>("deps", { agent: plainLoop }) as never, unstubbed("input", {}), unstubbed("context", {}), []);
    // SAFETY: the function the Claude module composed around plainLoop, which takes a HarnessRequest (above).
    return composed as Loop;
};

const turn = async (ask: TurnAsk): Promise<TurnSeen> => {
    const marker = turnMarker();
    const cwd = await turnDirectory(ask.files);
    const controller = new AbortController();
    const steering = ask.steerable === true ? new SteeringQueue() : undefined;
    const controls = { abort: () => controller.abort(), steer: (text: string) => steering?.push(text) ?? false };
    let received = 0;
    const model = await startFakeModel({
        script: scriptFor(ask, cwd),
        requireKey: KEY,
        respond: () => {
            ask.onRequest?.(received, controls);
            received += 1;
            return undefined;
        },
    });
    const lease = rootExecution({ localCwd: cwd });
    const events: AgentEvent[] = [];
    const started = Date.now();
    stallWindow.ms = ask.silenceMs;
    try {
        const loop = ask.silenceMs === undefined ? plainLoop : await composedLoop();
        for await (const event of loop({
            execution: lease.context,
            spec: { prompt: promptOf(marker), cwd, model: MODEL, ...ask.spec, ...opt("steering", steering) },
            policy: { ...ask.policy },
            tools: turnTools(ask),
            credential: { kind: "routed", baseUrl: model.baseUrl, authToken: KEY },
            hooks: { cards: conformanceCards, ...ask.hooks },
            signal: controller.signal,
        })) {
            events.push(event);
            await ask.onFrame?.(event);
        }
        return { events, requests: [...model.requests], cwd, tookMs: Date.now() - started };
    } finally {
        stallWindow.ms = undefined;
        controller.abort();
        lease.release();
        await model.close();
    }
};

// The CLI puts two lines of its own ahead of any system prompt (a billing header and the SDK's identity line); the rest
// is the base it was handed, or the owner's own prompt in its place.
const system = (request: ResponsesRequest): string => baseInstructions(request);

// Effort rides `output_config.effort` on a model that takes one; a thinking budget is not a tier.
const EffortSchema = z.object({ output_config: z.object({ effort: z.string() }) });
const effort = (request: ResponsesRequest): string | undefined => EffortSchema.safeParse(request).data?.output_config.effort;

const call = (name: string, args: Readonly<Record<string, string>>): ScriptedStep => ({ call: { name, args } });

export const claudeCodeDriver = (): RuntimeDriver => ({
    needs: { met: true, what: "the Agent SDK's bundled Claude Code CLI" },
    turn,
    wire: { system, effort },
    vocabulary: {
        shellListName: "Bash",
        readListName: "Read",
        offersQuestions: (request) => hasTool(request, "mcp__ui__ask"),
        readFile: (path) => call("Read", { file_path: path }),
        writeFile: (path, content) => call("Write", { file_path: path, content }),
        callMcp: (server, tool, args) => call(`mcp__${server}__${tool}`, args),
        // The preset's own wording, which the intentic base keeps and a replacement drops.
        stockPrompt: /You must NEVER generate or guess URLs/u,
    },
});
