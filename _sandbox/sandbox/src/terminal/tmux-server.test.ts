import { missingProgramError } from "@intentic/testing/real-failures";
import { jailedDefaultCommand } from "./shell-jail.js";
import { isNoTmuxServer, isNoTmuxTarget, withTerminalPath } from "./tmux-server.js";

// The stderr tmux 3.5a writes for each case, carried on execFile's rejection the way a real call carries it.
const exited = (stderr: string): Error => Object.assign(new Error("Command failed: tmux list-panes -a"), { code: 1, stderr });

// "no current target" is the pinned server between boot and the first terminal: read as a failure, it kept the boot
// restore from starting dockerd and the local model server. A failed question must never read as "nothing is running".
test.each<[string, unknown, { server: boolean; target: boolean }]>([
    ["no server", exited("no server running on /tmp/tmux-0/default\n"), { server: true, target: true }],
    ["no socket", exited("error connecting to /tmp/tmux-0/default (No such file or directory)\n"), { server: true, target: true }],
    ["no tmux binary", await missingProgramError("intentic-no-such-tmux"), { server: true, target: true }],
    ["a server holding no session", exited("no current target\n"), { server: true, target: true }],
    ["a window it lacks", exited("can't find window: agent-abcd1234\n"), { server: false, target: true }],
    ["a session it lacks", exited("can't find session: agent-abcd1234\n"), { server: false, target: true }],
    ["a refused socket", exited("error connecting to /tmp/tmux-0/default (Permission denied)\n"), { server: false, target: false }],
    ["a fork that failed", Object.assign(new Error("spawn tmux EAGAIN"), { code: "EAGAIN" }), { server: false, target: false }],
    ["a call that timed out", Object.assign(new Error("Command failed"), { killed: true, signal: "SIGTERM", stderr: "" }), { server: false, target: false }],
])("%s reads as no server, as no target, or as neither", (_name, error, read) => {
    expect({ server: isNoTmuxServer(error), target: isNoTmuxTarget(error) }).toEqual(read);
});

const PATH_FILE = "/run/intentic/terminal/extension-path";
const PREFIX = `env PATH="$(cat ${PATH_FILE} 2>/dev/null)$PATH" `;

test("a plain shell line is wrapped once, reading the extensions' dirs as each shell starts", () => {
    expect(withTerminalPath("/usr/bin/fish --login", PATH_FILE)).toBe(`${PREFIX}/usr/bin/fish --login`);
    expect(withTerminalPath(`${PREFIX}zsh`, PATH_FILE)).toBeUndefined();
});

test.each([
    ["tmux's own default", ""],
    ["the jail's", jailedDefaultCommand("zsh", { args: "/run/intentic/shell-jail/args" })],
    ["an owner's compound one", "cd /srv && zsh"],
    ["one that sets a variable", "FOO=1 zsh"],
])("a line env cannot stand in front of is left alone: %s", (_name, line) => {
    expect(withTerminalPath(line, PATH_FILE)).toBeUndefined();
});
