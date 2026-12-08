import { execFile } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { stubEnv, unstubAllEnvs, waitFor } from "@intentic/testing/bun";
import { createLogger } from "../../logger.js";
import { statOf } from "../../seams/session-processes.js";
import { forceQuitSession } from "./force-quit.js";
import { freshPanes } from "../pane-listing.js";
import { paneStates } from "../pane-state.js";
import { killTmuxSession } from "./session-kill.js";
import { createTerminalCloses } from "./terminal-close.js";
import { endTerminal } from "./terminal-end.js";
import { pinTmuxServer } from "../tmux-server.js";

// Closing, killing and force quitting against a real tmux server (src/fences/tmux-fence.ts's private `-S` shim) and
// real processes: what a terminal leaves running is read off /proc, not taken on the word of the code that ended it.

const execFileAsync = promisify(execFile);
const tmux = async (...args: string[]): Promise<string> => (await execFileAsync("tmux", args)).stdout.trim();
const logger = createLogger({ logLevel: "silent", logPretty: false, historyRoot: "" });
const ending = { stopPanel: () => {}, stopService: () => {}, logger };

const hasSession = (name: string): Promise<boolean> =>
    execFileAsync("tmux", ["has-session", "-t", `=${name}`]).then(
        () => true,
        () => false,
    );

// Running, as opposed to gone or a zombie nobody has reaped yet (a reparented child's reaper may be slow, or absent).
const alive = (pid: number): boolean => {
    const stat = existsSync(`/proc/${pid}/stat`) ? readFileSync(`/proc/${pid}/stat`, "utf8") : "";
    const state = stat.slice(stat.lastIndexOf(")") + 1).trim()[0];
    return state !== undefined && state !== "Z" && state !== "X";
};

const pidIn = async (file: string): Promise<number> =>
    waitFor(
        () => {
            const pid = Number(readFileSync(file, "utf8").trim());
            if (!Number.isInteger(pid) || pid <= 0) {
                throw new Error(`no pid in ${file} yet`);
            }
            return pid;
        },
        { timeout: 5_000 },
    );

const closeAtOf = async (name: string): Promise<number | undefined> => paneStates((await freshPanes()).stdout).get(name)?.closeAt;

beforeAll(async () => {
    // tmux's pane listing must keep its tab separators even when the daemon has a non-UTF-8 locale.
    stubEnv("LC_ALL", "C");
    await pinTmuxServer(logger);
});
afterAll(unstubAllEnvs);

test("a killed session takes along what ignored its hangup, SIGTERM first and SIGKILL after the grace", async () => {
    const dir = mkdtempSync(join(tmpdir(), "session-kill-"));
    // A worker in a process group of its own, deaf to the hangup and to SIGTERM: only the ladder's SIGKILL reaches it.
    await tmux("new-session", "-d", "-s", "web-ladder", "bash", "-c", `set -m; (trap '' HUP TERM; exec sleep 300) & echo $! > ${dir}/worker; exec sleep 300`);
    const worker = await pidIn(join(dir, "worker"));

    await killTmuxSession("web-ladder", logger);
    expect(await hasSession("web-ladder")).toBe(false);
    // The answer came back before the ladder ended anything: the tab goes first.
    expect(alive(worker)).toBe(true);
    await waitFor(() => expect(alive(worker)).toBe(false), { timeout: 8_000, interval: 100 });
});

test("a closed terminal is marked and runs untouched until its deadline, then is ended", async () => {
    const dir = mkdtempSync(join(tmpdir(), "terminal-close-"));
    await tmux("new-session", "-d", "-s", "web-closing", "bash", "-c", `echo $$ > ${dir}/shell; exec sleep 300`);
    const shell = await pidIn(join(dir, "shell"));
    const closes = createTerminalCloses({ end: (session) => endTerminal(session, ending), logger, graceMs: 600 });

    const closeAt = await closes.close("web-closing");
    expect(await closeAtOf("web-closing")).toBe(closeAt);
    expect(alive(shell)).toBe(true);

    await waitFor(async () => expect(await hasSession("web-closing")).toBe(false), { timeout: 5_000, interval: 100 });
    await waitFor(() => expect(alive(shell)).toBe(false), { timeout: 5_000, interval: 100 });
});

test("a reopened terminal loses its mark and is never ended, also by a daemon that restarted since the close", async () => {
    await tmux("new-session", "-d", "-s", "web-undo", "sleep", "300");
    const closes = createTerminalCloses({ end: (session) => endTerminal(session, ending), logger, graceMs: 60_000 });
    try {
        await closes.close("web-undo");
        expect(await closes.reopen("web-undo")).toBe(true);
        expect(await closeAtOf("web-undo")).toBeUndefined();

        // Closed by one run, undone by the next: the mark on the session is all the second one has to go on.
        await closes.close("web-undo");
        const restarted = createTerminalCloses({ end: (session) => endTerminal(session, ending), logger });
        expect(await restarted.reopen("web-undo")).toBe(true);
        expect(await closeAtOf("web-undo")).toBeUndefined();
        expect(await hasSession("web-undo")).toBe(true);
    } finally {
        closes.forget("web-undo");
        await killTmuxSession("web-undo", logger);
    }
});

test("a restarted daemon ends a close whose deadline passed while it was down", async () => {
    await tmux("new-session", "-d", "-s", "web-overdue", "sleep", "300");
    await tmux("set-option", "-t", "=web-overdue:", "@intentic_close_at", String(Date.now() - 1_000));
    const restarted = createTerminalCloses({ end: (session) => endTerminal(session, ending), logger });

    await restarted.resume();
    await waitFor(async () => expect(await hasSession("web-overdue")).toBe(false), { timeout: 5_000, interval: 100 });
});

test("force quit kills the program in front and what it started, and spares the shell and its background job", async () => {
    const dir = mkdtempSync(join(tmpdir(), "force-quit-"));
    await tmux("new-session", "-d", "-s", "web-quit", "bash", "--norc", "--noprofile", "-i");
    const shell = Number(await tmux("display-message", "-p", "-t", "=web-quit:", "#{pane_pid}"));
    const type = async (line: string): Promise<void> => {
        await tmux("send-keys", "-t", "=web-quit:", "-l", line);
        await tmux("send-keys", "-t", "=web-quit:", "Enter");
    };
    const front = (): number | undefined => statOf(readFileSync(`/proc/${shell}/stat`, "utf8"))?.tpgid;
    try {
        await type(`sleep 301 & echo $! > ${dir}/background`);
        const background = await pidIn(join(dir, "background"));
        // In front: a script whose worker sits in a process group of its own, as a test runner's do.
        await type(`bash -c 'set -m; sleep 302 & echo $! > ${dir}/worker; wait'`);
        const worker = await pidIn(join(dir, "worker"));
        await waitFor(() => expect(front()).not.toBe(shell), { timeout: 5_000 });

        expect(await forceQuitSession("web-quit")).toEqual({ killed: true, command: "bash" });
        await waitFor(() => expect(alive(worker)).toBe(false), { timeout: 5_000 });
        expect(alive(background)).toBe(true);
        expect(alive(shell)).toBe(true);

        // Back at its prompt there is nothing in front to kill.
        await waitFor(() => expect(front()).toBe(shell), { timeout: 5_000 });
        expect(await forceQuitSession("web-quit")).toEqual({ killed: false });
        expect(await forceQuitSession("web-not-there")).toBeUndefined();
    } finally {
        await killTmuxSession("web-quit", logger);
    }
});
