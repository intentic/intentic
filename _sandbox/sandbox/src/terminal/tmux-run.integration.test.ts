import { execFile } from "node:child_process";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { HISTORY_ROOT } from "@intentic/constants";
import { packageRoot } from "@intentic/constants/node";

// Runs the real bin/tmux-run with tmux and nsenter stubbed, pinning which namespace the wrapper's tmux client forks the
// server in. Passes without tmux or nsenter installed.

const execFileAsync = promisify(execFile);

const TMUX_RUN = join(packageRoot(import.meta.url), "bin", "tmux-run");

// Stub records argv to `calls`, answers pane-id/liveness/dead-pane queries, and (via nsenter) execs through so a hop
// leaves both an nsenter and tmux line; `plantStatus` writes STATUS_BYTES as the status file.
// PLANT_WAIT writes the daemon's input-wait marker beside the capture, as input-wait-follow.ts does for a pane at a prompt;
// PLANT_RELEASE its release marker, as an OpenCode turn that stops waiting on a background shell does (opencode-shell.ts).
const plantStatus = `for a in "$@"; do case "$a" in "bash "*/runner) p="\${a#bash }"; [ -n "\${STATUS_BYTES+x}" ] && printf '%s' "$STATUS_BYTES" > "\${p%/runner}/status"; [ -n "\${PLANT_WAIT+x}" ] && printf '%s\\n' "$PLANT_WAIT" > "\${p%/runner}/input-wait"; [ -n "\${PLANT_RELEASE+x}" ] && : > "\${p%/runner}/release" ;; esac; done\n`;

const stubs = async (): Promise<{ dir: string; calls: () => Promise<string[]> }> => {
    const dir = await mkdtemp(join(tmpdir(), "tmux-run-"));
    const log = join(dir, "calls");
    await writeFile(
        join(dir, "tmux"),
        `#!/usr/bin/env bash\nprintf 'tmux %s\\n' "$*" >> ${JSON.stringify(log)}\ncase "$1" in\n  new-session|new-window) ${plantStatus}    echo '%7' ;;\n  list-panes) echo '1 @3' ;;\n  display) if [ -n "\${PANE_ALIVE+x}" ]; then echo 0; else echo 1; fi ;;\nesac\nexit 0\n`,
        { mode: 0o755 },
    );
    await writeFile(join(dir, "nsenter"), `#!/usr/bin/env bash\nprintf 'nsenter %s\\n' "$1" >> ${JSON.stringify(log)}\nshift 2\nexec "$@"\n`, {
        mode: 0o755,
    });
    return { dir, calls: async () => (await readFile(log, "utf8").catch(() => "")).split("\n").filter(Boolean) };
};

const run = async (env: Record<string, string>): Promise<string[]> => {
    const { dir, calls } = await stubs();
    // What the wrapper reads of a turn's env is stripped from the inherited one, so "without the var" means absent, not
    // just unset: run from an agent's shell, its turn's owner stamped the prune's listing and the stub never answered it.
    const { INTENTIC_TMUX_NS: _ns, INTENTIC_TMUX_SOCKET: _socket, INTENTIC_PANES_SOCKET: _door, INTENTIC_TURN_OWNER: _owner, ...base } = process.env;
    await execFileAsync("bash", [TMUX_RUN, "agent-abc", "true", "probe"], {
        env: { ...base, PATH: `${dir}:${process.env["PATH"] ?? ""}`, INTENTIC_RUN_FILTER: "0", INTENTIC_RUN_SOFT_TIMEOUT_S: "0", ...env },
    }).catch(() => undefined);
    return calls();
};

test("every tmux call is made from the namespace INTENTIC_TMUX_NS names: the server a first call forks must be the daemon's, not the turn's", async () => {
    const calls = await run({ INTENTIC_TMUX_NS: "/proc/9/ns/mnt" });
    expect(calls).toContain("tmux kill-window -t @3");
    // Every tmux line is immediately preceded by the hop that carried it, including the dead-window sweep.
    for (const [index, call] of calls.entries()) {
        if (call.startsWith("tmux ")) {
            expect(calls[index - 1]).toBe("nsenter --mount=/proc/9/ns/mnt");
        }
    }
});

test("a fenced turn's sandbox names its own tmux socket: every call goes to that server and none hops to the daemon's namespace", async () => {
    // Both set, as an anchored turn's env could carry: the sandbox's own server wins, since its user could not hop anyway
    // and the shared server is the one place it must not start a pane.
    const socket = `${HISTORY_ROOT}/overlays/c/sandbox-1/tmux/default`;
    const calls = await run({ INTENTIC_TMUX_SOCKET: socket, INTENTIC_TMUX_NS: "/proc/9/ns/mnt" });
    const tmux = calls.filter((call) => call.startsWith("tmux "));
    expect(tmux).not.toHaveLength(0);
    for (const call of tmux) {
        expect(call.startsWith(`tmux -S ${socket} `)).toBe(true);
    }
    expect(calls.some((call) => call.startsWith("nsenter"))).toBe(false);
});

test("without the var the wrapper talks to tmux directly: the daemon's own runner and an unisolated turn are already where the server belongs", async () => {
    const calls = await run({});
    expect(calls.filter((call) => call.startsWith("tmux "))).not.toHaveLength(0);
    expect(calls.some((call) => call.startsWith("nsenter"))).toBe(false);
});

// The wrapper's `exit $code` turns any non-numeric status into bash's own exit 2, indistinguishable from the command
// truly failing. The status write is a rename, so the file is never read half-made.
const statusProbe = async (bytes: string): Promise<number> => {
    const { dir } = await stubs();
    const { INTENTIC_TMUX_NS: _inherited, ...base } = process.env;
    const failure = await execFileAsync("bash", [TMUX_RUN, "agent-status", "true", "probe"], {
        env: {
            ...base,
            PATH: `${dir}:${process.env["PATH"] ?? ""}`,
            INTENTIC_RUN_FILTER: "0",
            INTENTIC_RUN_SOFT_TIMEOUT_S: "0",
            STATUS_BYTES: bytes,
        },
    }).then(
        () => ({ code: 0, stderr: "" }),
        (error: { code?: number; stderr?: string }) => ({ code: error.code ?? -1, stderr: error.stderr ?? "" }),
    );
    // bash's own complaint about a bad argument is the tell that the value reached `exit` unchecked.
    expect(failure.stderr).not.toContain("numeric argument required");
    return failure.code;
};

test("a status file that is empty or not a number exits 1, the honest failure, rather than bash's invented 2", async () => {
    expect(await statusProbe("")).toBe(1);
    expect(await statusProbe("not-a-number")).toBe(1);
});

// A foreground command at a prompt returns as soon as the daemon marks it, not at its soft timeout: the pane stays alive
// and never publishes a status here, so only the marker can end the wait before the minute is up.
test("a command the daemon marks as waiting for input comes back at once, naming what waits, while it runs on in its pane", async () => {
    const { dir } = await stubs();
    const { INTENTIC_TMUX_NS: _inherited, ...base } = process.env;
    const started = Date.now();
    const { stdout } = await execFileAsync("bash", [TMUX_RUN, "agent-wait", "true", "probe"], {
        env: {
            ...base,
            PATH: `${dir}:${process.env["PATH"] ?? ""}`,
            INTENTIC_RUN_FILTER: "0",
            INTENTIC_RUN_SOFT_TIMEOUT_S: "60",
            PANE_ALIVE: "1",
            PLANT_WAIT: "npm exec eslint src/a.vue (pid 4242)",
        },
    });
    // Far under the 60 s soft timeout: the marker, not the clock, ended the wait.
    expect(Date.now() - started).toBeLessThan(30_000);
    expect(stdout).toContain("\n--- waiting for input: npm exec eslint src/a.vue (pid 4242)\n--- command still running in tmux window probe · output so far: ");
});

// 2026-11-17, the shinobi-society audit: an OpenCode shell its turn stopped waiting on was removed, and the TERM that sent
// this wrapper took its pane down too. Asked back, it returns as at its soft timeout, the pane left running for the job.
test("a command the daemon asks back comes back at once as still running, and its pane is left to run on", async () => {
    const { dir, calls } = await stubs();
    const { INTENTIC_TMUX_NS: _inherited, ...base } = process.env;
    const started = Date.now();
    const { stdout } = await execFileAsync("bash", [TMUX_RUN, "agent-release", "true", "probe"], {
        env: {
            ...base,
            PATH: `${dir}:${process.env["PATH"] ?? ""}`,
            INTENTIC_RUN_FILTER: "0",
            INTENTIC_RUN_SOFT_TIMEOUT_S: "60",
            PANE_ALIVE: "1",
            PLANT_RELEASE: "1",
        },
    });
    expect(Date.now() - started).toBeLessThan(30_000);
    expect(stdout).toContain("\n--- command still running in tmux window probe · output so far: ");
    expect(stdout).not.toContain("waiting for input");
    // The run's own pane (%7, the stub's answer to new-window) is never taken down; the prune of dead windows (@3, the
    // stub's list-panes answer) may run, and does wherever no turn owner is stamped first (CI).
    expect((await calls()).some((call) => call.startsWith("tmux kill-window -t %7"))).toBe(false);
});

// (2026-12-25) A saturated disk made ordinary calls outrun the soft timeout three times as often as a free one.
test("time the sandbox stood still on its disk is left out of the soft timeout, up to twice itself, but not of a timeout the call named", async () => {
    const { dir } = await stubs();
    const { INTENTIC_TMUX_NS: _inherited, ...base } = process.env;
    const pressure = join(dir, "io.pressure");
    let total = 5_000_000;
    const write = (): Promise<void> => writeFile(pressure, `some avg10=90.00 avg60=80.00 avg300=70.00 total=${String(total * 2)}\nfull avg10=90.00 avg60=80.00 avg300=70.00 total=${String(total)}\n`);
    await write();
    const cameBackAfter = async (args: readonly string[] = ["agent-stall", "true", "probe"]): Promise<number> => {
        const started = Date.now();
        const { stdout } = await execFileAsync("bash", [TMUX_RUN, ...args], {
            env: { ...base, PATH: `${dir}:${process.env["PATH"] ?? ""}`, INTENTIC_RUN_FILTER: "0", INTENTIC_RUN_SOFT_TIMEOUT_S: "1", INTENTIC_IO_PRESSURE: pressure, PANE_ALIVE: "1" },
        });
        expect(stdout).toContain("command still running in tmux window");
        return Date.now() - started;
    };
    // Written before the run, the count is only where it starts.
    const free = await cameBackAfter();
    // Every moment of it stalled: the 1 s timeout and twice as long again, no more.
    const stalling = setInterval(() => {
        total += 100_000;
        void write();
    }, 100);
    const stalled = await cameBackAfter();
    // The Bash hook's call: its line in a file, the timeout the call named in `soft` beside it.
    await writeFile(join(dir, "line"), "true");
    await writeFile(join(dir, "soft"), "1\n");
    const named = await cameBackAfter(["-f", join(dir, "line"), "agent-stall"]);
    clearInterval(stalling);
    expect(free).toBeLessThan(2_500);
    expect(stalled).toBeGreaterThanOrEqual(2_900);
    expect(named).toBeLessThan(2_500);
});

// 2026-10-16..10-26: 244 reads of the pane log this line used to name, many answered "No such file or directory": the
// pane log is first written when the pane prints, and the hourly prune keeps only the newest 200 under terminals/. The
// line names the run's own capture, which tee opens before the command starts and which lives on with the run's dir.
test("a command that outlives its window names its run's own capture to read, never the pane log the prune may take", async () => {
    const { dir } = await stubs();
    const { INTENTIC_TMUX_NS: _inherited, ...base } = process.env;
    const { stdout } = await execFileAsync("bash", [TMUX_RUN, "agent-soft", "true", "probe"], {
        env: {
            ...base,
            PATH: `${dir}:${process.env["PATH"] ?? ""}`,
            INTENTIC_RUN_FILTER: "0",
            INTENTIC_RUN_SOFT_TIMEOUT_S: "1",
            INTENTIC_TERMINAL_LOGS_DIR: join(dir, "terminals"),
            PANE_ALIVE: "1",
        },
    });
    const named = /--- command still running in tmux window probe · output so far: (\S+)\n/u.exec(stdout)?.[1];
    expect(named).toMatch(/\/intentic-run-[^/]+\/out$/u);
    expect(named?.startsWith(join(dir, "terminals"))).toBe(false);
});
