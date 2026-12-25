import { WORKSPACE_ROOT } from "@intentic/constants";
import { unstubbed } from "@intentic/testing";
import type { AgentRequest, CodexCredential } from "../../../agent/providers/agent-request.js";
import { memoryFleet } from "../../../conversations/registry/agents-registry.testing.js";
import { parkedCards } from "../../../conversations/actor/parked-cards.js";
import { fakeCodexRunner } from "../codex-app-server.testing.js";
import type { CodexTurn } from "../codex-app-server.js";
import { createCodexAgent } from "../codex-agent.js";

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

const sentFor = async (request: AgentRequest<CodexCredential>): Promise<CodexTurn> => {
    const { runner, calls } = fakeCodexRunner([{ type: "turn.completed" }]);
    await Array.fromAsync(createCodexAgent({ codexHome: "/home", runner })(request));
    return calls[0]!;
};
const SEALED_THREAD = { sandboxMode: "read-only", approvalPolicy: "never", ephemeral: true, model: "gpt-5.5" };

test("a sealed picture request keeps only Codex's picture tool, on a read-only thread saved nowhere, its references as images", async () => {
    const turn = await sentFor(sealedRequest(true, [`${WORKSPACE_ROOT}/art/sketch.png`, `${WORKSPACE_ROOT}/notes.md`]));
    expect(turn.config).toMatchObject({
        "features.image_generation": true,
        web_search: "disabled",
        "features.shell_tool": false,
        "tools.experimental_request_user_input.enabled": false,
    });
    // No MCP server either: nothing for the model to call but the picture tool.
    expect(Object.keys(turn.config ?? {}).filter((key) => key.startsWith("mcp_servers") || key.startsWith("features.code_mode"))).toEqual([]);
    expect(turn.options).toMatchObject(SEALED_THREAD);
    expect(turn.images).toEqual([`${WORKSPACE_ROOT}/art/sketch.png`]);
    expect(turn.instructions).toEqual({ base: "Answer." });
});

test("a sealed one-line request has the picture tool off too, and a turn that is not sealed keeps both it and its thread", async () => {
    const sealed = await sentFor(sealedRequest(false));
    expect(sealed.config?.["features.image_generation"]).toBe(false);
    expect(sealed.options).toMatchObject(SEALED_THREAD);
    // Nor is it told where pictures are filed (codex-instructions.ts IMAGEGEN_NOTE): it can make none.
    expect(sealed.instructions).toEqual({ base: "Answer." });

    const open = await sentFor({ ...sealedRequest(false), policy: {} });
    expect(open.config).not.toHaveProperty(["features.image_generation"]);
    expect(open.options.ephemeral).toBeUndefined();
});
