import { runBoundedSync } from "@intentic/base/process";
import { systemdBooted } from "./user-manager.js";

/* A LINUX AGENT STARTED BEFORE THE DESKTOP (2026-12-04). With linger, systemd starts the machine agent and Passwords'
   session helper at boot, a moment before GNOME puts DISPLAY and WAYLAND_DISPLAY into the user manager's environment, so
   after every restart they had no display while someone was signed in: the screen, window, clipboard and browser tools
   said there was no graphical session, and Passwords could neither show its boxes nor type (Ubuntu 24.04, GNOME 46 on
   Wayland). Whatever needs the desktop takes the session's display, as the user manager has it, first; a process that
   already has a display keeps its own. */

/** Those of the session display variables the user manager holds. */
export interface SessionDisplay {
    DISPLAY?: string;
    WAYLAND_DISPLAY?: string;
    XAUTHORITY?: string;
    XDG_SESSION_TYPE?: string;
    XDG_CURRENT_DESKTOP?: string;
}

const extractDisplayValue = (shown: string, prefix: string): string | undefined => {
    let found: string | undefined;
    let pos = 0;
    while (true) {
        const at = shown.indexOf(prefix, pos);
        if (at === -1) {
            return found;
        }
        pos = at + prefix.length;
        if (at > 0 && shown.charCodeAt(at - 1) !== 0x0a) {
            continue;
        }
        const nl = shown.indexOf("\n", pos);
        const end = nl === -1 ? shown.length : nl;
        if (pos < end && !(pos + 1 < end && shown.charCodeAt(pos) === 0x24 && shown.charCodeAt(pos + 1) === 0x27)) {
            found = shown.slice(pos, end);
        }
        if (nl === -1) {
            return found;
        }
        pos = nl + 1;
    }
};

/** The session display variables in `systemctl --user show-environment`'s lines, skipping any systemd had to quote. Pure. */
export const sessionDisplayIn = (shown: string): SessionDisplay => {
    const found: SessionDisplay = {};
    const display = extractDisplayValue(shown, "DISPLAY=");
    if (display !== undefined) {
        found.DISPLAY = display;
    }
    const wayland = extractDisplayValue(shown, "WAYLAND_DISPLAY=");
    if (wayland !== undefined) {
        found.WAYLAND_DISPLAY = wayland;
    }
    const xauthority = extractDisplayValue(shown, "XAUTHORITY=");
    if (xauthority !== undefined) {
        found.XAUTHORITY = xauthority;
    }
    const sessionType = extractDisplayValue(shown, "XDG_SESSION_TYPE=");
    if (sessionType !== undefined) {
        found.XDG_SESSION_TYPE = sessionType;
    }
    const desktop = extractDisplayValue(shown, "XDG_CURRENT_DESKTOP=");
    if (desktop !== undefined) {
        found.XDG_CURRENT_DESKTOP = desktop;
    }
    return found;
};

/** Into `env` (this process's own by default), on Linux, where it has no display yet and the user manager has one. */
export const takeSessionDisplay = (env: NodeJS.ProcessEnv = process.env): void => {
    if (process.platform !== "linux" || env["DISPLAY"] !== undefined || env["WAYLAND_DISPLAY"] !== undefined || !systemdBooted()) {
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
