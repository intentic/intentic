import { execFile } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { pollUntil } from "@intentic/base/async";
import { createLogger } from "../logger.js";
import { adoptTmuxServer, isNoTmuxServer, isNoTmuxTarget, pinTmuxServer, prepareTmuxServer, withTerminalPath } from "./tmux-server.js";

// Runs against a real tmux server (src/testing/tmux-fence.ts's private `-S` shim), exercising the pin and proving the
// fence: nothing here can reach the daemon's socket even though every call is bare `tmux`.

const execFileAsync = promisify(execFile);
const tmux = async (...args: string[]): Promise<string> => (await execFileAsync("tmux", args)).stdout.trim();
const logger = createLogger({ logLevel: "silent", logPretty: false, historyRoot: "" });

test("the pin leaves a server running with no sessions, which is what stops anything else from forking one", async () => {
    await pinTmuxServer(logger);

    // `exit-empty off` stops tmux exiting when its last session dies, which would fork a fresh server on next use.
    expect(await tmux("show-options", "-gv", "exit-empty")).toBe("off");
    // The holder was fork scaffolding and must not survive as a phantom terminal in the panel's list.
    await expect(execFileAsync("tmux", ["has-session", "-t", "=intentic-server-pin"])).rejects.toThrow();
    // Alive with nothing in it: `display -p` only answers when a server is behind it.
    expect(Number(await tmux("display", "-p", "#{pid}"))).toBeGreaterThan(0);
    expect(await tmux("list-sessions", "-F", "#{session_name}").catch(() => "")).toBe("");
});

test("a second pin is a no-op rather than an error, so a daemon restart inside a live container is safe", async () => {
    await pinTmuxServer(logger);
    const first = await tmux("display", "-p", "#{pid}");
    await pinTmuxServer(logger);

    // Same server: `new-session -A` attached instead of erroring; nothing forked a second one.
    expect(await tmux("display", "-p", "#{pid}")).toBe(first);
});

// The pinned, empty server is what every reader sees until the first terminal opens; each listing must read it as no
// sessions rather than as a failed question.
test("the pinned server's answers to a listing and to an exact target both read as no sessions", async () => {
    await pinTmuxServer(logger);

    for (const args of [
        ["list-panes", "-a", "-F", "#{session_name}"],
        ["list-panes", "-s", "-t", "=panel-docker:", "-F", "#{pane_pid}"],
    ]) {
        const failure: unknown = await execFileAsync("tmux", args).then(
            () => undefined,
            (error: unknown) => error,
        );
        expect(isNoTmuxServer(failure)).toBe(true);
    }
});

// A server holding other sessions answers a lookup of one it lacks with its own words, which only isNoTmuxTarget reads
// as gone: a session's panes to end (managed-processes.ts), a pane to read (pane-door.ts).
test("a running server's answer for a session it does not hold is no target, and not no server", async () => {
    await pinTmuxServer(logger);
    await tmux("new-session", "-d", "-s", "intentic-target-probe");
    try {
        const failure: unknown = await execFileAsync("tmux", ["list-panes", "-s", "-t", "=panel-not-there:", "-F", "#{pane_pid}"]).then(
            () => undefined,
            (error: unknown) => error,
        );
        expect(isNoTmuxTarget(failure)).toBe(true);
        expect(isNoTmuxServer(failure)).toBe(false);
    } finally {
        await tmux("kill-session", "-t", "=intentic-target-probe");
    }
});

// 2026-12-07: the pinned server died mid-run and a panel forked the next one with tmux's defaults, so SSH_AUTH_SOCK was
// back on update-environment and every terminal netd opened had it unset: `git push` over ssh failed with no agent.
test("a server forked again after the pin is adopted: kept alive, the ssh agent held, the session from netd keeps it", async () => {
    await tmux("kill-server").catch(() => undefined);
    // A stranger's fork: tmux's defaults, as a panel or netd's terminal starts it.
    await tmux("new-session", "-d", "-s", "stranger");
    expect(await tmux("show-options", "-gv", "exit-empty")).toBe("on");
    const pid = Number(await tmux("display", "-p", "#{pid}"));

    await adoptTmuxServer(logger, pid, { SSH_AUTH_SOCK: "/run/intentic/ssh/owner.sock" });

    expect(await tmux("show-options", "-gv", "exit-empty")).toBe("off");
    expect(await tmux("show-environment", "-g", "SSH_AUTH_SOCK")).toBe("SSH_AUTH_SOCK=/run/intentic/ssh/owner.sock");
    expect((await tmux("show-options", "-gv", "update-environment")).split("\n")).not.toContain("SSH_AUTH_SOCK");
    // A client without the socket (netd's) makes a session: the server's socket still reaches its panes.
    const { SSH_AUTH_SOCK: _socket, ...withoutSocket } = process.env;
    await execFileAsync("tmux", ["new-session", "-d", "-s", "from-netd"], { env: withoutSocket });
    // Unset there would print `-SSH_AUTH_SOCK`; no entry at all is what lets the server's own reach the pane.
    await expect(tmux("show-environment", "-t", "=from-netd", "SSH_AUTH_SOCK")).rejects.toThrow();
    await tmux("kill-session", "-t", "=stranger");
    await tmux("kill-session", "-t", "=from-netd");
    // Emptied, it stays: the next client finds this server, not a fresh one with the defaults.
    expect(Number(await tmux("display", "-p", "#{pid}"))).toBe(pid);
});

test("a variable tmux will not set keeps none of the others back, and is named", async () => {
    await tmux("kill-server").catch(() => undefined);
    await tmux("new-session", "-d", "-s", "intentic-holder-probe");
    const said: unknown[] = [];
    try {
        // tmux takes no name with a "=" in it, and drops whatever follows a command that fails.
        await prepareTmuxServer({ warn: (context: unknown) => said.push(context) } as unknown as typeof logger, { "NOT=A NAME": "x", SSH_AUTH_SOCK: "/run/intentic/ssh/owner.sock" });
        expect(await tmux("show-environment", "-g", "SSH_AUTH_SOCK")).toBe("SSH_AUTH_SOCK=/run/intentic/ssh/owner.sock");
        expect(said).toEqual([expect.objectContaining({ name: "NOT=A NAME" })]);
    } finally {
        await tmux("kill-server").catch(() => undefined);
    }
});

// 2026-12-08: `winapp --help` in the owner's terminal said "command not found" while an agent ran it. tmux hands a new
// pane its creating client's PATH (netd's, fixed when netd started), over the server's environment; the server's line
// for a session made without a command is what the daemon can still change.
test("a person's new terminal finds the enabled extensions' dirs ahead of its client's PATH, as they stand when it opens", async () => {
    await tmux("kill-server").catch(() => undefined);
    const dir = mkdtempSync(join(tmpdir(), "terminal-path-"));
    const file = join(dir, "extension-path");
    const seen = join(dir, "seen");
    // Stands in for the image's `zsh`: a plain command, which writes down the PATH its pane started with.
    const shell = join(dir, "shell");
    writeFileSync(shell, `#!/bin/sh\nprintf '%s\\n' "$PATH" >> ${JSON.stringify(seen)}\nexec sleep 60\n`, { mode: 0o755 });
    await tmux("new-session", "-d", "-s", "intentic-holder-probe");
    await tmux("set-option", "-g", "default-command", shell);
    // As capabilities/extension-inventory/terminal-path-sync.ts writes it: each dir with its separator.
    await writeFile(file, "/opt/extensions/discord/bin:/srv/workspace-extensions/windows-apps/bin:");

    await prepareTmuxServer(logger, {}, file);
    await prepareTmuxServer(logger, {}, file);
    expect(await tmux("show-options", "-gv", "default-command")).toBe(withTerminalPath(shell, file) ?? "");

    // A client of its own PATH, as netd's control client is: the pane gets that, with the file's dirs in front.
    const client = { ...process.env, PATH: `/client-only/bin:${process.env["PATH"] ?? ""}` };
    const lines = async (): Promise<string[]> => (await readFile(seen, "utf8").catch(() => "")).split("\n").filter((line) => line !== "");
    const opened = async (session: string, count: number): Promise<string | undefined> => {
        await execFileAsync("tmux", ["new-session", "-d", "-s", session], { env: client });
        await pollUntil(async () => (await lines()).length >= count, { intervalMs: 20, timeoutMs: 5_000 });
        return (await lines())[count - 1];
    };
    try {
        expect(await opened("person-1", 1)).toBe(`/opt/extensions/discord/bin:/srv/workspace-extensions/windows-apps/bin:${client.PATH}`);
        // An extension switched off: the next terminal no longer has its dir.
        await writeFile(file, "/opt/extensions/discord/bin:");
        expect(await opened("person-2", 2)).toBe(`/opt/extensions/discord/bin:${client.PATH}`);
        await writeFile(file, "");
        expect(await opened("person-3", 3)).toBe(client.PATH);
    } finally {
        await tmux("kill-server").catch(() => undefined);
    }
});
