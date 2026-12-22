import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/* The watchdog end to end, in a process of its own: a loop that hangs is killed from the Worker, after one line on
   stderr, and a loop that keeps answering is not. Run with this test runner's own binary, the one the agent compiles to. */

// The child reads the workspace's packages from source, as this run does: their dist/ is built in some checkouts and
// missing in others (ci.yml's agents-aot builds none).
const evaluated = (source: string): string[] => ["--conditions=@intentic/src", "-e", source];

const script = (block: boolean): string => `
import { startWatchdog } from ${JSON.stringify(join(import.meta.dir, "watchdog.ts"))};
startWatchdog({ pingMs: 50, limitMs: 500 });
setTimeout(() => {
    if (${block}) { const end = Date.now() + 10_000; while (Date.now() < end) {} }
    process.stdout.write("survived\\n");
    process.exit(0);
}, ${block ? 100 : 1_500});
`;

const run = (block: boolean) => spawnSync(process.execPath, evaluated(script(block)), { encoding: "utf8", timeout: 20_000 });

// The kill's line, a pause before it named or not: with limits this short, a busy machine holds the whole process up for
// longer than a check is due, which the watchdog rightly calls a pause.
const STALLED = /event loop stalled for \d+ s(?: \(\d+ s after a pause of the whole agent\))?; exiting so the supervisor restarts the agent/;

test("a loop stuck past the limit is killed, after saying so", () => {
    const result = run(true);
    expect(result.signal).toBe("SIGKILL");
    expect(result.stdout).not.toContain("survived");
    expect(result.stderr).toMatch(STALLED);
});

// The agent's exit record is closed by the Worker itself, since the main thread never runs again to say why it went.
test("a loop killed for a stall leaves the reason in the exit record it was handed", () => {
    const path = join(mkdtempSync(join(tmpdir(), "watchdog-record-")), "last-exit.json");
    const result = spawnSync(
        process.execPath,
        evaluated(`
import { startWatchdog } from ${JSON.stringify(join(import.meta.dir, "watchdog.ts"))};
const dog = startWatchdog({ pingMs: 50, limitMs: 500 });
dog.record({ path: ${JSON.stringify(path)}, base: { pid: process.pid, version: "1.2.3", startedAt: "2026-10-11T08:00:00.000Z" } });
setTimeout(() => { const end = Date.now() + 10_000; while (Date.now() < end) {} }, 100);
`),
        { encoding: "utf8", timeout: 20_000 },
    );
    expect(result.signal).toBe("SIGKILL");
    // SAFETY: the Worker writes the record as JSON with these fields; toMatchObject below checks them.
    const record = JSON.parse(readFileSync(path, "utf8")) as { reason: string; version: string; detail: string };
    expect(record).toMatchObject({ reason: "watchdog", version: "1.2.3" });
    expect(record.detail).toMatch(STALLED);
});

test("a loop that keeps answering is left running, and the watchdog does not keep the process alive", () => {
    const result = run(false);
    expect({ status: result.status, stdout: result.stdout, stderr: result.stderr }).toEqual({ status: 0, stdout: "survived\n", stderr: "" });
});

// (2026-10-06) A process paused as a whole (a laptop asleep, a VM suspended, here SIGSTOP) wakes with the wall clock
// far past the last ping while its loop was never stuck: the Worker's first check after the pause must not read that
// as a hang. Three at once, since which thread's timer runs first after the pause is a race.
const pausable = `
import { startWatchdog } from ${JSON.stringify(join(import.meta.dir, "watchdog.ts"))};
startWatchdog({ pingMs: 200, limitMs: 1_000 });
process.stdout.write("ready\\n");
setTimeout(() => {
    process.stdout.write("survived\\n");
    process.exit(0);
}, 6_000);
`;

const pausedFor = async (ms: number): Promise<{ readonly signal: string | null; readonly stdout: string; readonly stderr: string }> => {
    const child = spawn(process.execPath, evaluated(pausable), { stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk: string) => {
        stderr += chunk;
    });
    const ready = new Promise<void>((resolve) => {
        child.stdout.on("data", (chunk: string) => {
            stdout += chunk;
            if (stdout.includes("ready")) {
                resolve();
            }
        });
    });
    const ended = new Promise<string | null>((resolve) => child.on("exit", (_code, signal) => resolve(signal)));
    await ready;
    await new Promise((resolve) => setTimeout(resolve, 500));
    child.kill("SIGSTOP");
    await new Promise((resolve) => setTimeout(resolve, ms));
    child.kill("SIGCONT");
    const signal = await ended;
    return { signal, stdout, stderr };
};

test("a process paused for longer than the limit is not killed when it wakes", async () => {
    const runs = await Promise.all([pausedFor(2_500), pausedFor(2_500), pausedFor(2_500)]);
    expect(runs.map(({ signal, stdout }) => ({ signal, survived: stdout.includes("survived") }))).toEqual([
        { signal: null, survived: true },
        { signal: null, survived: true },
        { signal: null, survived: true },
    ]);
    // SIGSTOP holds the monotonic clock's time too, which a Linux sleep does not: the line after the pause says freeze.
    if (process.platform === "linux") {
        for (const { stderr } of runs) {
            expect(stderr).toMatch(/watchdog: the agent was paused for \d+ s \(a sleep, a freeze, or the clock set forward; checking which\)/);
            expect(stderr).toMatch(/watchdog: the \d+ s pause from \S+ was not a sleep \(the monotonic clock, which stops while this machine sleeps, kept counting\): a freeze/);
        }
    }
}, 20_000);
