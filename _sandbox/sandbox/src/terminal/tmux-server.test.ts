import { missingProgramError } from "@intentic/testing/real-failures";
import { jailedDefaultCommand } from "./shell-jail.js";
import { isNoTmuxServer, isNoTmuxTarget, withoutHeldNames, withTerminalPath } from "./tmux-server.js";

// The stderr tmux 3.5a writes for each case, carried on execFile's rejection the way a real call carries it.
const exited = (stderr: string): Error => Object.assign(new Error("Command failed: tmux list-panes -a"), { code: 1, stderr });

test("no server, no socket and no tmux binary all mean no sessions", async () => {
    expect(isNoTmuxServer(exited("no server running on /tmp/tmux-0/default\n"))).toBe(true);
    expect(isNoTmuxServer(exited("error connecting to /tmp/tmux-0/default (No such file or directory)\n"))).toBe(true);
    expect(isNoTmuxServer(await missingProgramError("intentic-no-such-tmux"))).toBe(true);
});

// The pinned server between boot and the first terminal: alive, empty, and answering every lookup this way. Read as a
// failure, it kept the boot restore from starting dockerd and the local model server.
test("a running server that holds no session means no sessions too", () => {
    expect(isNoTmuxServer(exited("no current target\n"))).toBe(true);
});

test("a listing that failed for any other reason is not an empty answer", () => {
    expect(isNoTmuxServer(exited("error connecting to /tmp/tmux-0/default (Permission denied)\n"))).toBe(false);
    expect(isNoTmuxServer(Object.assign(new Error("spawn tmux EAGAIN"), { code: "EAGAIN" }))).toBe(false);
    expect(isNoTmuxServer(Object.assign(new Error("Command failed: tmux list-panes -a"), { killed: true, signal: "SIGTERM", stderr: "" }))).toBe(false);
    expect(isNoTmuxServer(new TypeError("stdout.split is not a function"))).toBe(false);
});

// A lookup by name on a server that holds other sessions: 3.5a names a window even for a `-t =session` lookup.
test("a named session or window that is not there is no target, and so is no server", () => {
    expect(isNoTmuxTarget(exited("can't find window: agent-abcd1234\n"))).toBe(true);
    expect(isNoTmuxTarget(exited("can't find session: agent-abcd1234\n"))).toBe(true);
    expect(isNoTmuxTarget(exited("no server running on /tmp/tmux-0/default\n"))).toBe(true);
    expect(isNoTmuxServer(exited("can't find window: agent-abcd1234\n"))).toBe(false);
});

test("a lookup that failed for any other reason is not a missing target", () => {
    expect(isNoTmuxTarget(exited("error connecting to /tmp/tmux-0/default (Permission denied)\n"))).toBe(false);
    expect(isNoTmuxTarget(new TypeError("stdout.split is not a function"))).toBe(false);
});

// netd's terminal client has no SSH_AUTH_SOCK: left on update-environment, every session it made would unset the owner's
// ssh agent socket the server's own environment gives each pane.
test("withoutHeldNames drops the server-held names from update-environment, and says when there is nothing to drop", () => {
    const list = "DISPLAY\nKRB5CCNAME\nSSH_ASKPASS\nSSH_AUTH_SOCK\nSSH_AGENT_PID\nSSH_CONNECTION\nWINDOWID\nXAUTHORITY\n";
    expect(withoutHeldNames(list, ["SSH_AUTH_SOCK"])).toEqual(["DISPLAY", "KRB5CCNAME", "SSH_ASKPASS", "SSH_AGENT_PID", "SSH_CONNECTION", "WINDOWID", "XAUTHORITY"]);
    expect(withoutHeldNames("DISPLAY\nXAUTHORITY\n", ["SSH_AUTH_SOCK"])).toBeUndefined();
    expect(withoutHeldNames(list, [])).toBeUndefined();
});

const PATH_FILE = "/run/intentic/terminal/extension-path";

test("the image's plain shell line is wrapped once, reading the extensions' dirs as each shell starts", () => {
    const line = withTerminalPath("zsh", PATH_FILE);
    expect(line).toBe(`env PATH="$(cat ${PATH_FILE} 2>/dev/null)$PATH" zsh`);
    expect(withTerminalPath(line ?? "", PATH_FILE)).toBeUndefined();
    expect(withTerminalPath("/usr/bin/fish --login", PATH_FILE)).toBe(`env PATH="$(cat ${PATH_FILE} 2>/dev/null)$PATH" /usr/bin/fish --login`);
});

test("a line env cannot stand in front of is left alone: tmux's own default, the jail's, an owner's compound one", () => {
    expect(withTerminalPath("", PATH_FILE)).toBeUndefined();
    expect(withTerminalPath(jailedDefaultCommand("zsh", { args: "/run/intentic/shell-jail/args" }), PATH_FILE)).toBeUndefined();
    expect(withTerminalPath("cd /srv && zsh", PATH_FILE)).toBeUndefined();
    expect(withTerminalPath("FOO=1 zsh", PATH_FILE)).toBeUndefined();
});

// The jail wraps whatever line it finds, so a line wrapped first reaches the jailed shell too, after `exec` and bwrap's `--`.
test("the jail built over the wrapped line starts both its shells through env", () => {
    const jailed = jailedDefaultCommand(withTerminalPath("zsh", PATH_FILE) ?? "", { args: "/run/intentic/shell-jail/args" });
    expect(jailed).toContain(`exec env PATH="$(cat ${PATH_FILE} 2>/dev/null)$PATH" zsh;;`);
    expect(jailed).toContain(`-- env PATH="$(cat ${PATH_FILE} 2>/dev/null)$PATH" zsh 3<`);
});
