import { errorMessage } from "@intentic/base/errors";
import { gpuProbeArgv, gpuProbePassed } from "@intentic/sandbox-run";
import { powershellQuote, shellQuote } from "@intentic/sandbox-run/quote";
import type { CapabilityProbe } from "@intentic/sandbox-contract/schemas/capabilities";
import type { Services } from "../../composition.js";
import { succeeded } from "../device-commands.js";
import { callTool, devices } from "../device-reports.js";
import { hostRunningSelf } from "../self-host.js";

// Not being able to ask is not a refusal (CapabilityProbeSchema: `checked: false` is "no test from here"). A host not read
// yet, an agent that refused the command, or a check that never finished leaves the GPU to the launch's own preflight,
// which drops the flag on a host that cannot grant it and says so on the entry; only a device request that ran and failed
// refuses the save.
const unchecked = (message: string): CapabilityProbe => ({ checked: false, ok: false, message });

// The probe as one line for the host's shell. PowerShell reads a quoted first word as a string expression, so
// `'docker' 'run' …` is a parse error ("Unexpected token 'run'") there; the call operator makes it a command.
export const gpuProbeCommand = (image: string, shell: string | undefined): string =>
    /powershell|pwsh/i.test(shell ?? "") ? `& ${gpuProbeArgv(image).map(powershellQuote).join(" ")}` : gpuProbeArgv(image).map(shellQuote).join(" ");

// PowerShell colours its errors even into a pipe; the card shows the text, not a terminal.
const ANSI_ESCAPE = /\u001b\[[0-9;]*[A-Za-z]/gu;

export const gpuProbeAnswer = (refused: boolean, text: string): CapabilityProbe => {
    if (refused) {
        return unchecked(`The host did not run the GPU check, so it is left to the next start: ${text.trim().slice(0, 500)}`);
    }
    const ok = gpuProbePassed(succeeded(text) ? 0 : 1, text);
    return {
        checked: true,
        ok,
        message: ok
            ? "The host's Docker can use its NVIDIA GPU."
            : `GPU access needs a working NVIDIA GPU, its host driver, and Docker GPU support (nvidia-container-toolkit or CDI). ${text.replace(ANSI_ESCAPE, "").slice(0, 500)}`,
    };
};

export const probeDockerGpu = async (services: Services): Promise<CapabilityProbe> => {
    if (process.env["SANDBOX_VM"] === "1") {
        return { checked: true, ok: false, message: "GPU access is unsupported on hosted sandboxes." };
    }
    let host = await hostRunningSelf(services);
    if (host === undefined) {
        await devices(services);
        host = await hostRunningSelf(services);
    }
    const image = process.env["SANDBOX_IMAGE"];
    if (host === undefined || !image) {
        return unchecked("The machine running this sandbox is not connected as a device, so its GPU is checked when the sandbox next starts.");
    }
    try {
        const answer = await callTool(
            services,
            host,
            "run_command",
            {
                command: gpuProbeCommand(image, services.hostHub.state(host).facts?.shell),
                timeoutMs: 20_000,
            },
            AbortSignal.timeout(25_000),
        );
        return gpuProbeAnswer(answer.refused, answer.text);
    } catch (error) {
        return unchecked(`The host GPU check could not finish, so it is left to the next start: ${errorMessage(error)}`);
    }
};
