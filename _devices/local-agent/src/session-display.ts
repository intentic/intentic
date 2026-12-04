import { runBoundedSync } from "@intentic/base/process";

/* A LINUX AGENT STARTED BEFORE THE DESKTOP (2026-12-04). With linger, systemd starts the machine agent and Passwords'
   session helper at boot, a moment before GNOME puts DISPLAY and WAYLAND_DISPLAY into the user manager's environment, so
   after every restart they had no display while someone was signed in: the screen, window, clipboard and browser tools
   said there was no graphical session, and Passwords could neither show its boxes nor type (Ubuntu 24.04, GNOME 46 on
   Wayland). Whatever needs the desktop takes the session's display, as the user manager has it, first; a process that
   already has a display keeps its own. */

const SESSION_DISPLAY = ["DISPLAY", "WAYLAND_DISPLAY", "XAUTHORITY", "XDG_SESSION_TYPE", "XDG_CURRENT_DESKTOP"] as const;

/** Those of the session display variables the user manager holds. */
export interface SessionDisplay {
    DISPLAY?: string;
    WAYLAND_DISPLAY?: string;
    XAUTHORITY?: string;
    XDG_SESSION_TYPE?: string;
    XDG_CURRENT_DESKTOP?: string;
}

/** The session display variables in `systemctl --user show-environment`'s lines, skipping any systemd had to quote. Pure. */
export const sessionDisplayIn = (shown: string): SessionDisplay => {
    const found: SessionDisplay = {};
    for (const line of shown.split("\n")) {
        const at = line.indexOf("=");
        const key = SESSION_DISPLAY.find((name) => name === line.slice(0, at));
        const value = line.slice(at + 1);
        if (key !== undefined && value !== "" && !value.startsWith("$'")) {
            found[key] = value;
        }
    }
    return found;
};

/** Into `env` (this process's own by default), on Linux, where it has no display yet and the user manager has one. */
export const takeSessionDisplay = (env: NodeJS.ProcessEnv = process.env): void => {
    if (process.platform !== "linux" || env["DISPLAY"] !== undefined || env["WAYLAND_DISPLAY"] !== undefined) {
        return;
    }
    const shown = runBoundedSync("systemctl", ["--user", "show-environment"], { timeoutMs: 3_000 });
    if (shown.exitCode !== 0) {
        return;
    }
    for (const [key, value] of Object.entries(sessionDisplayIn(shown.stdout.text))) {
        env[key] ??= value;
    }
};
