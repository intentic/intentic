import { type AgentAdapter, attemptProbe, healthReady, healthUnavailable, healthUnknown } from "../../agent/providers/adapter.js";
import type { ContainerCredential } from "../../agent/providers/agent-request.js";
import type { Services } from "../../composition.js";
import { opt } from "../../opt.js";
import { commandListOf, publishedCommandOf } from "../../agent/providers/agent-commands.js";
import { assertAgentExecutionContext } from "../../workload/agent-execution.js";
import { doorServed, type DoorToolsDeps } from "../daemon-tools/door-tools.js";
import { acpHeld, sharesItsProcess } from "./acp-held.js";
import { acpLaunchOf } from "./acp-spawn.js";

// Any provider id outside the native ones is an installed `agent`-kind capability served over the Agent Client Protocol.
// Sited beside the runtime it serves, like the native providers, but a plain adapter, not a module: an ACP agent's
// catalog, credentials and packs are the capability system's business.

// What the ACP adapter reads: the installed manifest it finds the agent in, and the warm connection pool.
export type AcpAdapterDeps = DoorToolsDeps & Pick<Services, "acpAgent" | "acpConnections" | "capabilities">;

// Harness doesn't apply here, the agent is its own loop, and neither do the Claude-only request fields; the turn's MCP
// servers, browsers included, and the daemon's own reach the agent over http where it advertises http MCP, else through
// the daemon's stdio proxy (acp-mcp-proxy.ts). A sealed request has none, and the ACP loop refuses every call the agent
// asks about (acp-agent.ts).
export const planAcpTurn = doorServed<AcpAdapterDeps, ContainerCredential>(async (services, input, context, granted) => {
    const provider = input.agent;
    const capability = granted.find((entry) => entry.kind === "agent" && entry.id === provider);
    if (capability === undefined || capability.kind !== "agent") {
        return { ok: false, message: `Unknown agent provider "${provider}", add it as an Agent capability first.` };
    }
    const launch = acpLaunchOf(capability.config);
    // The model a spawn or a pin names, taken from the session's own model option (acp-agent.ts settleModel). The picker
    // offers an installed agent no list and sends an empty model, so a chat keeps the agent's own pick.
    const options = input.model === undefined || input.model === "" ? { ownersProgram: true as const } : { ownersProgram: true as const, model: input.model };
    return {
        ok: true,
        loop: (request) => services.acpAgent(provider, launch, request, options),
        request: {
            ...context.base,
            // A message opening with one of the agent's own commands is sent with that command first (acp-agent.ts).
            spec: { ...context.base.spec, ...opt("command", publishedCommandOf(commandListOf(provider, input.harness), context.base.spec.prompt)) },
            credential: { kind: "container" },
        },
        mounts: { warmSession: true },
        ...(await sharesItsProcess(services.acpConnections, { id: provider, launch, cwd: context.base.spec.cwd }, context)),
    };
});

export const ACP_ADAPTER: AgentAdapter<"acp", AcpAdapterDeps> = {
    runtime: "acp",
    // Serves helpers too (a commit subject, a title): the ACP loop reads `policy.sealed`.
    sealed: true,
    preflight: planAcpTurn,
    // Installed is runnable, since an ACP agent carries its own credentials; the only failure here is nothing
    // installed. Liveness per agent isn't probed; a spawn failure surfaces as the turn's own refusal instead.
    health: async (services) => {
        const installed = await attemptProbe(() => services.capabilities.list());
        if (installed === undefined) {
            return healthUnknown();
        }
        return installed.some((capability) => capability.kind === "agent")
            ? healthReady()
            : healthUnavailable("Add an Agent capability to run an ACP agent here.");
    },
    // Always true: a session lives inside the agent's own process, with no store to ask out here. The pool asks the
    // agent directly at resume time (acp-agent.ts); answering "gone" here would retire every session blindly.
    holdsSession: async (_services, _sessionId, execution) => {
        assertAgentExecutionContext(execution);
        return true;
    },
    held: acpHeld("The agent"),
};
