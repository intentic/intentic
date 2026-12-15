import { hostGpu, hostGpuGuidance } from "./host-gpu.js";

// The machine as the test states it: which of these paths exist.
const machine =
    (...paths: readonly string[]) =>
    (path: string): boolean =>
        paths.includes(path);

// rog, 2026-11-02: an agent rendered a page on the owner's display GPU with GPU flags, and the PC powered off.
test("on a Windows PC the turn is told it is the owner's display GPU, to ask through gpu-run, and never to force a browser onto it", () => {
    const wsl = machine("/dev/dxg", "/usr/lib/wsl/lib");
    expect(hostGpu(wsl)).toBe(true);
    const text = hostGpuGuidance(wsl);
    expect(text).toContain("owner's DISPLAY GPU, shared with their Windows through WSL");
    expect(text).toContain("`gpu-run <command…>`");
    expect(text).toContain("`--ignore-gpu-blocklist`");
    expect(text).toContain("device browser tools render on that device");
    // shinobi-society, 2026-11-15..17: agents prefixed `env -u LD_LIBRARY_PATH` to cargo, Blender and Chrome 28 times
    // across 5 conversations, though the entrypoint already leaves the GPU's libraries out.
    expect(text).toContain("which excludes the GPU libraries");
    // The same audit: a GPU run done by hand on the owner's laptop, 25 calls and 17 minutes of app_status.
    expect(text).toContain("`gpu-run --on <device> -- <command>`");
});

// A privileged container sees every device node of the VM, /dev/dxg included, with nothing to drive it.
test("a device node with no driver libraries beside it is no GPU, and a Linux host's NVIDIA GPU is not called a display GPU", () => {
    expect(hostGpu(machine("/dev/dxg"))).toBe(false);
    expect(hostGpu(machine("/dev/nvidiactl"))).toBe(true);
    expect(hostGpuGuidance(machine("/dev/nvidiactl"))).toMatch(/^This sandbox has the NVIDIA GPU of the computer it runs on\. /u);
});

// shinobi-society, gpu.shells "all" since 2026-11-20: every agent command carried /usr/lib/wsl/lib while the turn was told
// there was nothing to unset, and agents typed `env -u LD_LIBRARY_PATH` before the tests that must render on the CPU.
test("where the owner gave every command the GPU, the turn is told its commands have it and how one runs on the CPU", () => {
    const wsl = machine("/dev/dxg", "/usr/lib/wsl/lib");
    const all = hostGpuGuidance(wsl, true);
    expect(all).toContain('The owner gave every command you run this GPU (settings `gpu.shells: "all"`)');
    expect(all).toContain("with the driver's libraries on its `LD_LIBRARY_PATH`");
    expect(all).toContain("`gpu-run --cpu -- <command…>`");
    expect(all).not.toContain("Nothing here uses it unless asked");
    expect(all).not.toContain("which excludes the GPU libraries");
    // The pause and the browser flags hold the same in either mode.
    expect(all).toContain("When gpu-run says GPU work is paused");
    expect(all).toContain("`--ignore-gpu-blocklist`");
    // A Linux host's NVIDIA GPU puts nothing on the library path.
    expect(hostGpuGuidance(machine("/dev/nvidiactl"), true)).not.toContain("the driver's libraries on its");
    expect(hostGpuGuidance(wsl, false)).toContain("which excludes the GPU libraries");
});
