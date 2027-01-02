import { type Modifier, windowsChord, windowsModifier } from "../keys.js";
import { alongPath, clickActs, dragActs, lettingGo, moveActs, type PointerAct, scrollActs, scrollAxis, withoutDrop } from "../pointer-acts.js";
import { frame } from "../screen.js";
import { DesktopError, type MouseButton, type Point, type Press, type ScrollDirection } from "../types.js";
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
// One wheel notch, as Windows counts them. It takes a part of one too, as a touchpad sends.
const WHEEL_DELTA = 120;

// Input delivered instantaneously is not always seen: between a move and a press, a press and its release, and two clicks.
const BEAT_MS = 20;
const CLICK_GAP_MS = 40;

// The steps the host takes, four numbers each (windows-host.ts, Pointer): 0 a move, 1 a button or the wheel with what lets go
// of it, 2 a key, 3 a rest.
const hostStep = (act: PointerAct): number[] => {
    switch (act[0]) {
        case "move":
            return [0, Math.round(act[1].x), Math.round(act[1].y), 0];
        case "press":
            return [3, BEAT_MS, 0, 0, 1, DOWN[act[1]], 0, UP[act[1]], 3, BEAT_MS, 0, 0];
        case "release":
        case "drop":
            return [1, UP[act[1]], 0, 0];
        case "key":
            // A program that is behind with its mouse reads which keys are down as they are now, so a key outlasts its click:
            // one of 5 in a busy Edge had lost its ctrl by the time the button came up (2027-01-02).
            return act[2] === "down" ? [2, windowsModifier(act[1]), 1, 0] : [3, BEAT_MS, 0, 0, 2, windowsModifier(act[1]), 0, 0];
        case "scroll": {
            const { axis, sign } = scrollAxis(act[1]);
            // Away from the person, and to the right, are ahead on Windows' two wheels.
            return [1, axis === 1 ? HWHEEL : WHEEL, Math.round((axis === 1 ? sign : -sign) * act[2] * WHEEL_DELTA), 0];
        }
        case "rest":
            return [3, Math.round(act[1]), 0, 0];
    }
};

export const hostSteps = (acts: readonly PointerAct[]): number[] => acts.flatMap(hostStep);

// `addOrigin`: screenshot pixels are relative to the virtual desktop's top-left, which the DPI-aware host adds itself
// (SM_XVIRTUALSCREEN / SM_YVIRTUALSCREEN).
const point = async (acts: readonly PointerAct[]): Promise<void> => {
    const steps = withoutDrop(acts);
    try {
        await windowsHost().call({ op: "pointer", steps: hostSteps(steps), addOrigin: true });
    } catch (error) {
        // The host lets go of what it holds when a step fails; one that was ended in the middle held the button for good.
        const pressed = lettingGo(steps.filter((act) => act[0] === "press" || act[0] === "key"));
        if (pressed.length > 0) {
            await windowsHost()
                .call({ op: "pointer", steps: hostSteps(pressed), addOrigin: true })
                // best effort: the act's own failure is the answer
                .catch(() => undefined);
        }
        throw error;
    }
};

// Windows takes a finger that is not heard of for some tenths of a second for one that is gone, so one that rests is sent
// too.
const TOUCH_STEP_MS = 16;
const PINCH_MS = 300;
// Chromium takes two fingers for a pinch only once they are 125 of its pixels apart (0 of 7 with 60 to 120, Edge on Windows 10,
// 2027-01-02), and counts from where they are after some 30 more. A fifth of a screen's height is that much at any scaling.
const PINCH_NEAR = 1 / 5;
const PINCH_SLOP = 1 / 5;

/** Where the two fingers of a pinch start and end, either side of a place: side by side, or one above the other where that has
 *  more room. */
export const pinchPaths = (at: Point, scale: number, size: { readonly width: number; readonly height: number }): readonly [readonly Point[], readonly Point[]] => {
    const near = Math.min(size.width, size.height) * PINCH_NEAR;
    const slop = near * PINCH_SLOP;
    // Apart: counted from a little past the start. Together: from a little short of it.
    const far = scale > 1 ? (near + slop) * scale : near / scale + slop;
    const beside = 2 * Math.min(at.x, size.width - 1 - at.x);
    const above = 2 * Math.min(at.y, size.height - 1 - at.y);
    if (Math.max(beside, above) < far) {
        throw new DesktopError(`Two fingers around ${at.x},${at.y} have no room on the screen to pinch by ${scale}. Pinch nearer its middle, or by less at a time.`);
    }
    const away = (apart: number): Point => (above > beside ? { x: at.x, y: at.y + apart / 2 } : { x: at.x + apart / 2, y: at.y });
    const [from, to] = scale > 1 ? [near, far] : [far, near];
    return [
        [away(-from), away(-to)],
        [away(from), away(to)],
    ];
};

const samples = (ms: number, at: (part: number) => readonly Point[]): number[] => {
    const steps = Math.max(1, Math.round(ms / TOUCH_STEP_MS));
    return Array.from({ length: steps + 1 }, (_, step) => at(step / steps).flatMap(({ x, y }) => [Math.round(x), Math.round(y)])).flat();
};

const fingers = async (count: number, steps: readonly number[]): Promise<void> =>
    await windowsHost().call({ op: "touch", fingers: count, steps, stepMs: TOUCH_STEP_MS, addOrigin: true });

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
    move: async (to: Point): Promise<void> => await point(moveActs(to)),
    click: async (at: Point, button: MouseButton, press?: Press): Promise<void> => await point(clickActs(at, button, press, CLICK_GAP_MS)),
    drag: async (path: readonly Point[], press?: Pick<Press, "holding" | "holdMs">): Promise<undefined> => void (await point(dragActs(path, press))),
    scroll: async (at: Point, direction: ScrollDirection, amount: number, holding?: readonly Modifier[]): Promise<void> => await point(scrollActs(at, direction, amount, holding)),

    touch: async (path: readonly Point[], ms: number): Promise<void> => await fingers(1, samples(ms, (part) => [alongPath(path, part)])),

    pinch: async (at: Point, scale: number): Promise<void> => {
        const paths = pinchPaths(at, scale, await frame());
        await fingers(paths.length, samples(PINCH_MS, (part) => paths.map((path) => alongPath(path, part))));
    },

    type: async (text: string): Promise<undefined> => {
        await windowsHost().call({ op: "type", text });
        return undefined;
    },

    key: async (combo: string): Promise<void> => {
        const chord = windowsChord(combo);
        await windowsHost().call({ op: "key", modifiers: [...chord.modifiers], key: chord.key });
    },
};
