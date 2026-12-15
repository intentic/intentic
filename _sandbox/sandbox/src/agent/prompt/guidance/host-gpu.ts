import { existsSync } from "node:fs";
import { GPU_LIBRARY_ENV, gpuHere, gpuShellsAll, WSL_GPU_LIBRARY_PATH } from "../../../hosts/gpu/gpu-state.js";

// The WSL kind: the device node with the driver's libraries mounted beside it (gpu-state.ts gpuHere says why both).
const wslGpu = (exists: (path: string) => boolean): boolean => exists("/dev/dxg") && exists(process.env[GPU_LIBRARY_ENV] ?? WSL_GPU_LIBRARY_PATH);

export const hostGpu = (exists: (path: string) => boolean = existsSync): boolean => gpuHere(exists);

// The default: only what runs through gpu-run.
const ON_REQUEST =
    "GPU access is scoped to `gpu-run <command…>` (a native game build, a wgpu or Vulkan program, CUDA), which gives that one command the whole GPU with no limit unless you pass `--timeout`; `gpu-run --status` says whether it is available and what renders where, and every other command, browsers included, runs on the CPU: its `LD_LIBRARY_PATH` already leaves the GPU's libraries out and the sandbox pins OpenGL to llvmpipe and Vulkan to lavapipe, which excludes the GPU libraries. ";

// Settings gpu.shells "all": every command already runs as if through gpu-run.
const everyCommand = (wsl: boolean): string =>
    `The owner gave every command you run this GPU (settings \`gpu.shells: "all"\`): each runs as if through \`gpu-run\`, ${
        wsl ? "with the driver's libraries on its `LD_LIBRARY_PATH` and" : "with"
    } OpenGL and Vulkan off the CPU pins, so a build, a test run or a browser you start can land on it, and \`gpu-run --status\` says what renders where. ` +
    "A command that must render on the CPU (a snapshot or screenshot test, a headless browser) runs as `gpu-run --cpu -- <command…>`, which takes the GPU's libraries off its path and pins OpenGL to llvmpipe and Vulkan to lavapipe again. ";

export const hostGpuGuidance = (exists: (path: string) => boolean = existsSync, all: boolean = gpuShellsAll()): string =>
    `${
        wslGpu(exists)
            ? "This sandbox has the GPU of the computer it runs on, and that is the owner's DISPLAY GPU, shared with their Windows through WSL (`/dev/dxg`): a GPU hang or a driver reset freezes or powers off their whole computer, not just this sandbox. "
            : "This sandbox has the NVIDIA GPU of the computer it runs on. "
    }${all ? everyCommand(wslGpu(exists)) : ON_REQUEST}A measurement that needs a real GPU this sandbox cannot give (Vulkan finding only lavapipe even through gpu-run, frame times) runs on one of the owner's computers: \`gpu-run --on <device> -- <command>\` builds and runs this checkout there. ` +
    `When gpu-run says GPU work is paused, the computer reported a GPU reset. Only the owner can resume it from the sandbox's Overview; overriding that pause is outside the granted GPU access. ` +
    `gpu-run refuses browser flags that override its GPU safety list (\`--ignore-gpu-blocklist\`, \`--enable-unsafe-webgpu\`, \`--use-angle=gl\` with a GPU driver forced) or pinning Mesa to the GPU (\`GALLIUM_DRIVER=d3d12\`). Browsers here use software rendering; device browser tools render on that device.`;
