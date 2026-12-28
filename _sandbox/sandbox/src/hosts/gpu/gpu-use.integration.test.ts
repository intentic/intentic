import { mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createGpuUseRecorder, GPU_RUN_ON_ENV, GPU_USE_FILE, type GpuSample, sampleGpuUse } from "./gpu-use.js";

// A /proc of the test's making: each process's name, argv, environment and open descriptors (links to what they name).
const procOf = (processes: Record<string, { comm: string; argv?: string[]; env?: string[]; fds?: string[] }>): string => {
    const proc = mkdtempSync(join(tmpdir(), "gpu-use-proc-"));
    mkdirSync(join(proc, "self"));
    for (const [pid, one] of Object.entries(processes)) {
        const dir = join(proc, pid);
        mkdirSync(join(dir, "fd"), { recursive: true });
        writeFileSync(join(dir, "comm"), `${one.comm}\n`);
        writeFileSync(join(dir, "cmdline"), `${(one.argv ?? [one.comm]).join("\0")}\0`);
        writeFileSync(join(dir, "environ"), `${(one.env ?? []).join("\0")}\0`);
        (one.fds ?? []).forEach((target, fd) => symlinkSync(target, join(dir, "fd", String(fd))));
    }
    return proc;
};

test("a process holding a GPU device node, and a gpu-run --on run, are what use a GPU from here", async () => {
    const proc = procOf({
        "10": { comm: "chrome", fds: ["/dev/null", "/dev/dxg"] },
        "11": { comm: "python3", fds: ["/dev/nvidia-uvm"] },
        "12": { comm: "bash", fds: ["/dev/pts/0", "/tmp/x"] },
        "13": { comm: "node", argv: ["node", "/usr/local/bin/devices", "exec", "rog", "--", "cargo", "test"], env: ["PATH=/bin", `${GPU_RUN_ON_ENV}=rog`] },
        // A plain `devices exec` carries no mark: not GPU work.
        "14": { comm: "node", argv: ["node", "/usr/local/bin/devices", "exec", "omen", "--", "ls"], env: ["PATH=/bin"] },
    });
    const found = await sampleGpuUse({ proc, devices: true });
    expect(found.held.toSorted()).toEqual(["chrome", "python3"]);
    expect(found.on).toEqual(["rog"]);
    // A sandbox with no GPU of its own: device nodes it sees are not its to drive.
    expect((await sampleGpuUse({ proc, devices: false })).held).toEqual([]);
});

const recorderOf = (file: string, samples: GpuSample[], clock: { now: number }) =>
    createGpuUseRecorder({ file, sample: async () => samples.shift() ?? { held: [], on: [] }, warn: () => undefined, now: () => clock.now });

test("samples that find use make one span, closed by the first that finds none, and kept on disk", async () => {
    const file = join(mkdtempSync(join(tmpdir(), "gpu-use-")), GPU_USE_FILE);
    const clock = { now: Date.UTC(2026, 11, 21, 7, 0, 0) };
    const use = recorderOf(file, [{ held: ["chrome"], on: [] }, { held: ["python3"], on: ["rog"] }, { held: [], on: [] }], clock);
    for (let i = 0; i < 3; i++) {
        await use.tick();
        clock.now += 15_000;
    }
    const kept = { from: "2026-12-21T07:00:00.000Z", to: "2026-12-21T07:00:15.000Z", held: ["chrome", "python3"], on: ["rog"] };
    expect(use.spans()).toEqual([kept]);
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({ spans: [kept] });
});

// The computer powered off under the GPU work: the next run reads the span still open as gone down until it started.
test("a span left open by a run that went down is marked down until the next run started; a clean stop closes it", async () => {
    const file = join(mkdtempSync(join(tmpdir(), "gpu-use-")), GPU_USE_FILE);
    const clock = { now: Date.UTC(2026, 11, 21, 7, 0, 0) };
    await recorderOf(file, [{ held: ["chrome"], on: [] }], clock).tick();
    clock.now += 30 * 60_000;
    const next = recorderOf(file, [], clock);
    expect(next.spans()).toEqual([{ from: "2026-12-21T07:00:00.000Z", to: "2026-12-21T07:00:00.000Z", held: ["chrome"], on: [], downUntil: "2026-12-21T07:30:00.000Z" }]);

    const clean = join(mkdtempSync(join(tmpdir(), "gpu-use-")), GPU_USE_FILE);
    const stopped = recorderOf(clean, [{ held: ["chrome"], on: [] }, { held: ["chrome"], on: [] }], clock);
    await stopped.tick();
    const late = stopped.tick();
    stopped.stop();
    await late;
    expect(recorderOf(clean, [], clock).spans().map((span) => span.downUntil)).toEqual([undefined]);
});

test("spans older than a day and an hour are dropped as the next is kept", async () => {
    const file = join(mkdtempSync(join(tmpdir(), "gpu-use-")), GPU_USE_FILE);
    const clock = { now: Date.UTC(2026, 11, 20, 6, 0, 0) };
    const first = recorderOf(file, [{ held: ["old"], on: [] }, { held: [], on: [] }], clock);
    await first.tick();
    await first.tick();
    clock.now += 26 * 60 * 60_000;
    const use = recorderOf(file, [{ held: ["new"], on: [] }], clock);
    await use.tick();
    expect(use.spans().map((span) => span.held)).toEqual([["new"]]);
});

test("distinct workers remain attributable before crash names are grouped", async () => {
    const proc = procOf({
        "10": { comm: "bash", argv: ["bash", "/tmp/intentic-run-example/runner"] },
        "11": { comm: "worker", fds: ["/dev/nvidia0"], env: ["INTENTIC_TURN_OWNER=A"] },
        "22": { comm: "worker", fds: ["/dev/nvidia0"], env: ["INTENTIC_TURN_OWNER=B"] },
    });
    writeFileSync(join(proc, "11", "stat"), `11 (worker) S 10 11 10 ${"0 ".repeat(15)}123 0 0`);
    const sample = await sampleGpuUse({ proc, devices: true });
    expect(sample.holders?.find((h) => h.pid === 11)).toMatchObject({ startTimeTicks: 123, runId: "intentic-run-example" });
    expect(sample.holders?.map((h) => h.owner).sort()).toEqual(["A", "B"]);
});
