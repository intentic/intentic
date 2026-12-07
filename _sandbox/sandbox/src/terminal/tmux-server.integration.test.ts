import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { createLogger } from "../logger.js";
import { adoptTmuxServer, isNoTmuxServer, isNoTmuxTarget, pinTmuxServer, tmuxServerLeaked } from "./tmux-server.js";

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

// This process forked the server, so they share a namespace and the check must stay quiet; it only flags a server the
// daemon did not fork.
test("a server forked from here reports no namespace leak", async () => {
    await pinTmuxServer(logger);

    expect(await tmuxServerLeaked()).toBeUndefined();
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
