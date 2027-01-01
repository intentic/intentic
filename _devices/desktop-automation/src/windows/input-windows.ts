import { windowsChord } from "../keys.js";
import type { MouseButton, Point, ScrollDirection } from "../types.js";
import { psText } from "./powershell.js";
import { windowsHost } from "./windows-host.js";

// Windows input via the persistent PowerShell Win32 host (windows-host.ts): SetCursorPos + mouse_event + keybd_event
// compiled once per process, and SendKeys for Unicode text. Keeping the host warm avoids spawning powershell.exe and
// running csc.exe twice on every pointer/keyboard action.

// user32 mouse_event flags; SetCursorPos already positions the pointer, so the unreliable-across-monitors absolute mode
// is unused.
const DOWN: Record<MouseButton, number> = { left: 0x0002, right: 0x0008, middle: 0x0020 };
const UP: Record<MouseButton, number> = { left: 0x0004, right: 0x0010, middle: 0x0040 };
const WHEEL = 0x0800;
const HWHEEL = 0x01000;
// One wheel notch, as Windows counts them.
const WHEEL_DELTA = 120;

// Screenshot pixels are relative to the virtual desktop's top-left; when `origin` is given we add it here, otherwise
// the DPI-aware host adds SM_XVIRTUALSCREEN / SM_YVIRTUALSCREEN in-process without a prior `--frame` spawn.
const coords = (at: Point, origin?: Point): { readonly x: number; readonly y: number; readonly addOrigin: boolean } =>
    origin === undefined
        ? { x: Math.round(at.x), y: Math.round(at.y), addOrigin: true }
        : { x: Math.round(at.x + origin.x), y: Math.round(at.y + origin.y), addOrigin: false };

// SendKeys reads +^%~(){}[] as syntax; wrapping a literal in braces types it instead of triggering a modifier or group.
const escapeText = (text: string): string => text.replace(/[+^%~(){}[\]]/g, (character) => `{${character}}`);

// The script that types `text`: newlines become Enter; SendKeys would otherwise drop a literal newline character.
export const typeScript = (text: string): string => {
    const parts = text.split(/\r?\n/);
    const script = parts
        .map((part, index) => {
            const send = part === "" ? "" : `[System.Windows.Forms.SendKeys]::SendWait(${psText(escapeText(part))});`;
            return index < parts.length - 1 ? `${send} [System.Windows.Forms.SendKeys]::SendWait('{ENTER}');` : send;
        })
        .join(" ");
    return `Add-Type -AssemblyName System.Windows.Forms; ${script}`;
};

export const windowsInput = {
    move: async (to: Point, origin?: Point): Promise<void> => {
        await windowsHost().call({ op: "move", ...coords(to, origin) });
    },

    click: async (at: Point, button: MouseButton, origin?: Point): Promise<void> => {
        await windowsHost().call({ op: "click", ...coords(at, origin), down: DOWN[button], up: UP[button] });
    },

    doubleClick: async (at: Point, origin?: Point): Promise<void> => {
        await windowsHost().call({ op: "double_click", ...coords(at, origin) });
    },

    // Press, move, release with a pause between each: events delivered instantaneously are not always seen as a drag.
    drag: async (from: Point, to: Point, origin?: Point): Promise<void> => {
        const start = coords(from, origin);
        const end = coords(to, origin);
        await windowsHost().call({ op: "drag", fx: start.x, fy: start.y, tx: end.x, ty: end.y, addOrigin: start.addOrigin });
    },

    type: async (text: string): Promise<undefined> => {
        await windowsHost().call({ op: "type", text });
        return undefined;
    },

    key: async (combo: string): Promise<void> => {
        const chord = windowsChord(combo);
        await windowsHost().call({ op: "key", modifiers: [...chord.modifiers], key: chord.key });
    },

    scroll: async (at: Point, direction: ScrollDirection, amount: number, origin?: Point): Promise<void> => {
        const horizontal = direction === "left" || direction === "right";
        const sign = direction === "down" || direction === "left" ? -1 : 1;
        const delta = sign * WHEEL_DELTA * Math.max(1, Math.round(amount));
        await windowsHost().call({ op: "scroll", ...coords(at, origin), flag: horizontal ? HWHEEL : WHEEL, delta });
    },
};
