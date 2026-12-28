import type { McpServerConfig, McpServerStatus } from "@anthropic-ai/claude-agent-sdk";
import { within } from "@intentic/base/async";
import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";

// AN MCP SERVER THAT NEVER ANSWERED, SAID IN THE CHAT. A turn starts a few seconds in whether or not every server has
// connected (pinned-env.ts MCP_START_ENV), so one that is down costs the turn its tools and nothing else said so. Asked as
// the turn ends rather than as it starts: a slow server that came in meanwhile was there to use.

// The CLI answers from what it holds; past this it is on its way out, and the turn's end does not wait on a notice.
const STATUS_WAIT_MS = 2_000;

// Still connecting, or given up on. A server that wants a sign-in has its own state, and its own place to say so.
const MISSING: ReadonlySet<McpServerStatus["status"]> = new Set(["pending", "failed"]);

export const missingServersNotice = async (
    session: { readonly mcpServerStatus?: () => Promise<readonly McpServerStatus[]> },
    servers: Readonly<Record<string, McpServerConfig>> | undefined,
): Promise<Extract<AgentEvent, { kind: "agent_notice" }> | undefined> => {
    // The turn's own mounts: not the servers in this process, nor any a settings file added.
    const mounted = new Set(Object.entries(servers ?? {}).flatMap(([name, config]) => (config.type === "http" ? [name] : [])));
    if (mounted.size === 0 || session.mcpServerStatus === undefined) {
        return undefined;
    }
    // a CLI already gone answers nothing, and the turn it ran is no different for it.
    const statuses = await within(
        session.mcpServerStatus().catch(() => []),
        STATUS_WAIT_MS,
        [],
    );
    const names = statuses.filter(({ name, status }) => mounted.has(name) && MISSING.has(status)).map(({ name }) => `"${name}"`);
    if (names.length === 0) {
        return undefined;
    }
    const text =
        names.length === 1
            ? `The MCP server ${names.join("")} did not connect, so this turn ran without its tools.`
            : `The MCP servers ${names.join(", ")} did not connect, so this turn ran without their tools.`;
    return { kind: "agent_notice", level: "warning", text };
};
