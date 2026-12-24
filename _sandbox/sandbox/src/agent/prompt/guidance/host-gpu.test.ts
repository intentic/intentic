import { hostGpu, hostGpuGuidance } from "./host-gpu.js";

const WSL = ["/dev/dxg", "/usr/lib/wsl/lib"];
const DISPLAY = "owner's DISPLAY GPU";

// rog, 2026-11-02: an agent rendered a page on the owner's display GPU with GPU flags, and the PC powered off. A privileged
// container sees every device node of the VM, /dev/dxg included, with nothing to drive it: that is no GPU.
test.each<[string, readonly string[], boolean, boolean]>([
    ["a Windows PC lends its display GPU", WSL, true, true],
    ["a device node with no driver beside it is none", ["/dev/dxg"], false, false],
    ["a Linux host's NVIDIA GPU is not a display GPU", ["/dev/nvidiactl"], true, false],
])("%s", (_what, paths, here, display) => {
    const exists = (path: string): boolean => paths.includes(path);
    expect(hostGpu(exists)).toBe(here);
    expect(hostGpuGuidance(exists).includes(DISPLAY)).toBe(display);
});

// A turn told the wrong mode typed `env -u LD_LIBRARY_PATH` before every test that must render on the CPU.
test("the turn is told which of its commands have the GPU", () => {
    const wsl = (path: string): boolean => WSL.includes(path);
    expect(hostGpuGuidance(wsl, true)).toContain("`gpu-run --cpu -- <command…>`");
    expect(hostGpuGuidance(wsl, false)).not.toContain("--cpu");
});
