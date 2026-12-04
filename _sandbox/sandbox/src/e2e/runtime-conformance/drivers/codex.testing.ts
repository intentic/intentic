import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startFakeModel } from "@intentic/fake-model";
import { baseInstructions, developerMessages, hasTool, type ResponsesRequest } from "@intentic/fake-model/responses";
import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import { unstubbed } from "@intentic/testing";
import { z } from "zod";
import { SteeringQueue } from "../../../agent/checkpoints/agent-steering.js";
import type { AgentRequest, CodexCredential } from "../../../agent/providers/agent-request.js";
import type { Config } from "../../../env.config.js";
import { opt } from "../../../opt.js";
import { createCodexAgent } from "../../../runtimes/codex/codex-agent.js";
import { writeCodexConfig } from "../../../runtimes/codex/codex-config.js";
import { createCodexSlice } from "../../../runtimes/codex/codex-provider.js";
import { rootExecution } from "../../../workload/agent-execution.testing.js";
import { stallWindow } from "../composed.testing.js";
import { openDoor } from "../door.testing.js";
import { conformanceCards, promptOf, type RuntimeDriver, scriptFor, type TurnAsk, type TurnSeen, turnDirectory, turnMarker, turnTools } from "../kit.testing.js";

// Codex as planCodexTurn hands it a turn: the real `codex app-server` from PATH (image-packs/codex.Dockerfile's pin),
// spawned by the real adapter on a codex-endpoint credential whose base URL is the scripted model, with the daemon's MCP
// door mounted beside it, the policy gate among its servers, since that gate is where Codex keeps the tool list, the
// rulebook, secret references and the terminal rewrite (codex-hooks.ts).

const KEY = "intentic-codex-conformance";

// A model in the pinned CLI's own catalog (`codex debug models`), so the turn gets the tools a live one does: apply_patch
// as a freeform tool and the MCP servers' tools by namespace. An id outside it falls back to metadata offering no
// apply_patch at all (codex-wire.e2e.test.ts covers both surfaces).
const MODEL = "gpt-5.5";

type Loop = (request: AgentRequest<CodexCredential>) => AsyncIterable<AgentEvent>;

// A CODEX_HOME written as the daemon writes one; app-server refuses a home that does not exist.
const codexHome = async (): Promise<string> => {
    const home = join(await mkdtemp(join(tmpdir(), "codex-conformance-")), "codex");
    await writeCodexConfig(home, "");
    return home;
};

// The loop the Codex provider module composes (codex-provider.ts createCodexSlice: the stall guard around the adapter's
// agent), over a slice whose CODEX_HOME is this turn's own.
const composedLoop = async (): Promise<Loop> => {
    const home = await codexHome();
    return createCodexSlice({ config: unstubbed<Config>("config", {}), authRoot: join(home, "..") }).codexAgent;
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
    const tools = turnTools(ask);
    const door = await openDoor({ cwd, conversationId: marker, cards: conformanceCards, tools, signal: controller.signal });
    const lease = rootExecution({ localCwd: cwd });
    const events: AgentEvent[] = [];
    const started = Date.now();
    stallWindow.ms = ask.silenceMs;
    try {
        const loop: Loop = ask.silenceMs === undefined ? createCodexAgent({ codexHome: await codexHome() }) : await composedLoop();
        for await (const event of loop({
            execution: lease.context,
            spec: { prompt: promptOf(marker), cwd, model: MODEL, conversationId: marker, ...ask.spec, ...opt("steering", steering) },
            policy: { ...ask.policy },
            tools: { ...tools, remote: [...(ask.remote ?? []), ...door.tools] },
            credential: { kind: "codex-endpoint", baseUrl: model.baseUrl, authToken: KEY },
            hooks: { cards: conformanceCards, ...door.hooks, ...ask.hooks },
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
        await door.close();
        await model.close();
    }
};

const ReasoningSchema = z.object({ reasoning: z.object({ effort: z.string() }) });


export const codexDriver = (): RuntimeDriver => ({
    needs: { met: Bun.which("codex") !== null, what: "the codex CLI on PATH (image-packs/codex.Dockerfile)" },
    turn,
    wire: {
        // The base prompt on either surface (top-level `instructions`, or the first developer message), and the developer
        // message developerInstructions adds.
        system: (request: ResponsesRequest) => [baseInstructions(request), ...developerMessages(request)].join("\n\n"),
        effort: (request: ResponsesRequest) => ReasoningSchema.safeParse(request).data?.reasoning.effort,
    },
    vocabulary: {
        // The gate reads Codex's shell as Bash and a patch as Edit or Write (codex-hooks.ts codexListName).
        shellListName: "Bash",
        readListName: "Read",
        offersQuestions: (request) => hasTool(request, "request_user_input"),
        writeFile: (path, content) => ({ custom: { name: "apply_patch", input: ["*** Begin Patch", `*** Add File: ${path}`, `+${content}`, "*** End Patch"].join("\n") } }),
        // An MCP server's tools are offered under its namespace, and a call names it; the flat `mcp__server__tool` is refused
        // as an unsupported call.
        callMcp: (server, tool, args) => ({ call: { namespace: `mcp__${server}`, name: tool, args } }),
        stockPrompt: /You are (a coding agent|Codex)/u,
    },
});
