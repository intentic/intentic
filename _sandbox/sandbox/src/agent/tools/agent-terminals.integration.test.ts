import { execFile, spawn, spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { requires } from "@intentic/testing/requires";
import { agentScript, agentShellBusy } from "./agent-terminals.js";
import { PIPESTATUS_TRAP } from "./pane/command-file.js";

// Runs against a real tmux server: the dead-vs-running window distinction (remain-on-exit) needs a real process, not a
// stub.
// A `tmux` shim on PATH redirects to a private socket; TMUX_TMPDIR is ignored by tmux 3.3a.

const execFileAsync = promisify(execFile);
// ci-base carries procps (_tools/ci-base/Dockerfile), so CI always runs the pgrep case; a machine without it stands down.
const pgrep = requires(spawnSync("sh", ["-c", "command -v pgrep"]).status === 0, "procps (pgrep) on PATH");

let dir: string | undefined;
let path: string | undefined;

// One private tmux server per case; `tmux` on PATH is the shim, so the probe, fixtures and teardown reach the same
// socket.
const server = async (): Promise<{ tmux: (...args: string[]) => Promise<void> }> => {
    // Resolved before the shim replaces `tmux` on PATH: it needs the real binary's absolute path.
    const { stdout: binary } = await execFileAsync("sh", ["-c", "command -v tmux"]);
    dir = await mkdtemp(join(tmpdir(), "agent-shell-"));
    await writeFile(join(dir, "tmux"), `#!/usr/bin/env bash\nexec ${JSON.stringify(binary.trim())} -S ${JSON.stringify(join(dir, "sock"))} "$@"\n`, {
        mode: 0o755,
    });
    path = process.env["PATH"];
    process.env["PATH"] = `${dir}:${path ?? ""}`;
    return { tmux: async (...args: string[]) => void (await execFileAsync("tmux", args)) };
};

afterEach(async () => {
    if (dir === undefined) {
        return;
    }
    await execFileAsync("tmux", ["kill-server"]).catch(() => undefined);
    process.env["PATH"] = path ?? "";
    await rm(dir, { recursive: true, force: true });
    dir = undefined;
});

// The sdk session id the tmux session is named off: agentSessionName takes its first eight characters.
const SESSION_ID = "abcd1234-0000-0000-0000-000000000000";

const settle = async (until: () => Promise<boolean>): Promise<void> => {
    for (let attempt = 0; attempt < 100; attempt += 1) {
        if (await until()) {
            return;
        }
        await new Promise((resolve) => setTimeout(resolve, 20));
    }
};

test("a command still running in the turn's session is busy", async () => {
    const { tmux } = await server();
    await tmux("new-session", "-d", "-s", "agent-abcd1234", "sleep 30");

    expect(await agentShellBusy(SESSION_ID)).toBe(true);
});

test("a session whose commands have all finished is not busy", async () => {
    const { tmux } = await server();
    // Started only so `set-option -g` has a target; remain-on-exit must be set before the tracked window exits.
    await tmux("new-session", "-d", "-s", "boot", "sleep 30");
    await tmux("set-option", "-g", "remain-on-exit", "on");
    await tmux("new-session", "-d", "-s", "agent-abcd1234", "true");
    await settle(async () => !(await agentShellBusy(SESSION_ID)));

    expect(await agentShellBusy(SESSION_ID)).toBe(false);
});

// tmux exits non-zero when there is no session for the turn; that must count as not busy, like all-finished.
test("a turn that opened no shell is not busy", async () => {
    const { tmux } = await server();
    await tmux("new-session", "-d", "-s", "agent-99999999", "sleep 30");

    expect(await agentShellBusy(SESSION_ID)).toBe(false);
});

test("no tmux server at all is not busy", async () => {
    await server();

    expect(await agentShellBusy(SESSION_ID)).toBe(false);
});

// A tmux that failed some other way answered neither busy nor idle, so the check says so instead of reading idle.
test("a tmux that could not be asked rejects rather than reading not busy", async () => {
    await server();
    await writeFile(join(dir!, "tmux"), `#!/usr/bin/env bash\necho "error connecting to /tmp/tmux-0/default (Permission denied)" >&2\nexit 1\n`, {
        mode: 0o755,
    });

    await expect(agentShellBusy(SESSION_ID)).rejects.toThrow("Command failed");
});

// An id that sanitizes to nothing names no session.
test("an unnameable session id is not busy", async () => {
    await server();

    expect(await agentShellBusy("///")).toBe(false);
});

// A real bash: which pipeline PIPESTATUS names inside an EXIT trap, and whether the trap disturbs the exit status, are
// properties of the shell, not of the string.
test("the pipeline trap leaves the last pipeline's statuses and the command's own exit status", async () => {
    const scratch = await mkdtemp(join(tmpdir(), "pipestatus-"));
    const file = join(scratch, "pipestatus");
    const run = (command: string, env: NodeJS.ProcessEnv = { ...process.env, INTENTIC_PIPESTATUS_FILE: file }) => {
        const result = spawnSync("bash", ["-c", `${PIPESTATUS_TRAP}${command}`], { env, encoding: "utf8" });
        return { status: result.status, stdout: result.stdout, stderr: result.stderr, statuses: readFileSync(file, "utf8") };
    };
    try {
        expect(run("echo out; false | true")).toEqual({ status: 0, stdout: "out\n", stderr: "", statuses: "1 0 " });
        // Only the LAST pipeline is reported; an earlier one's failure is not.
        expect(run("false | true; echo done | cat")).toEqual({ status: 0, stdout: "done\n", stderr: "", statuses: "0 0 " });
        expect(run("yes | head -1").statuses).toBe("141 0 ");
        expect(run("true | (exit 3)").status).toBe(3);
        expect(run("exit 4").status).toBe(4);
        // No file named (the no-tmux fallback): the trap writes nowhere and says nothing.
        const bare = spawnSync("bash", ["-c", `${PIPESTATUS_TRAP}false | true`], { env: { PATH: process.env["PATH"] ?? "" }, encoding: "utf8" });
        expect({ status: bare.status, stderr: bare.stderr }).toEqual({ status: 0, stderr: "" });
    } finally {
        await rm(scratch, { recursive: true, force: true });
    }
});

// pgrep, never pkill: the same full-line match, without killing anything on a shared machine. The pane runs the
// agent's command from its file (`bash <file>`), so the shell running it names no pattern of its own; `bash -c`, which
// carried the words in its argv, matched itself.
test.skipIf(!pgrep.runs)(pgrep.title("a command run from its file finds its target and not the shell that names it"), async () => {
    const marker = `zz-self-match-${String(process.pid)}`;
    const target = spawn("bash", ["-c", `exec -a ${marker} sleep 30`], { stdio: "ignore" });
    const pid = String(target.pid);
    const scratch = await mkdtemp(join(tmpdir(), "self-match-"));
    try {
        await settle(async () => readFileSync(`/proc/${pid}/cmdline`, "utf8").startsWith(marker));
        const script = join(scratch, "agent");
        await writeFile(script, `pgrep -f ${marker}; echo end\n`);
        const lines = (argv: readonly string[]): string[] => spawnSync("bash", [...argv], { encoding: "utf8" }).stdout.trim().split("\n");
        expect(lines([script])).toEqual([pid, "end"]);
        expect(lines(["-c", `pgrep -f ${marker}; echo end`])).toEqual([pid, expect.any(String), "end"]);
    } finally {
        target.kill();
        await rm(scratch, { recursive: true, force: true });
    }
});

// 2026-11-19, the shinobi-society audit: a stray `python3 -` read the pane's terminal, which never ends, until the soft
// timeout moved it into tmux for good. Here stdin is a pipe nobody writes to or closes, as a pane's terminal is.
test("an agent's script reads end-of-input on stdin, not the terminal it runs on, and finishes at once", async () => {
    const scratch = await mkdtemp(join(tmpdir(), "agent-stdin-"));
    try {
        await writeFile(join(scratch, "agent"), `read -r line; echo "read exited $?"\n`);
        const shell = spawn("bash", ["-c", agentScript(join(scratch, "agent"))], { stdio: ["pipe", "pipe", "inherit"] });
        let out = "";
        shell.stdout.on("data", (chunk: Buffer) => {
            out += chunk.toString();
        });
        const code = await Promise.race([
            new Promise<number | null>((resolve) => shell.on("exit", resolve)),
            new Promise<string>((resolve) => setTimeout(() => resolve("still reading"), 3_000)),
        ]);
        shell.kill("SIGKILL");
        expect([code, out]).toEqual([0, "read exited 1\n"]);
    } finally {
        await rm(scratch, { recursive: true, force: true });
    }
});
