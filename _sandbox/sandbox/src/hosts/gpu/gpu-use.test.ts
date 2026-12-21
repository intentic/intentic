import { GPU_BOOT_REACH_MS, GPU_REACH_MS, GPU_SAMPLE_MS, type GpuUseSpan, heldAround } from "./gpu-use.js";

const T = Date.UTC(2026, 11, 21, 7, 32, 0);
const iso = (ms: number): string => new Date(ms).toISOString();
const span = (over: Partial<GpuUseSpan> = {}): GpuUseSpan => ({ from: iso(T - 10 * 60_000), to: iso(T - 60_000), held: ["chrome"], on: [], ...over });

test("a reset while something here held the GPU is laid at this sandbox's door, with what held it", () => {
    expect(heldAround([span({ to: iso(T + 30_000) })], "rog", "rog", T)).toMatchObject({ names: ["chrome"], down: false });
});

// The WER dump is dated to the minute, and the last sample before the reset may be a sample's length before it.
test("a span reaches a sample's length and the reach past its last sample, and the reach before its first", () => {
    expect(heldAround([span({ to: iso(T - GPU_SAMPLE_MS - GPU_REACH_MS) })], "rog", "rog", T)).toMatchObject({ names: ["chrome"], down: false });
    expect(heldAround([span({ to: iso(T - GPU_SAMPLE_MS - GPU_REACH_MS - 1) })], "rog", "rog", T)).toBeUndefined();
    expect(heldAround([span({ from: iso(T + GPU_REACH_MS), to: iso(T + 5 * 60_000) })], "rog", "rog", T)).toMatchObject({ names: ["chrome"], down: false });
    expect(heldAround([span({ from: iso(T + GPU_REACH_MS + 1), to: iso(T + 5 * 60_000) })], "rog", "rog", T)).toBeUndefined();
});

// 2026-12-21: rog reset while the laptop slept, nothing of a sandbox's on the GPU.
test("a reset with nothing here on the GPU, or none recorded at all, is no sandbox's", () => {
    expect(heldAround([span({ from: iso(T - 5 * 60 * 60_000), to: iso(T - 4 * 60 * 60_000) })], "rog", "rog", T)).toBeUndefined();
    expect(heldAround([], "rog", "rog", T)).toBeUndefined();
});

// The 2026-11-02 shape: the PC powered off under the sandbox's GPU work, and Windows logged the bugcheck at its next boot.
test("a crash logged after this sandbox went down holding the GPU, until shortly after it came back, is its", () => {
    const down = span({ to: iso(T - 20 * 60_000), downUntil: iso(T + 60_000) });
    expect(heldAround([down], "rog", "rog", T)).toMatchObject({ names: ["chrome"], down: true });
    expect(heldAround([down], "rog", "rog", T + 60_000 + GPU_BOOT_REACH_MS + 1)).toBeUndefined();
    // Closed cleanly: a crash after a span that ended is not that span's.
    expect(heldAround([span({ to: iso(T - 20 * 60_000) })], "rog", "rog", T)).toBeUndefined();
});

test("a run sent with gpu-run --on counts on that computer only, and what is held here on this one only", () => {
    const sent = span({ held: [], on: ["rog:wsl"], to: iso(T) });
    expect(heldAround([sent], "rog", "omen", T)?.names).toEqual(["gpu-run --on rog:wsl"]);
    expect(heldAround([sent], "omen", "omen", T)).toBeUndefined();
    expect(heldAround([span({ to: iso(T) })], "omen", "rog", T)).toBeUndefined();
});

test("the newest span that fits answers", () => {
    const older = span({ held: ["old"], to: iso(T) });
    const newer = span({ held: ["new"], from: iso(T - 30_000), to: iso(T + 30_000) });
    expect(heldAround([older, newer], "rog", "rog", T)?.names).toEqual(["new"]);
});
