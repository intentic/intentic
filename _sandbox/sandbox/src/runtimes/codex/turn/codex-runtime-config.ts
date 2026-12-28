import type { AgentRequest, CodexCredential, TurnTools } from "../../../agent/providers/agent-request.js";
import { GATE_SERVER } from "../../daemon-tools/policy-gate-server.js";
import type { JsonValue } from "../codex-app-server.js";
import { PROJECT_DOC_CONFIG } from "../codex-instructions.js";
import { modelCatalogConfig } from "../startup/codex-model-row.js";
import { sealedConfig } from "./codex-sealed.js";

// Projects the turn's MCP servers into Codex's per-thread config: every remote mount (the daemon's MCP door's browsers,
// machines and extension tools, and the mcp-kind cards) as a Streamable HTTP server, the one list every runtime reads.
//
// A server whose calls may run long (one with a bound of its own: a card waiting on a person, a wait on a child, a
// browser page) is offered to the model directly, never from inside code mode's `exec` script. Codex 0.166 runs a model's
// MCP calls from an `exec` cell that hands control back after 30 s ("Script running with cell ID …") while the call runs
// on, and the model reads that as leave to go on: on 2026-11-02 a question card's answer, given 34 minutes later, reached
// nothing, and the agent had decided the opposite rule itself 62 s after asking (lively-cedar-3nsa). Offered directly,
// the call is the model's function call and `tool_timeout_sec` bounds it: checked against 0.166.0 with a 75 s call,
// answered whole. OpenCode's mounts turn its code mode off for the same reason (opencode-mcp.ts). The gate's tools are
// hooks' to call, not the model's, and stay as they are. So does a server the owner connected (AgentTool.connected): its bound
// is there so that a slow call is not cut, and says nothing of how long its calls run. Its tools have always been offered
// inside code mode, the 30 s hand-back included; every schema of every connected server on the model's own list has a
// price nobody has measured.
const CODE_MODE_SURFACE = "code_mode";
const codexMcpConfig = (tools: Pick<TurnTools, "remote">): Record<string, JsonValue> => {
    const config: Record<string, JsonValue> = {};
    for (const tool of tools.remote ?? []) {
        const direct = tool.timeoutMs !== undefined && tool.connected !== true && tool.name !== GATE_SERVER;
        config[`mcp_servers.${tool.name}`] = {
            url: tool.url,
            ...(tool.token === undefined ? {} : { http_headers: { Authorization: `Bearer ${tool.token}` } }),
            ...(tool.timeoutMs === undefined ? {} : { tool_timeout_sec: Math.ceil(tool.timeoutMs / 1_000) }),
            ...(direct ? { omit_tools_from: [CODE_MODE_SURFACE] } : {}),
        };
    }
    return config;
};

// Codex registers this tool whenever the config table is absent, so it's set explicitly every turn: on for every turn,
// the adapter answering the resulting card. An unattended turn's question waits for the owner like any other card.
// From 0.177 a code-mode model (gpt-5.5, gpt-5.6-sol) gets the tool only as a deferred nested call inside `exec`, left
// out of what the model is shown, so it never learns it can ask; listing its `message_user` namespace as direct-only
// puts it back on the model's own tool list.
const QUESTION_TOOL_CONFIG = {
    "tools.experimental_request_user_input.enabled": true,
    "features.code_mode.direct_only_tool_namespaces": ["message_user"],
} as const satisfies Readonly<Record<string, JsonValue>>;

// 0.177 made omit_skill_descriptions stable and on: the skills list reaches the model as bare names, so a workspace
// skill's description (what tells the model when to load it) never does. Kept off.
const SKILL_CATALOG_CONFIG = { "features.omit_skill_descriptions": false } as const satisfies Readonly<Record<string, JsonValue>>;

// What the run's threads are configured with besides the provider block: the question tool, Codex's own AGENTS.md
// loader switched off, and the turn's MCP servers; a sealed request has none of them, its own tools off but, for a
// picture, the one that draws (codex-sealed.ts). Either way, what a hosted model takes (startup/codex-model-row.ts).
export const runtimeConfigOf = async (codexHome: string, request: AgentRequest<CodexCredential>): Promise<Record<string, JsonValue>> => ({
    ...PROJECT_DOC_CONFIG,
    ...(request.policy.sealed === true
        ? sealedConfig(request.policy.drawing === true)
        : { ...QUESTION_TOOL_CONFIG, ...SKILL_CATALOG_CONFIG, ...codexMcpConfig(request.tools) }),
    ...(await modelCatalogConfig(codexHome, request.credential, request.spec.model)),
});
