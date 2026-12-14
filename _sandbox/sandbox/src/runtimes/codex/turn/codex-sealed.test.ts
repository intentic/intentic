import { WORKSPACE_ROOT } from "@intentic/constants";
import { unstubbed } from "@intentic/testing";
import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import type { AgentRequest, CodexCredential } from "../../../agent/providers/agent-request.js";
import type { TurnContext } from "../../../agent/providers/adapter.js";
import { memoryFleet } from "../../../conversations/registry/agents-registry.testing.js";
import { parkedCards } from "../../../conversations/actor/parked-cards.js";
import { fakeCodexRunner } from "../codex-app-server.testing.js";
import { createCodexAgent } from "../codex-agent.js";
import { sealedConfig } from "./codex-sealed.js";
import { type CodexPlanDeps, planCodexTurn } from "../codex-provider.js";

// A sealed request on Codex's own loop (agent-request.ts `policy.sealed`): a helper's one prompt, or a picture the
// `images` tool asks for. Nothing is mounted for it, every tool of Codex's own is off but, for a picture, the one that
// draws, and its thread is read-only, never asking, and saved nowhere.

const cards = parkedCards(memoryFleet().conversations);

const sealedRequest = (drawing: boolean, attachments: readonly string[] = []): AgentRequest<CodexCredential> => ({
    execution: unstubbed("execution", {}),
    spec: { prompt: "Make exactly one image: a red fox in snow.", cwd: WORKSPACE_ROOT, model: "gpt-5.5", systemPromptMode: "custom", systemPrompt: "Answer.", attachments: [...attachments] },
    policy: drawing ? { sealed: true, drawing: true } : { sealed: true },
    tools: {},
    credential: { kind: "container" },
    hooks: { cards },
    signal: new AbortController().signal,
});

const drain = async (events: AsyncGenerator<AgentEvent>): Promise<readonly AgentEvent[]> => {
    const seen: AgentEvent[] = [];
    for await (const event of events) {
        seen.push(event);
    }
    return seen;
};

test("a sealed picture request keeps only Codex's picture tool, on a read-only thread saved nowhere, its references as images", async () => {
    const { runner, calls } = fakeCodexRunner([{ type: "turn.completed" }]);
    await drain(createCodexAgent({ codexHome: "/home", runner })(sealedRequest(true, [`${WORKSPACE_ROOT}/art/sketch.png`, `${WORKSPACE_ROOT}/notes.md`])));

    const [turn] = calls;
    expect(turn?.config).toMatchObject({ ...sealedConfig(true), "features.image_generation": true, web_search: "disabled", "features.shell_tool": false });
    // No question tool and no MCP server: nothing for the model to call but the picture tool.
    expect(Object.keys(turn?.config ?? {}).filter((key) => key.startsWith("mcp_servers") || key.startsWith("features.code_mode"))).toEqual([]);
    expect(turn?.config?.["tools.experimental_request_user_input.enabled"]).toBe(false);
    expect(turn?.options).toMatchObject({ sandboxMode: "read-only", approvalPolicy: "never", ephemeral: true, model: "gpt-5.5" });
    expect(turn?.images).toEqual([`${WORKSPACE_ROOT}/art/sketch.png`]);
    expect(turn?.instructions).toEqual({ base: "Answer." });
});

test("a sealed one-line request has every tool off, the picture one too", async () => {
    const { runner, calls } = fakeCodexRunner([{ type: "turn.completed" }]);
    await drain(createCodexAgent({ codexHome: "/home", runner })(sealedRequest(false)));
    expect(calls[0]?.config?.["features.image_generation"]).toBe(false);
    expect(calls[0]?.options).toMatchObject({ sandboxMode: "read-only", approvalPolicy: "never", ephemeral: true });
    // Nor is it told where pictures are filed (codex-instructions.ts IMAGEGEN_NOTE): it can make none.
    expect(calls[0]?.instructions).toEqual({ base: "Answer." });
});

test("a turn carrying no tool list leaves Codex's picture tool to its own default, which is on, and keeps its thread", async () => {
    const { runner, calls } = fakeCodexRunner([{ type: "turn.completed" }]);
    const turn: AgentRequest<CodexCredential> = { ...sealedRequest(false), policy: {} };
    await drain(createCodexAgent({ codexHome: "/home", runner })(turn));
    expect(Object.keys(calls[0]?.config ?? {})).not.toContain("features.image_generation");
    expect(calls[0]?.options.ephemeral).toBeUndefined();
});

// The arm's side: planned on the route a turn takes, with no mount leased and the references carried as attachments.
test("the arm plans a sealed request with nothing mounted", async () => {
    let leased = false;
    const services = unstubbed<CodexPlanDeps>("codex deps", {
        config: unstubbed<CodexPlanDeps["config"]>("config", { translator: unstubbed<CodexPlanDeps["config"]["translator"]>("translator", { url: "" }), openaiApiKey: "sk-test" }),
        privacyShield: unstubbed<CodexPlanDeps["privacyShield"]>("privacyShield", { refusal: async () => undefined }),
        codexModels: unstubbed<CodexPlanDeps["codexModels"]>("codexModels", { models: async () => ({ models: [{ id: "gpt-5.5", label: "GPT-5.5" }], default: "gpt-5.5" }) }),
        async *codexAgent () {
            yield { kind: "done" };
        },
        turnMounts: unstubbed<CodexPlanDeps["turnMounts"]>("turnMounts", {
            lease: () => {
                leased = true;
                throw new Error("a sealed request leases no mount");
            },
        }),
    });
    const context: TurnContext = {
        base: { ...sealedRequest(true), spec: { prompt: "draw", cwd: WORKSPACE_ROOT, systemPromptMode: "custom", systemPrompt: "Answer." } },
        attachmentPaths: [`${WORKSPACE_ROOT}/art/sketch.png`],
        localCwd: WORKSPACE_ROOT,
        effectiveCwd: WORKSPACE_ROOT,
        cliEnv: {},
        steering: undefined,
    };
    const plan = await planCodexTurn(services, { prompt: "draw", agent: "codex", harness: "codex" }, context, []);
    if (!plan.ok) {
        throw new Error(plan.message);
    }
    expect(leased).toBe(false);
    expect(plan.request.tools).toEqual({});
    expect(plan.request.spec.model).toBe("gpt-5.5");
    expect(plan.request.spec.attachments).toEqual([`${WORKSPACE_ROOT}/art/sketch.png`]);
    expect(plan.request.policy).toEqual({ sealed: true, drawing: true });
});
