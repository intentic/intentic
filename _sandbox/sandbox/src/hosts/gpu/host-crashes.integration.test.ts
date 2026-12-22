import { mkdtempSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { HostCrashEvent } from "@intentic/sandbox-contract/schemas/hosts";
import { HOST_CRASHES_FILE } from "../../system/boot/restarts/restart-record.js";
import { readHostCrashes } from "../../system/boot/restarts/host-crash-rows.js";
import { fileGpuPause } from "./gpu-pause.js";
import type { GpuUseSpan } from "./gpu-use.js";
import { createCrashWatch, type CrashWatchDeps, HOST_CRASHES_KEPT } from "./host-crashes.js";

const NOW = Date.UTC(2026, 10, 2, 19, 40, 0);
const reset: HostCrashEvent = { id: "Application:9001", at: new Date(NOW - 10 * 60_000).toISOString(), kind: "gpu-reset", code: "LiveKernelEvent 141" };
const powerOff: HostCrashEvent = { id: "System:48213", at: new Date(NOW - 5 * 60_000).toISOString(), kind: "host-crash", code: "Kernel-Power 41" };

// Chrome holding the GPU here around the reset.
const chrome: GpuUseSpan = { from: new Date(NOW - 15 * 60_000).toISOString(), to: new Date(NOW - 9 * 60_000).toISOString(), held: ["chrome"], on: [] };

// A watch over a temp logs dir, the hub's last beats as the test states them, the pause's own file, and the GPU use.
const watchOf = (beats: Record<string, readonly HostCrashEvent[]>, self: string | undefined, gpuUse: readonly GpuUseSpan[] = [chrome]) => {
    const logsDir = mkdtempSync(join(tmpdir(), "host-crashes-"));
    const pause = fileGpuPause(mkdtempSync(join(tmpdir(), "gpu-pause-")));
    const lines: string[] = [];
    const listings: number[] = [];
    const deps: CrashWatchDeps = {
        logsDir,
        self: async () => self,
        findSelf: () => listings.push(NOW),
        pinged: (door) => (beats[door] === undefined ? undefined : { at: NOW, answer: { ok: true, crashes: beats[door] } }),
        connected: () => Object.keys(beats),
        pause,
        gpuUse: () => gpuUse,
        log: { warn: (_fields, message) => lines.push(message) },
        now: () => NOW,
    };
    return { pass: createCrashWatch(deps), logsDir, pausedFor: pause.reason, resume: () => pause.set(undefined), lines, listings };
};

test("a GPU reset on the computer running the sandbox while it had the GPU is kept once and pauses GPU work", async () => {
    const watch = watchOf({ rog: [reset, powerOff] }, "rog::wsl:archlinux");
    await watch.pass();
    await watch.pass();

    expect((await readHostCrashes(watch.logsDir)).map((row) => [row.id, row.host])).toEqual([
        ["Application:9001", "rog"],
        ["System:48213", "rog"],
    ]);
    expect(await watch.pausedFor()).toContain("rog reported a GPU reset at");
    expect(await watch.pausedFor()).toContain("LiveKernelEvent 141");
    expect(await watch.pausedFor()).toContain("while chrome in this sandbox had the GPU");
    expect(watch.lines.filter((line) => line.startsWith("host: rog reported"))).toHaveLength(2);
});

// 2026-12-21: rog reset while it slept, and every sandbox on it waited for its own resume.
test("a GPU reset with nothing of this sandbox's on the GPU is kept and logged, and GPU work carries on", async () => {
    const watch = watchOf({ rog: [reset] }, "rog", []);
    await watch.pass();
    expect((await readHostCrashes(watch.logsDir)).map((row) => row.id)).toEqual(["Application:9001"]);
    expect(await watch.pausedFor()).toBeUndefined();
    expect(watch.lines).toContain(`gpu: nothing in this sandbox had the GPU when rog's GPU reset at ${reset.at}, so GPU work here carries on`);
});

// The owner looked and resumed: the same event on the next beat is no reason to pause again.
test("a resume holds against the events already heard", async () => {
    const watch = watchOf({ rog: [reset] }, "rog");
    await watch.pass();
    expect(await watch.pausedFor()).toEqual(expect.any(String));
    await watch.resume();
    await watch.pass();
    expect(await watch.pausedFor()).toBeUndefined();
});

test("another machine's crashes are not this sandbox's, and an unknown host asks for a listing instead", async () => {
    const other = watchOf({ omen: [reset] }, "rog");
    await other.pass();
    expect(await readHostCrashes(other.logsDir)).toEqual([]);
    expect(await other.pausedFor()).toBeUndefined();

    const unknown = watchOf({ rog: [reset] }, undefined);
    await unknown.pass();
    await unknown.pass();
    expect(unknown.listings).toHaveLength(1);
    expect(await readHostCrashes(unknown.logsDir)).toEqual([]);
});

test("the file keeps the newest rows once it would hold more than it keeps", async () => {
    const many = Array.from({ length: HOST_CRASHES_KEPT + 5 }, (_, index): HostCrashEvent => ({ ...powerOff, id: `System:${String(index)}` }));
    const watch = watchOf({ rog: many.slice(HOST_CRASHES_KEPT) }, "rog");
    const kept = many.slice(0, HOST_CRASHES_KEPT).map((one) => JSON.stringify({ ...one, host: "rog", heardAt: one.at }));
    await writeFile(join(watch.logsDir, HOST_CRASHES_FILE), `${kept.join("\n")}\n`);
    await watch.pass();
    const rows = await readHostCrashes(watch.logsDir);
    expect(rows).toHaveLength(HOST_CRASHES_KEPT);
    expect(rows.at(-1)?.id).toBe(`System:${String(HOST_CRASHES_KEPT + 4)}`);
    expect(rows[0]?.id).toBe("System:5");
});
