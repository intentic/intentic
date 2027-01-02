import type { Modifier } from "./keys.js";

// This package takes coordinates and text and moves a device; it knows nothing about agents, capabilities, or
// permission checks, which happen before these are called. Depending on this interface rather than a concrete
// backend is what makes the layer above testable.

export interface Point {
    readonly x: number;
    readonly y: number;
}

// A rectangle in the same space as Point: pixels of the whole virtual desktop, its top-left at (0,0).
export interface Rect {
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
}

export type MouseButton = "left" | "right" | "middle";
export type ScrollDirection = "up" | "down" | "left" | "right";

/** How a button is pressed, where that is not once, alone and at once let go of. */
export interface Press {
    /** How many clicks in a row: two for a word, three for a paragraph. */
    readonly times?: number;
    /** Keys held down meanwhile. */
    readonly holding?: readonly Modifier[];
    /** How long the button stays down; for a drag, how long it rests over the place it ends at. */
    readonly holdMs?: number;
}

// origin is the top-left of the virtual desktop in OS coordinates, not always (0,0) with multi-monitor setups;
// backends add it so callers work in screenshot pixels throughout.
export interface ScreenFrame {
    readonly width: number;
    readonly height: number;
    readonly origin: Point;
}

// bounds share the same screenshot-pixel space as everything else. id is opaque and platform-shaped (HWND, X11
// window id, sway node id); handed back verbatim to focus the window.
export interface WindowInfo {
    readonly id: string;
    readonly title: string;
    // The program as the OS names it ("chrome", "Code", "slack"), not what a person calls it.
    readonly app: string;
    readonly bounds: Rect;
    readonly focused: boolean;
    // The process that owns it, where the platform says: how a program the agent started finds its own windows.
    readonly pid?: number;
}

// One monitor, in the same pixels as everything else. On a multi-monitor desktop these tile the frame, with gaps
// where monitors differ in size.
export interface DisplayInfo {
    readonly bounds: Rect;
    readonly primary: boolean;
    // What the OS calls it ("\\.\DISPLAY1", "DP-1"), for a person to recognise; never needed to address it.
    readonly name: string;
}

// What an element offers to do without the pointer, through the platform's accessibility API. Each works on a
// window in the background: nothing moves the mouse or takes the keyboard from whoever has it.
export type ElementAction = "invoke" | "set_value" | "toggle" | "expand" | "collapse" | "select" | "focus";

// One control inside a window, as the platform's accessibility tree reports it.
export interface UiElement {
    // Opaque and platform-shaped (a UI Automation runtime id); handed back verbatim to act on it.
    readonly id: string;
    // A role in lower case: "button", "edit", "check box", "menu item", "hyperlink"…
    readonly role: string;
    readonly name: string;
    // An edit's text, a slider's position, a check box's state; undefined where the control has none.
    readonly value: string | undefined;
    readonly bounds: Rect;
    readonly enabled: boolean;
    readonly focused: boolean;
    readonly actions: readonly ElementAction[];
    // How many levels below the window; a reader uses it to indent, nothing else.
    readonly depth: number;
}

// The elements of one window, and which window that turned out to be when none was named.
export interface ElementTree {
    readonly window: { readonly id: string; readonly title: string; readonly app: string };
    readonly elements: readonly UiElement[];
    // More elements existed than were read; the list is the first ones in reading order.
    readonly truncated: boolean;
}

// Whatever holds the keyboard right now, read from the OS rather than looked up in `windows()`: the foreground
// can be held by a window no enumeration returns — a cloaked one, or the lock screen's — and a caller that
// searches the window list for it is told "nothing holds the foreground" in exactly that case.
export interface ForegroundWindow {
    readonly id: string;
    readonly title: string;
    // The program as the OS names it. `LockApp` and `LogonUI` are the lock screen's own two.
    readonly app: string;
}

export interface SessionState {
    // Whether Windows is drawing its sign-in screen over this session, read off LogonUI — the program that
    // draws it, and which runs for as long as it is up. While it is, the keyboard belongs to a desktop no
    // ordinary process can reach: focus, chords and typed text all go nowhere, and none of them report it.
    readonly locked: boolean;
    // Undefined when nothing holds it, which is what a desktop with no window mapped answers.
    readonly foreground: ForegroundWindow | undefined;
}

// Packed 8-bit RGB image, three bytes per pixel, rows top to bottom.
export interface Pixels {
    readonly width: number;
    readonly height: number;
    readonly data: Uint8Array;
}

export interface Size {
    readonly width: number;
    readonly height: number;
}

// How long a screen is waited on: for its first change, for it to hold still after one, and for one that never does.
export interface Patience {
    readonly noneMs: number;
    readonly quietMs: number;
    readonly movingMs: number;
}

// A picture of `area`, at the size its reader asked for.
export interface Look {
    readonly area: Rect;
    readonly shown: Pixels;
}

// An active watch on screen changes, started BEFORE an action so a fast paint that lands during the action is never missed.
export interface ChangeWatch {
    // Waits for a change followed by stillness, for as long as `patience` says; undefined if the watch cannot answer. Asked
    // again after "settled", it answers for what changed since. `fit` is the size a picture of it is wanted in.
    readonly wait: (patience: Patience, fit?: (size: Size) => Size) => Promise<"settled" | "unchanged" | "moving" | undefined>;
    // The picture that shows what the last wait ended on, where the desktop took one along with its word.
    readonly shown?: () => Look | undefined;
    readonly close: () => void;
}

// One object rather than free functions, so a caller can hold a fake.
export interface Desktop {
    // Cheap where the OS answers it directly; a screenshot's own dimensions where it will not (Wayland).
    readonly frame: () => Promise<ScreenFrame>;
    // The screen as a PNG, or only `region` of it. A backend whose tools cannot cut a region out hands back the
    // whole screen instead; `shoot` (frames.ts) tells the two apart by size and cuts it there.
    readonly capture: (region?: Rect) => Promise<Buffer>;
    // Optional raw-pixel capture (X11 GetImage, Windows IRAW): skips a PNG encode+decode round-trip in `shoot` and
    // `captureDigest` when available. Callers fall back to `decodePng(await capture(region))`.
    readonly capturePixels?: (region?: Rect) => Promise<Pixels>;
    // `region` (the whole screen when undefined) read already at the size `fit` gives for it, which Intentic OS does in a
    // fraction of the time a whole picture takes to be read and shrunk here. Undefined where nothing reads it so.
    readonly look?: (region: Rect | undefined, fit: (size: Size) => Size) => Promise<Look | undefined>;
    // Optional event-driven change watch (X11 XDamage, sway through linux/hands.ts) armed before an action runs, filtered to `region` when given.
    // Undefined where there is no change stream, and the caller polls digests instead.
    readonly watchChanges?: (region?: Rect) => Promise<ChangeWatch | undefined>;
    // Every monitor, primary first.
    readonly displays: () => Promise<DisplayInfo[]>;
    readonly move: (to: Point) => Promise<void>;
    readonly click: (at: Point, button: MouseButton, press?: Press) => Promise<void>;
    // With the left button, from the first of the points through the others to the last. Answers false where the desktop says
    // that nothing there took what was dragged, and undefined where it took it, or cannot say.
    readonly drag: (path: readonly Point[], press?: Pick<Press, "holding" | "holdMs">) => Promise<false | undefined>;
    // A finger that comes down at the first of the points, goes to the last in `ms` and comes up: a tap where there is one
    // point. Refused, in words that say what to do instead, by a desktop that takes no touch from a program.
    readonly touch: (path: readonly Point[], ms: number) => Promise<void>;
    // Two fingers apart (`scale` above 1) or together around a place, as on a touchpad or a screen. Refused as a touch is.
    readonly pinch: (at: Point, scale: number) => Promise<void>;
    // Types literal text, no key names or escapes; newlines become Enter. Answers a sentence for the agent where the
    // desktop cannot vouch that every character went in (Wayland's portal skips what the keyboard layout has no key
    // for), undefined where it typed it all.
    readonly type: (text: string) => Promise<string | undefined>;
    // One chord in this package's vocabulary (see keys.ts), e.g. "ctrl+c", "alt+Tab", "F5".
    readonly key: (combo: string) => Promise<void>;
    // `amount` is in notches of a wheel, and may be a fraction of one; a desktop that only knows whole ones turns one at least.
    readonly scroll: (at: Point, direction: ScrollDirection, amount: number, holding?: readonly Modifier[]) => Promise<void>;
    // Every window a person could switch to, most-recently-used first where the platform reports that order.
    readonly windows: () => Promise<WindowInfo[]>;
    // Brings a window to the front and gives it the keyboard; call before `type`.
    readonly focusWindow: (id: string) => Promise<void>;
    // Starts an application, or opens a URL/file with whatever the machine has registered for it.
    readonly launch: (target: string) => Promise<void>;
    readonly readClipboard: () => Promise<string>;
    readonly writeClipboard: (text: string) => Promise<void>;
    // The controls of a window (the foreground one when `window` is undefined), read from the accessibility tree.
    readonly elements: (window?: string) => Promise<ElementTree>;
    // One element as it stands now, or undefined once it is gone: how a caller gets fresh bounds to point at.
    readonly element: (window: string, id: string) => Promise<UiElement | undefined>;
    // Acts on an element without the pointer. `value` is what set_value writes.
    readonly elementAct: (window: string, id: string, action: ElementAction, value?: string) => Promise<void>;
}

// A line of text pinned to the top of the screen for the person sitting at it, which nothing driving the machine can
// touch: it never takes focus, lets every click through, and is left out of screen captures.
export interface Notice {
    // Shows the text, or re-words it where it stands. It opens on the display the pointer is on.
    readonly show: (text: string) => void;
    // Takes it down for good; no event fires after this.
    readonly close: () => void;
}

export interface NoticeEvents {
    // The person pressed the notice's hotkey, which it holds only while it is open.
    readonly hotkey: () => void;
    // Another program already holds that hotkey, so pressing it will not reach `hotkey`.
    readonly hotkeyTaken: () => void;
    // It went away without being closed; `said` is why, as far as it said.
    readonly exited: (said: string) => void;
}

// Thrown rather than returned, so every call site handles it the same way. `install` carries a one-line remedy
// when the cause is a missing program, kept separate from the message.
export class DesktopError extends Error {
    readonly install: string | undefined;
    constructor(message: string, install?: string) {
        super(message);
        this.name = "DesktopError";
        this.install = install;
    }
}
