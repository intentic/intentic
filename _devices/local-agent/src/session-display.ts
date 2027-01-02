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

const matchDisplayKey = (shown: string, start: number, keyLen: number): keyof SessionDisplay | undefined => {
    switch (keyLen) {
        case 7:
            return shown.startsWith("DISPLAY", start) ? "DISPLAY" : undefined;
        case 10:
            return shown.startsWith("XAUTHORITY", start) ? "XAUTHORITY" : undefined;
        case 15:
            return shown.startsWith("WAYLAND_DISPLAY", start) ? "WAYLAND_DISPLAY" : undefined;
        case 16:
            return shown.startsWith("XDG_SESSION_TYPE", start) ? "XDG_SESSION_TYPE" : undefined;
        case 19:
            return shown.startsWith("XDG_CURRENT_DESKTOP", start) ? "XDG_CURRENT_DESKTOP" : undefined;
        default:
            return undefined;
    }
};

/** The session display variables in `systemctl --user show-environment`'s lines, skipping any systemd had to quote. Pure. */
export const sessionDisplayIn = (shown: string): SessionDisplay => {
    const found: SessionDisplay = {};
    const len = shown.length;
    let start = 0;
    while (start < len) {
        const nl = shown.indexOf("\n", start);
        const end = nl === -1 ? len : nl;
        const eq = shown.indexOf("=", start);
        if (eq > start && eq < end) {
            const key = matchDisplayKey(shown, start, eq - start);
            if (key !== undefined) {
                const valueStart = eq + 1;
                if (valueStart < end && !(valueStart + 1 < end && shown.charCodeAt(valueStart) === 0x24 && shown.charCodeAt(valueStart + 1) === 0x27)) {
                    found[key] = shown.slice(valueStart, end);
                }
            }
        }
        if (nl === -1) {
            break;
        }
        start = nl + 1;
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
