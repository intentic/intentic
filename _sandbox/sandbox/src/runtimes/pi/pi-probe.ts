import { parseJsonWith } from "@intentic/base/json";
import { PI_PROVIDER } from "@intentic/sandbox-contract/models/agent-catalog";
import { PI_MCP_SINCE } from "@intentic/sandbox-contract/models/agent-runtimes";
import type { AcpAgentConfig, Capability, CapabilityStatus } from "@intentic/sandbox-contract/schemas/capabilities";
import { z } from "zod";
import { runCheck } from "../../workload/run-check.js";
import { parseEnvBlock, splitCommand } from "../acp/acp-spawn.js";
import { versionAtLeast } from "./pi-rpc.js";

/* THE IMAGE'S OWN PI (2026-12-05). A lean endpoint turn runs on Pi with no Pi Agent card installed: the published image
   carries the CLI (image-packs/pi.Dockerfile), and the turn points it at the endpoint with a models.json of its own
   (pi-endpoint.ts), so nothing of the owner's Pi sign-in is read. Where the card IS installed its command is the one
   run, since an owner who named another Pi meant that one, but never its environment or its config directory. */

// The command an endpoint turn starts Pi with: the Pi Agent card's, where one is installed, else the image's.
export const piCommandOf = (installed: readonly Capability[]): string => {
    const card = installed.find((capability) => capability.kind === "agent" && capability.id === PI_PROVIDER);
    return card?.kind === "agent" ? card.config.command : "pi";
};

/**
 * The Pi an endpoint turn would run (piCommandOf) asked `--version`, answered only where it names a Pi the daemon's extension can mount a turn's servers on
 * (PI_MCP_SINCE); undefined for a command not there, one that says no version, or one too old. Asked once per command
 * for the life of the daemon: what the image carries changes only with a rebuild, which restarts the daemon too.
 */
export const createPiVersionProbe = () => {
    const known = new Map<string, Promise<string | undefined>>();
    // Asked of what is installed, so a caller outside the runtime never names the command itself.
    return (installed: readonly Capability[]): Promise<string | undefined> => {
        const command = piCommandOf(installed);
        let probed = known.get(command);
        if (probed === undefined) {
            const argv = splitCommand(command);
            probed =
                argv[0] === undefined || argv[0] === ""
                    ? Promise.resolve(undefined)
                    : runCheck({ argv: [...argv, "--version"], timeoutMs: 10_000, workload: { class: "command" }, kind: "probe", captureBytes: 4_096 }).then(
                          ({ stdout, exitCode }) => {
                              // allow(dependency-text): `pi --version` prints its semver on stdout; anything else reads as no version, which runs the turn on Claude Code.
                              const version = /(\d+)\.(\d+)\.(\d+)/.exec(stdout)?.[0];
                              return exitCode === 0 && versionAtLeast(version, PI_MCP_SINCE) ? version : undefined;
                          },
                          // allow(silent-catch): a Pi that cannot even be asked its version is no Pi a turn can run on; the turn takes Claude Code.
                          () => undefined,
                      );
            known.set(command, probed);
        }
        return probed;
    };
};

const modelsResponse = z.object({
    type: z.literal("response"),
    id: z.literal("intentic-pi-probe"),
    success: z.literal(true),
    data: z.object({ models: z.array(z.object({ provider: z.string(), id: z.string() })) }),
});

// A read-only RPC exchange, with no prompt or saved session. EOF shuts Pi down after its responses. Discovery is off
// so a status read loads no workspace extensions and makes no catalog-refresh requests. A missing binary must still
// let the capability be saved: only then can its image fragment join the rebuild that installs it.
export const probePiAgent = async (config: AcpAgentConfig, cwd: string): Promise<CapabilityStatus> => {
    const argv = splitCommand(config.command);
    if (argv[0] === "") {
        throw new Error("Pi command is empty");
    }
    const outcome = await runCheck({
        argv: [
            ...argv,
            "--mode",
            "rpc",
            "--no-session",
            "--no-extensions",
            "--no-skills",
            "--no-prompt-templates",
            "--no-themes",
            "--no-context-files",
            "--offline",
        ],
        cwd,
        env: { ...process.env, ...parseEnvBlock(config.env) },
        timeoutMs: 15_000,
        workload: { class: "command" },
        kind: "probe",
        captureBytes: 1_048_576,
        stdin: `${JSON.stringify({ id: "intentic-pi-probe", type: "get_available_models" })}\n`,
    });
    if (outcome.spawnError?.includes("ENOENT")) {
        return { state: "pending", detail: "Pi is not installed yet. Rebuild the sandbox from Sandbox > Environment, then sign in to Pi." };
    }
    if (outcome.exitCode !== 0) {
        throw new Error(
            `Pi RPC probe failed: ${outcome.spawnError ?? outcome.ended ?? (outcome.stderr.trim() || `exit ${outcome.exitCode ?? "unknown"}`)}`,
        );
    }
    for (const line of outcome.stdout.split("\n")) {
        const response = parseJsonWith(line, modelsResponse);
        if (response !== undefined) {
            return response.data.models.length === 0
                ? {
                      state: "pending",
                      detail: "Pi needs a model provider. Open Sign in, run /login (for Claude, /login anthropic), then choose a model with /model.",
                  }
                : { state: "active", detail: `Pi RPC · ${response.data.models.length} model${response.data.models.length === 1 ? "" : "s"}` };
        }
    }
    throw new Error("Pi did not answer get_available_models over RPC. Check the command and rebuild to install the current Pi CLI.");
};
