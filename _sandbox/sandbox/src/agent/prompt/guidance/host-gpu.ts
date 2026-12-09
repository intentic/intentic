import { existsSync } from "node:fs";
import { GPU_LIBRARY_ENV, gpuHere, gpuShellsAll, WSL_GPU_LIBRARY_PATH } from "../../../hosts/gpu/gpu-state.js";

/* THE HOST GPU, AS A TURN IS TOLD OF IT (2026-11-03). With the GPU switch on, a sandbox on a Windows PC shares the
   owner's display GPU through WSL. Agents did not know: 65 conversations on rog rendered on it unasked, and one launched
   Chromium with `--ignore-gpu-blocklist` against Mesa's d3d12 driver, hung the GPU (LiveKernelEvent 0x141) and powered
   the PC off. Said only where the GPU is here, since on any other sandbox it is a paragraph about nothing.

   WHAT THE OWNER CHOSE DECIDES WHAT IS TRUE (2026-12-08). Settings `gpu.shells: "all"` runs every agent command through
   `gpu-run --if-available` (agent/tools/agent-terminals.ts), and until now the turn was still told that nothing here
   uses the GPU unless asked and there was "nothing to unset". On shinobi-society, "all" since 2026-11-20, every agent
   command did carry /usr/lib/wsl/lib, so its agents kept typing `env -u LD_LIBRARY_PATH` before the snapshot tests that
   must render on the CPU. Under "all" the turn now hears that its commands have the GPU and how one runs without it. */

// The WSL kind: the device node with the driver's libraries mounted beside it (gpu-state.ts gpuHere says why both).
const wslGpu = (exists: (path: string) => boolean): boolean => exists("/dev/dxg") && exists(process.env[GPU_LIBRARY_ENV] ?? WSL_GPU_LIBRARY_PATH);

export const hostGpu = (exists: (path: string) => boolean = existsSync): boolean => gpuHere(exists);

// The default: only what runs through gpu-run.
const ON_REQUEST =
    "Nothing here uses it unless asked: run GPU work through `gpu-run <command…>` (a native game build, a wgpu or Vulkan program, CUDA), which gives that one command the whole GPU with no limit unless you pass `--timeout`; `gpu-run --status` says whether it is available and what renders where, and every other command, browsers included, runs on the CPU: its `LD_LIBRARY_PATH` already leaves the GPU's libraries out and the sandbox pins OpenGL to llvmpipe and Vulkan to lavapipe, so there is nothing to unset and no wrapper script to write. ";

// Settings gpu.shells "all": every command already runs as if through gpu-run.
const everyCommand = (wsl: boolean): string =>
    `The owner gave every command you run this GPU (settings \`gpu.shells: "all"\`): each runs as if through \`gpu-run\`, ${
        wsl ? "with the driver's libraries on its `LD_LIBRARY_PATH` and" : "with"
    } OpenGL and Vulkan off the CPU pins, so a build, a test run or a browser you start can land on it, and \`gpu-run --status\` says what renders where. ` +
    "A command that must render on the CPU (a snapshot or screenshot test, a headless browser) runs as `gpu-run --cpu -- <command…>`, which takes the GPU's libraries off its path and pins OpenGL to llvmpipe and Vulkan to lavapipe again: no `env -u LD_LIBRARY_PATH`, no wrapper script. ";

export const hostGpuGuidance = (exists: (path: string) => boolean = existsSync, all: boolean = gpuShellsAll()): string =>
    `${wslGpu(exists)
        ? "This sandbox has the GPU of the computer it runs on, and that is the owner's DISPLAY GPU, shared with their Windows through WSL (`/dev/dxg`): a GPU hang or a driver reset freezes or powers off their whole computer, not just this sandbox. "
        : "This sandbox has the NVIDIA GPU of the computer it runs on. "
    }${all ? everyCommand(wslGpu(exists)) : ON_REQUEST}A measurement that needs a real GPU this sandbox cannot give (Vulkan finding only lavapipe even through gpu-run, frame times) runs on one of the owner's computers: \`gpu-run --on <device> -- <command>\` builds and runs this checkout there. ` +
    `When gpu-run says GPU work is paused, the computer reported a GPU reset: do not route around it (no library paths set by hand), carry on without the GPU and tell the owner, who resumes it from the sandbox's Overview. ` +
    `Never start a browser with flags that override its GPU safety list (\`--ignore-gpu-blocklist\`, \`--enable-unsafe-webgpu\`, \`--use-angle=gl\` with a GPU driver forced) or pin Mesa to the GPU (\`GALLIUM_DRIVER=d3d12\`); gpu-run refuses them. A web page that needs real GPU rendering (WebGPU, WebGL frame rates) belongs in the owner's own browser on their device, through its browser tools, not in a browser here.`;
