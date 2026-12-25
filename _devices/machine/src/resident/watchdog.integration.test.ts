import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/* The watchdog end to end, in a process of its own: a loop that hangs is killed from the Worker, after one line on
   stderr, and a loop that keeps answering is not. Run with this test runner's own binary, the one the agent compiles to. */

const run = (body: string) =>
    spawnSync(
        process.execPath,
        // The child reads the workspace's packages from source, as this run does: their dist/ is missing in some checkouts.
        ["--conditions=@intentic/src", "-e", `import { startWatchdog } from ${JSON.stringify(join(import.meta.dir, "watchdog.ts"))};\n${body}`],
        { encoding: "utf8", timeout: 20_000 },
    );

// The kill's line, a pause before it named or not: with limits this short, a busy machine holds the whole process up for
// longer than a check is due, which the watchdog rightly calls a pause.
const STALLED = /event loop stalled for \d+ s(?: \(\d+ s after a pause of the whole agent\))?; exiting so the supervisor restarts the agent/;

// The agent's exit record is closed by the Worker itself, since the main thread never runs again to say why it went.
test("a loop stuck past the limit is killed, after saying so on stderr and in the exit record it was handed", () => {
    const path = join(mkdtempSync(join(tmpdir(), "watchdog-record-")), "last-exit.json");
    const result = run(`
const dog = startWatchdog({ pingMs: 50, limitMs: 500 });
dog.record({ path: ${JSON.stringify(path)}, base: { pid: process.pid, version: "1.2.3", startedAt: "2026-10-11T08:00:00.000Z" } });
setTimeout(() => { for (;;) {} }, 100);
`);
    expect(result.signal).toBe("SIGKILL");
    expect(result.stderr).toMatch(STALLED);
    // SAFETY: the Worker writes the record as JSON with these fields; toMatchObject below checks them.
    const record = JSON.parse(readFileSync(path, "utf8")) as { detail: string };
    expect(record).toMatchObject({ reason: "watchdog", version: "1.2.3" });
    expect(record.detail).toMatch(STALLED);
});

test("the watchdog of a loop that keeps answering does not keep the process alive", () => {
    const result = run(`startWatchdog({ pingMs: 50 }); setTimeout(() => process.stdout.write("done\\n"), 300);`);
    expect({ status: result.status, stdout: result.stdout }).toEqual({ status: 0, stdout: "done\n" });
});
