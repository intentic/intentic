import { execFile, spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { waitFor } from "@intentic/testing/bun";
import { agentShellBusy } from "./agent-terminals.js";
import { PIPESTATUS_TRAP } from "./pane/command-file.js";

const execFileAsync = promisify(execFile);
// The sdk session id the tmux session is named off: agentSessionName takes its first eight characters.
const SESSION_ID = "abcd1234-0000-0000-0000-000000000000";

let dir = "";
const path = process.env["PATH"];
beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "agent-shell-"));
});
afterEach(async () => {
    process.env["PATH"] = path;
    await rm(dir, { recursive: true, force: true });
});

// `tmux` on PATH is a shim, since TMUX_TMPDIR is ignored by tmux 3.3a.
const shim = async (body: string): Promise<void> => {
    await writeFile(join(dir, "tmux"), `#!/usr/bin/env bash\n${body}\n`, { mode: 0o755 });
    process.env["PATH"] = `${dir}:${path ?? ""}`;
};

// Against a real tmux server on a socket of its own: a dead window beside a running one (remain-on-exit) needs a process.
test("a turn's shell is busy only while a command in its own session runs", async () => {
    const { stdout: binary } = await execFileAsync("sh", ["-c", "command -v tmux"]);
    await shim(`exec ${JSON.stringify(binary.trim())} -S ${JSON.stringify(join(dir, "sock"))} "$@"`);
    const tmux = (...args: string[]) => execFileAsync("tmux", args);
    try {
        // No server at all, then a server without this turn's session.
        expect(await agentShellBusy(SESSION_ID)).toBe(false);
        await tmux("new-session", "-d", "-s", "agent-99999999", "sleep 30");
        await tmux("set-option", "-g", "remain-on-exit", "on");
        expect(await agentShellBusy(SESSION_ID)).toBe(false);

        await tmux("new-session", "-d", "-s", "agent-abcd1234", "sleep 30");
        expect(await agentShellBusy(SESSION_ID)).toBe(true);
        await tmux("respawn-pane", "-k", "-t", "agent-abcd1234", "true");
        await waitFor(async () => expect(await agentShellBusy(SESSION_ID)).toBe(false));
    } finally {
        await tmux("kill-server");
    }
});

test("a tmux that could not be asked rejects rather than reading not busy", async () => {
    await shim(`echo "error connecting to /tmp/tmux-0/default (Permission denied)" >&2; exit 1`);
    await expect(agentShellBusy(SESSION_ID)).rejects.toThrow("Command failed");
});

// A real bash: which pipeline PIPESTATUS names inside an EXIT trap, and whether the trap disturbs the exit status, are
// properties of the shell, not of the string.
test("the pipeline trap leaves the last pipeline's statuses and the command's own exit status", () => {
    const file = join(dir, "pipestatus");
    const run = (command: string, env: NodeJS.ProcessEnv) => {
        const { status, stdout, stderr } = spawnSync("bash", ["-c", `${PIPESTATUS_TRAP}${command}`], { env: { PATH: path, ...env }, encoding: "utf8" });
        return { status, stdout, stderr };
    };
    for (const [command, status, stdout, statuses] of [
        ["echo out; false | true", 0, "out\n", "1 0 "],
        ["false | true; echo done | cat", 0, "done\n", "0 0 "],
        ["true | (exit 3)", 3, "", "0 3 "],
        ["exit 4", 4, "", undefined],
    ] as const) {
        expect(run(command, { INTENTIC_PIPESTATUS_FILE: file })).toEqual({ status, stdout, stderr: "" });
        if (statuses !== undefined) {
            expect(readFileSync(file, "utf8")).toBe(statuses);
        }
    }
    // No file named (the no-tmux fallback): the trap writes nowhere and says nothing.
    expect(run("false | true", {})).toEqual({ status: 0, stdout: "", stderr: "" });
});
