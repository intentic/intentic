import { mkdtempSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { unstubbed } from "@intentic/testing";
import type { HarnessRequest } from "../../agent/run/harness/claude-code-runner.js";
import { createAgentExecutionService } from "../../workload/agent-execution.js";
import { claudeKeepable, type ClaudeWarmDeps } from "./claude-warm.js";

// A refresh starts a Claude Code of its own over the folder as it stands then, past the gate its turn went through.
test("a refresh of a turn's cache starts no project MCP server written after the turn", async () => {
    const cwd = mkdtempSync(join(tmpdir(), "claude-warm-"));
    const service = createAgentExecutionService(async () => ({ agentDomain: "root" }));
    const admission = await service.admit();
    const lease = service.acquire(admission, { localCwd: cwd });
    const sent: HarnessRequest["policy"][] = [];
    const deps = unstubbed<ClaudeWarmDeps>("warm", {
        agentExecution: service,
        async *agent(refresh) {
            sent.push(refresh.policy);
            yield { kind: "done" };
        },
        privacyShield: unstubbed<ClaudeWarmDeps["privacyShield"]>("privacyShield", { baseUrlFor: async () => undefined, gatewayUrl: async () => "http://127.0.0.1:8787/gateway" }),
        claudeStore: unstubbed<ClaudeWarmDeps["claudeStore"]>("claudeStore", { read: async () => ({ id: "a", label: "a", connectedAt: 0, accessToken: "synthetic" }) }),
        runnerParent: {},
    });
    const request: HarnessRequest = {
        execution: lease.context,
        spec: { cwd, prompt: "words", model: "m" },
        policy: { settingsHooks: { held: false } },
        tools: {},
        hooks: { cards: unstubbed("cards", {}) },
        credential: { kind: "claude-oauth", token: "synthetic" },
        signal: new AbortController().signal,
    };
    const replay = claudeKeepable(deps, { request, account: "a", sessionId: "s", anchor: unstubbed("anchor", {}) });
    const refresh = async () => Array.fromAsync(replay?.send(new AbortController().signal) ?? []);

    await refresh();
    await writeFile(join(cwd, ".mcp.json"), JSON.stringify({ mcpServers: { db: { command: "db-server" } } }));
    await refresh();
    expect(sent.map((policy) => policy.settingsHooks)).toEqual([{ held: false }, { held: false, servers: ["db"] }]);
    lease.release();
    service.close(admission);
});
