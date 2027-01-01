import { focusRefusal, parseSessionJson, parseWindowsJson } from "../parse.js";
import { DesktopError, type SessionState, type WindowInfo } from "../types.js";
import { psText } from "./powershell.js";
import { windowsHost } from "./windows-host.js";

// Windows window listing, focus, launch and clipboard via the persistent PowerShell host (windows-host.ts).
// EnumWindows runs natively in C# with a per-call PID->ProcessName cache, avoiding per-window PowerShell delegates
// and Get-Process cmdlet overhead as well as per-call PowerShell + Add-Type startup cost.

// Attempts of the whole attach-and-raise sequence, each followed by its own poll. More than one because the refusal
// is not always permanent: a window that is still mapping, or an app activating itself a moment after being asked
// to, loses the first round and wins the second. Budgeted well inside the host's 15s kill.
const FOCUS_ATTEMPTS = 3;
// Polls until the window becomes foreground; only guards a slow window manager, not a normal wait.
const FOCUS_POLLS = 20;
const FOCUS_POLL_MS = 50;

/**
 * Whether this desktop can be driven at all, and by whom it is currently held. Windows-only, and named so:
 * nothing on Linux answers the second half without asking the compositor, and no caller should pretend it does.
 *
 * LogonUI rather than a window title, because the lock screen has no window this can see. Matched against THIS
 * process's session id, because LogonUI is per session under fast user switching.
 */
export const windowsSession = async (): Promise<SessionState> => {
    const answer = await windowsHost().callRaw({ op: "session" });
    const state = parseSessionJson(answer);
    if (state === undefined) {
        throw new DesktopError(`Could not read which window holds this desktop's keyboard: ${answer === "" ? "PowerShell said nothing" : answer}`);
    }
    return state;
};

export const launchScript = (target: string): string => `Start-Process -FilePath ${psText(target)};`;

// A window id as the focus script carries it: parsed to a number here, so the script holds digits whatever the caller
// passed. It once went in as `[int64]"<id>"`, a double-quoted string, where `$(…)` runs whatever it holds. An HWND is a
// 32-bit value sign-extended into a pointer, well inside a double's exact integers.
export const windowHandle = (id: string): string => {
    const handle = /^-?\d{1,19}$/.test(id) ? Number(id) : Number.NaN;
    if (!Number.isSafeInteger(handle)) {
        throw new DesktopError(`"${id}" is not a window id from this device's window list.`);
    }
    return String(handle);
};

// Text travels as base64 (powershell.ts), which avoids a temp file and has no quote to get out of.
export const clipboardScript = (text: string): string => `Set-Clipboard -Value ${psText(text)};`;

export const windowsApps = {
    windows: async (): Promise<WindowInfo[]> => parseWindowsJson(await windowsHost().callRaw({ op: "windows" })),

    // SetForegroundWindow silently fails unless this process already owns the foreground. Three conditions earn it and
    // the host asks for all three: the input queues attached to the target's thread, the foreground-lock timeout down,
    // and the last input event this process's own. Polls afterward to confirm focus actually landed, and on refusal
    // names the window that kept it.
    focusWindow: async (id: string): Promise<void> => {
        const hwnd = Number(windowHandle(id));
        const settled = await windowsHost().callText({
            op: "focus",
            hwnd,
            attempts: FOCUS_ATTEMPTS,
            polls: FOCUS_POLLS,
            pollMs: FOCUS_POLL_MS,
        });
        if (settled.trim() === "focused") {
            return;
        }
        // Asked as a second call rather than inside focus, so there is one place that answers "who has the keyboard,
        // and is this desktop drivable at all". Only the failure path pays for the extra call.
        const state = await windowsSession().catch((): SessionState | undefined => undefined);
        throw new DesktopError(focusRefusal(id, FOCUS_ATTEMPTS, state));
    },

    // Start-Process resolves an executable, document, or URL through the shell's own file associations.
    launch: async (target: string): Promise<void> => {
        await windowsHost().call({ op: "launch", target });
    },

    // -Raw returns a multi-line clipboard as one string instead of an array of lines.
    readClipboard: async (): Promise<string> => await windowsHost().callText({ op: "read_clipboard" }),

    writeClipboard: async (text: string): Promise<void> => {
        await windowsHost().call({ op: "write_clipboard", text });
    },
};
