import type { AgentCapabilities } from "@agentclientprotocol/sdk/unstable";
import { acpSdk } from "./acp-sdk.js";
import { withTimeout } from "@intentic/base/async";
import type { AcpAgentConfig } from "@intentic/sandbox-contract/schemas/capabilities";
import { acpLaunchOf, spawnAcpProcess, stopAcpProcess } from "./acp-spawn.js";

/* One-shot ACP probe for the `agent` capability handler: spawn the command, initialize, report what the agent advertises, kill. */

const PROBE_TIMEOUT_MS = 15_000;

export interface AcpProbeResult {
    readonly protocolVersion: number;
    readonly capabilities: AgentCapabilities;
    readonly agentName: string | undefined;
}

export const probeAcpAgent = async (config: AcpAgentConfig, cwd: string): Promise<AcpProbeResult> => {
    const proc = spawnAcpProcess(acpLaunchOf(config), cwd);
    try {
        const conn = acpSdk().client({ name: "intentic-probe" }).connect(proc.stream);
        // Hard timeout race. SDK request cancellation is cooperative, so a non-ACP binary would hang forever.
        const init = await withTimeout(
            conn.agent.request(acpSdk().methods.agent.initialize, {
                protocolVersion: acpSdk().PROTOCOL_VERSION,
                clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
            }),
            PROBE_TIMEOUT_MS,
        ).catch((error: unknown) => {
            const reason = error instanceof Error ? error.message : "initialize failed";
            const detail = proc.stderrTail().trim();
            throw new Error(detail === "" ? `not an ACP agent: ${reason}` : `not an ACP agent: ${reason}: ${detail}`);
        });
        return {
            protocolVersion: init.protocolVersion,
            capabilities: init.agentCapabilities ?? {},
            agentName: init.agentInfo?.name,
        };
    } finally {
        stopAcpProcess(proc);
    }
};
