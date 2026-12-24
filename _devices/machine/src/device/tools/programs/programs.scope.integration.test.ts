import { type ChildProcess, spawn } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { DeviceScopes } from "@intentic/sandbox-contract/schemas/capabilities";
import { ScopeError } from "../../policy.js";
import { sandboxRunsDir } from "./artifacts.js";
import { appStatus, appStop, startApp } from "./programs.js";
import { grantWith } from "../../device-testing.js";

// What app_start and app_stop may do under the device's switches. `suites` gives this run a throwaway HOME, so the runs
// folder is a temp one.

const SANDBOX = "https://sandbox-0a1b2c3d4e5f.example.dev";
const off: DeviceScopes = grantWith();
// The default card: "Run commands" on, "Run destructive commands" off.
const shellOnly: DeviceScopes = { ...off, shell: "on", roots: process.env["HOME"] ?? "/tmp" };
const programs: DeviceScopes = { ...off, programs: "on" };
const noScreen = () => {
    throw new Error("no desktop");
};

// A process no agent here holds a handle for, in a group of its own (any shell job, any detached app is one), and the
// signal that ends it.
const stranger = async (): Promise<{ readonly child: ChildProcess; readonly killedBy: Promise<string | null> }> => {
    const child = spawn("sleep", ["30"], { detached: true, stdio: "ignore" });
    const killedBy = new Promise<string | null>((done) => child.once("exit", (_code, signal) => done(signal)));
    await new Promise<void>((done) => child.once("spawn", () => done()));
    return { child, killedBy };
};

// apps.json as a previous agent process left it: a run it started, never seen to end (the machine rebooted, the agent was
// upgraded, it crashed).
const leftRecord = (pid: number, startedAt: string): string => {
    const runs = sandboxRunsDir(SANDBOX);
    const id = "server-0ld0ld";
    mkdirSync(runs, { recursive: true });
    writeFileSync(join(runs, "apps.json"), JSON.stringify([{ id, name: "server", program: join(runs, "server.sh"), args: [], cwd: runs, pid, startedAt, log: join(runs, "server.log") }]));
    return id;
};

test("app_start refuses a deleting command while 'Run destructive commands' is off", async () => {
    const victim = join(process.env["HOME"] ?? "/tmp", "precious");
    mkdirSync(join(victim, "nested"), { recursive: true });
    writeFileSync(join(victim, "nested", "thesis.docx"), "years of work");

    // Directly and through a shell alike.
    await expect(startApp({ program: "rm", args: ["-rf", victim] }, shellOnly, SANDBOX)).rejects.toBeInstanceOf(ScopeError);
    await expect(startApp({ program: "/bin/sh", args: ["-c", `rm -rf ${victim}`] }, shellOnly, SANDBOX)).rejects.toBeInstanceOf(ScopeError);
    await expect(startApp({ program: "pwsh", args: ["-Command", `Remove-Item -Recurse -Force ${victim}`] }, shellOnly, SANDBOX)).rejects.toBeInstanceOf(ScopeError);
    expect(existsSync(victim)).toBe(true);

    // With the switch on, it is the owner's call, and it runs.
    const said = await startApp({ program: "rm", args: ["-rf", victim] }, { ...shellOnly, destructive: "on" }, SANDBOX);
    expect(said).toContain("exited with code 0");
    expect(existsSync(victim)).toBe(false);
});

test("app_start refuses `ic sandbox …` and `docker stop <a sandbox>` while 'Manage sandboxes on this device' is off, as the sandbox tools do", async () => {
    await expect(startApp({ program: "/home/me/.intentic/bin/ic", args: ["sandbox", "update"] }, shellOnly, SANDBOX)).rejects.toThrow(/Manage sandboxes on this device/);
    await expect(startApp({ program: "docker", args: ["stop", "intentic-sandbox-work"] }, shellOnly, SANDBOX)).rejects.toThrow(ScopeError);
    // With it on, the program is started; this machine has no `ic`, which is a failure to start, not a refusal.
    const failure = await startApp({ program: "ic", args: ["sandbox", "list"] }, { ...shellOnly, sandboxes: "on" }, SANDBOX).catch((error: unknown) => error);
    expect(failure).not.toBeInstanceOf(ScopeError);
});

test("app_stop on a run recorded before an agent restart leaves alone the unrelated process that now holds that pid", async () => {
    const { child, killedBy } = await stranger();
    const id = leftRecord(child.pid ?? 0, "2026-10-01T00:00:00.000Z");
    // The pid is alive, but its process began long after the run did: it is somebody else's now. The run reads ended...
    expect(await appStatus(id, programs, SANDBOX, noScreen)).toContain("ended (its exit code is unknown");
    // ...and stopping it signals nothing: the first signal to reach the process is the SIGTERM sent here.
    expect(await appStop(id, true, programs, SANDBOX)).toContain("is not running");
    child.kill("SIGTERM");
    expect(await killedBy).toBe("SIGTERM");
});

test("a run an earlier agent started whose pid still holds that very process is still stopped", async () => {
    const { child, killedBy } = await stranger();
    const id = leftRecord(child.pid ?? 0, new Date().toISOString());
    expect(await appStatus(id, programs, SANDBOX, noScreen)).toContain(`running, pid ${child.pid}`);
    expect(await appStop(id, true, programs, SANDBOX)).toContain(`Stopped ${id}`);
    expect(await killedBy).toBe("SIGKILL");
});
