import { mkdtempSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import pino from "pino";
import { clearNewestRun } from "../../store/newest-run.js";
import { convergeState, resetStateStatus, type StateRoots } from "../../store/evolution/state-convergence.js";
import { settingsDocument } from "../../settings/settings-store.js";
import { fileGpuPause, gpuPauseDocument, gpuPauseStep } from "./gpu-pause.js";

const REASON = "rog reported a GPU reset at 2026-11-02T19:30:49Z (LiveKernelEvent 141).";

// A sandbox whose settings.json is `settings`, booted through the pause's own step.
const booted = async (settings: string | undefined) => {
    const base = mkdtempSync(join(tmpdir(), "gpu-pause-"));
    const roots: StateRoots = { workspace: join(base, "work"), history: join(base, "history"), auth: join(base, "auth") };
    const path = join(roots.workspace, settingsDocument.path);
    await Promise.all([mkdir(dirname(path), { recursive: true }), mkdir(roots.history), mkdir(roots.auth)]);
    if (settings !== undefined) {
        await writeFile(path, settings);
    }
    const boot = () => convergeState({ roots, version: "999.0.0", logger: pino({ level: "silent" }), mayWrite: true, documents: [], steps: [gpuPauseStep] });
    await boot();
    return { boot, pause: fileGpuPause(roots.history), history: roots.history, settings: () => readFile(path, "utf8") };
};

afterEach(() => {
    clearNewestRun();
    resetStateStatus();
});

// (2026-12-21) An earlier release kept the pause in settings.json, where it read as the owner's choice.
test("a pause an earlier release wrote into the settings still stands, and one resumed since does not come back", async () => {
    const file = JSON.stringify({ workspaceMap: true, gpu: { shells: "all", pausedFor: REASON } });
    const sandbox = await booted(file);
    expect(await sandbox.pause.reason()).toBe(REASON);
    // The settings file is tracked, so the step leaves it as it is, and the next boot finds the pause there again.
    expect(await sandbox.settings()).toBe(file);
    await sandbox.pause.set(undefined);
    await sandbox.boot();
    expect(await sandbox.pause.reason()).toBeUndefined();
});

test("a sandbox whose GPU work was never paused keeps no file", async () => {
    for (const settings of [undefined, JSON.stringify({ gpu: { shells: "all" } }), "{ not json"]) {
        const sandbox = await booted(settings);
        await sandbox.pause.set(undefined);
        expect(await readFile(join(sandbox.history, gpuPauseDocument.path), "utf8").catch(() => undefined)).toBeUndefined();
        expect(await sandbox.pause.reason()).toBeUndefined();
    }
});

test("a pause and a resume are each heard once, and saying the same again is not", async () => {
    const { pause } = await booted(undefined);
    const heard = jest.fn();
    const unhear = pause.onSet(heard);
    await pause.set(REASON);
    await pause.set(REASON);
    await pause.set(undefined);
    expect(heard).toHaveBeenCalledTimes(2);
    unhear();
    await pause.set(REASON);
    expect(heard).toHaveBeenCalledTimes(2);
});
