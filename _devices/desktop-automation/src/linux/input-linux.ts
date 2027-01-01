import { setTimeout as sleep } from "node:timers/promises";
import { errorMessage } from "@intentic/base/errors";
import { wtypeArgs, xdotoolChord } from "../keys.js";
import { environment, has, run, runOutput } from "../run.js";
import { frame, isWayland } from "../screen.js";
import { type Desktop, DesktopError, type MouseButton, type Point, type ScrollDirection } from "../types.js";
import { type Hands, handsOf, pointerActs } from "./hands.js";
import { chordKeysyms, textKeysyms } from "./keysyms.js";
import { portalTypingCaveat, ydotoolTypingCaveat } from "./layouts.js";
import { type RemoteDesktop, remoteDesktop } from "./portal.js";
import { cursorTo, swayCommands, swayLayout, swayRunning } from "./sway.js";
import { x11Click, x11DoubleClick, x11Drag, x11Move, x11Scroll } from "./x11.js";

/* Linux input. On X11 any client may synthesise input, and xdotool does it all. Wayland lets no client do that on its
   own, so there it goes, in order, through:
   - the Remote Desktop portal (portal.ts), which GNOME and KDE implement: the person allows it once on screen, and
     the agent remembers their answer;
   - a keyboard and a pointer of the agent's own (hands.ts), on wlroots compositors (sway, Hyprland), which have the
     protocols for both that Mutter and KWin lack: Intentic OS is sway with no portal;
   - where that helper does not run, sway's own command socket for the pointer (`seat - cursor …`), which reaches a
     window only on a computer with a mouse of its own, and wtype for keys and text;
   - ydotool, which writes to /dev/uinput through its ydotoold daemon (root, or the input group). Its absolute move goes
     to the corner and back by relative steps, so pointer acceleration and display scaling bend where it lands.
   A person who said no, or did not answer, is not routed around: that refusal is the answer. */

// Shared with apps-linux, so a missing xdotool prints the same message on both paths.
export const XDOTOOL_INSTALL = "sudo apt install xdotool  (or your distro's package)";
const WTYPE_INSTALL = "sudo apt install wtype";

const XDOTOOL_BUTTON = { left: "1", middle: "2", right: "3" } satisfies Record<MouseButton, string>;
// ydotool bitmask: 0x40 press, 0x80 release; 0xC0/0xC1/0xC2 = full click for left/right/middle.
const YDOTOOL_BUTTON = { left: "0xC0", right: "0xC1", middle: "0xC2" } satisfies Record<MouseButton, string>;

const round = (at: Point): [string, string] => [String(Math.round(at.x)), String(Math.round(at.y))];

const xdotool = (args: readonly string[]): Promise<string> => run("xdotool", args, XDOTOOL_INSTALL);

// xdotool answers a key name it does not know on stderr ("No such key name 'X'. Ignoring it.") and exits 0, so without
// this the press of it is reported as done.
export const unknownKeyIn = (stderr: string): string | undefined => /No such key name '([^']*)'/.exec(stderr)?.[1];

type InputMethods = Pick<Desktop, "move" | "click" | "doubleClick" | "drag" | "type" | "key" | "scroll">;

// Pointer actions go straight over the X11 wire with XTEST (~0.09 ms vs ~110 ms per xdotool spawn); typing and key
// chords stay on xdotool for layout/Unicode remapping, per-key pacing and X11 keysym name validation.
const x11Input: InputMethods = {
    move: async (to) => {
        if (!(await x11Move(to))) {
            await xdotool(["mousemove", ...round(to)]);
        }
    },
    click: async (at, button) => {
        if (!(await x11Click(at, button))) {
            await xdotool(["mousemove", ...round(at), "click", XDOTOOL_BUTTON[button]]);
        }
    },
    // 40 ms between the two presses so toolkits register one double-click, matching xdotool's --delay 40.
    doubleClick: async (at) => {
        if (!(await x11DoubleClick(at))) {
            await xdotool(["mousemove", ...round(at), "click", "--repeat", "2", "--delay", "40", XDOTOOL_BUTTON.left]);
        }
    },
    drag: async (from, to) => {
        if (await x11Drag(from, to)) {
            return;
        }
        await xdotool(["mousemove", ...round(from), "mousedown", "1"]);
        await xdotool(["mousemove", ...round(to)]);
        await xdotool(["mouseup", "1"]);
    },
    // Per-key delay: xdotool's default fires faster than some toolkits accept, dropping characters.
    type: async (text) => void (await xdotool(["type", "--delay", "12", "--", text])),
    key: async (combo) => {
        const { stderr } = await runOutput("xdotool", ["key", "--clearmodifiers", xdotoolChord(combo)], XDOTOOL_INSTALL);
        const unknown = unknownKeyIn(stderr);
        if (unknown !== undefined) {
            throw new DesktopError(
                `"${unknown}" is not a key this desktop knows, so nothing was pressed. Name it as a letter, a digit, F1–F12, or an X11 key name like Return, Tab, Escape, Page_Up.`,
            );
        }
    },
    scroll: async (at, direction, amount) => {
        if (await x11Scroll(at, direction, amount)) {
            return;
        }
        // X11 has no scroll axis: the wheel is buttons 4/5 (vertical) and 6/7 (horizontal).
        const button = { up: "4", down: "5", left: "6", right: "7" }[direction];
        await xdotool(["mousemove", ...round(at), "click", "--repeat", String(notches(amount)), button]);
    },
};

const notches = (amount: number): number => Math.max(1, Math.round(amount));

const ownDesktop = (): string => (environment()["XDG_CURRENT_DESKTOP"] ?? "").toUpperCase();
const gnomeOrKde = (): boolean => /GNOME|KDE/.test(ownDesktop());

// What the person at the computer can do when nothing here can drive their Wayland desktop, in their words.
const noInputMessage = (what: string, desktopName: string, why: string): string =>
    `Nothing on this computer lets the agent ${what}: it runs ${desktopName}, and ${why}. ` +
    `The person at this computer can: install the desktop's portal (xdg-desktop-portal-gnome on GNOME, xdg-desktop-portal-kde on KDE Plasma) and sign in again; ` +
    `on sway or another wlroots desktop, install wtype for the keyboard, and ydotool with its ydotoold service running for the pointer; ` +
    `or choose an Xorg session at the login screen (the gear button), where xdotool does both.`;

const desktopName = (): string => {
    const named = (environment()["XDG_CURRENT_DESKTOP"] ?? "").split(":").at(-1) ?? "";
    return named === "" ? "a Wayland session" : `${named} on Wayland`;
};

type Route =
    | { readonly via: "portal"; readonly portal: RemoteDesktop }
    | { readonly via: "hands"; readonly hands: Hands }
    | { readonly via: "wtype" }
    | { readonly via: "sway" }
    | { readonly via: "ydotool"; readonly why: string };

/** Where the ways in a desktop may have are kept and started from. */
export interface InputOptions {
    /** The file the person's yes to the Remote Desktop portal is kept in between runs. */
    readonly tokenFile?: string | undefined;
    /** The command that starts the helper of hands.ts. */
    readonly hands?: readonly string[] | undefined;
}

// The portal or the helper where one of them runs, else why neither does.
const openRoute = async ({ tokenFile, hands: command }: InputOptions): Promise<Extract<Route, { via: "portal" | "hands" }> | { readonly via: "neither"; readonly why: string }> => {
    const portal = remoteDesktop(environment(), tokenFile);
    const why = await portal.unavailable();
    if (why === undefined) {
        return { via: "portal", portal };
    }
    const hands = handsOf(command);
    const without = await hands?.unavailable();
    if (hands !== undefined && without === undefined) {
        return { via: "hands", hands };
    }
    return { via: "neither", why: without === undefined ? why : `${why}; the keyboard and pointer of its own did not start (${without})` };
};

// How this Wayland desktop takes keys: the portal, the helper, else wtype where the compositor has the protocol, else ydotool.
const keyboardRoute = async (options: InputOptions): Promise<Exclude<Route, { via: "sway" }>> => {
    const open = await openRoute(options);
    if (open.via !== "neither") {
        return open;
    }
    if (!gnomeOrKde() && (await has("wtype"))) {
        return { via: "wtype" };
    }
    if (await has("ydotool")) {
        return { via: "ydotool", why: open.why };
    }
    throw new DesktopError(noInputMessage("type", desktopName(), `${open.why}; neither wtype nor ydotool is installed`));
};

const pointerRoute = async (options: InputOptions): Promise<Exclude<Route, { via: "wtype" }>> => {
    const open = await openRoute(options);
    if (open.via !== "neither") {
        return open;
    }
    if (swayRunning()) {
        return { via: "sway" };
    }
    if (await has("ydotool")) {
        return { via: "ydotool", why: open.why };
    }
    throw new DesktopError(noInputMessage("move the pointer", desktopName(), `${open.why}; ydotool is not installed`));
};

// Sway's names for a mouse's buttons, the wheel's four among them.
const SWAY_BUTTON = { left: "button1", middle: "button2", right: "button3" } satisfies Record<MouseButton, string>;
const SWAY_WHEEL = { up: "button4", down: "button5", left: "button6", right: "button7" } satisfies Record<ScrollDirection, string>;

// `-` is the seat in use.
const swayPress = (button: string, times: number): string[] =>
    Array.from({ length: times }, () => [`seat - cursor press ${button}`, `seat - cursor release ${button}`]).flat();

// The pointer at a pixel of the picture, then `then`, in one round trip.
const swayAt = async (to: Point, then: readonly string[] = []): Promise<void> => await swayCommands(cursorTo(await swayLayout(), to), ...then);

// ydotool as the last way in: a failure (no ydotoold, no access to /dev/uinput) is said with what to do about it.
const ydotool = async (args: readonly string[], why: string): Promise<void> => {
    try {
        await run("ydotool", args);
    } catch (error) {
        const said = errorMessage(error);
        throw new DesktopError(noInputMessage("use the keyboard and pointer", desktopName(), `${why}; ydotool, the fallback, failed (${said})`));
    }
};

const tap = async (portal: RemoteDesktop, keysym: number): Promise<void> => {
    await portal.keysym(keysym, true);
    await portal.keysym(keysym, false);
};

// The modifiers are let go whatever happened, so a failed press never leaves Ctrl held down on the person's desktop.
const portalChord = async (portal: RemoteDesktop, combo: string): Promise<void> => {
    const chord = chordKeysyms(combo);
    const held: number[] = [];
    try {
        for (const modifier of chord.modifiers) {
            await portal.keysym(modifier, true);
            held.push(modifier);
        }
        await tap(portal, chord.key);
    } finally {
        for (const modifier of held.toReversed()) {
            // letting go is best effort once the session itself is what failed
            await portal.keysym(modifier, false).catch(() => undefined);
        }
    }
};

const portalMove = async (portal: RemoteDesktop, to: Point): Promise<void> => await portal.motion(to, await frame());

const portalClick = async (portal: RemoteDesktop, at: Point, button: MouseButton, times: number): Promise<void> => {
    await portalMove(portal, at);
    for (let click = 0; click < times; click++) {
        await portal.button(button, true);
        await portal.button(button, false);
    }
};

// A drag moves in steps while held: a toolkit starts a drag only once it sees motion with the button down.
const DRAG_STEPS = 8;

const portalDrag = async (portal: RemoteDesktop, from: Point, to: Point): Promise<void> => {
    // Read screen geometry once before the drag rather than 9 times across the steps.
    const screen = await frame();
    await portal.motion(from, screen);
    await portal.button("left", true);
    try {
        // allow(product-polling): a drag's motion paced in steps so a toolkit sees motion with the button down; it waits for nothing
        for (let step = 1; step <= DRAG_STEPS; step++) {
            await sleep(15);
            await portal.motion({ x: from.x + ((to.x - from.x) * step) / DRAG_STEPS, y: from.y + ((to.y - from.y) * step) / DRAG_STEPS }, screen);
        }
    } finally {
        await portal.button("left", false);
    }
};

const swayDrag = async (from: Point, to: Point): Promise<void> => {
    const layout = await swayLayout();
    await swayCommands(cursorTo(layout, from), `seat - cursor press ${SWAY_BUTTON.left}`);
    try {
        // allow(product-polling): a drag's motion paced in steps so a toolkit sees motion with the button down; it waits for nothing
        for (let step = 1; step <= DRAG_STEPS; step++) {
            await sleep(15);
            await swayCommands(cursorTo(layout, { x: from.x + ((to.x - from.x) * step) / DRAG_STEPS, y: from.y + ((to.y - from.y) * step) / DRAG_STEPS }));
        }
    } finally {
        await swayCommands(`seat - cursor release ${SWAY_BUTTON.left}`);
    }
};

// ydotool's wheel: `-y` is REL_WHEEL (positive scrolls up), `-x` REL_HWHEEL (positive scrolls right).
const ydotoolScrollArgs = (direction: ScrollDirection, amount: number): string[] => {
    const clicks = notches(amount);
    const vertical = direction === "up" ? clicks : direction === "down" ? -clicks : 0;
    const horizontal = direction === "right" ? clicks : direction === "left" ? -clicks : 0;
    return ["mousemove", "--wheel", "-x", String(horizontal), "-y", String(vertical)];
};

const ydotoolMove = async (to: Point, why: string): Promise<void> => {
    const [x, y] = round(to);
    await ydotool(["mousemove", "--absolute", "-x", x, "-y", y], why);
};

const waylandInput = (options: InputOptions): InputMethods => ({
    move: async (to) => {
        const route = await pointerRoute(options);
        if (route.via === "portal") {
            return await portalMove(route.portal, to);
        }
        if (route.via === "hands") {
            return await route.hands.pointer(await frame(), pointerActs.move(to));
        }
        await (route.via === "sway" ? swayAt(to) : ydotoolMove(to, route.why));
    },
    click: async (at, button) => {
        const route = await pointerRoute(options);
        if (route.via === "portal") {
            return await portalClick(route.portal, at, button, 1);
        }
        if (route.via === "hands") {
            return await route.hands.pointer(await frame(), pointerActs.click(at, button, 1));
        }
        if (route.via === "sway") {
            return await swayAt(at, swayPress(SWAY_BUTTON[button], 1));
        }
        const { why } = route;
        await ydotoolMove(at, why);
        await ydotool(["click", YDOTOOL_BUTTON[button]], why);
    },
    doubleClick: async (at) => {
        const route = await pointerRoute(options);
        if (route.via === "portal") {
            return await portalClick(route.portal, at, "left", 2);
        }
        if (route.via === "hands") {
            return await route.hands.pointer(await frame(), pointerActs.click(at, "left", 2));
        }
        if (route.via === "sway") {
            return await swayAt(at, swayPress(SWAY_BUTTON.left, 2));
        }
        const { why } = route;
        await ydotoolMove(at, why);
        await ydotool(["click", "--repeat", "2", "--next-delay", "40", YDOTOOL_BUTTON.left], why);
    },
    drag: async (from, to) => {
        const route = await pointerRoute(options);
        if (route.via === "portal") {
            return await portalDrag(route.portal, from, to);
        }
        if (route.via === "hands") {
            return await route.hands.pointer(await frame(), pointerActs.drag(from, to));
        }
        if (route.via === "sway") {
            return await swayDrag(from, to);
        }
        const { why } = route;
        await ydotoolMove(from, why);
        // 0x40 presses without releasing, 0x80 releases: the two halves of a drag.
        await ydotool(["click", "0x40"], why);
        await ydotoolMove(to, why);
        await ydotool(["click", "0x80"], why);
    },
    // The helper and wtype hand the compositor a keymap with every character the text needs; the portal and ydotool press
    // the keys a layout has, so what they may have skipped is said (layouts.ts).
    type: async (text) => {
        const route = await keyboardRoute(options);
        if (route.via === "portal") {
            const caveat = await portalTypingCaveat(text);
            await route.portal.keysyms(textKeysyms(text));
            return caveat;
        }
        if (route.via === "hands") {
            return void (await route.hands.type(text));
        }
        // `--` marks the text as an argument, not a flag, even if it starts with a dash.
        if (route.via === "wtype") {
            return void (await run("wtype", ["--", text], WTYPE_INSTALL));
        }
        await ydotool(["type", "--", text], route.why);
        return ydotoolTypingCaveat(text);
    },
    key: async (combo) => {
        const route = await keyboardRoute(options);
        if (route.via === "portal") {
            return await portalChord(route.portal, combo);
        }
        if (route.via === "hands") {
            return await route.hands.key(combo);
        }
        if (route.via === "wtype") {
            return void (await run("wtype", wtypeArgs(combo), WTYPE_INSTALL));
        }
        // ydotool's `key` wants evdev keycodes, not names, so this reports the gap rather than mistranslating it.
        throw new DesktopError(noInputMessage("press key combinations", desktopName(), `${route.why}; ydotool, the only tool here, cannot press keys by name`));
    },
    scroll: async (at, direction, amount) => {
        const route = await pointerRoute(options);
        if (route.via === "portal") {
            await portalMove(route.portal, at);
            const steps = direction === "up" || direction === "left" ? -notches(amount) : notches(amount);
            return await route.portal.scroll(direction === "up" || direction === "down" ? 0 : 1, steps);
        }
        if (route.via === "hands") {
            return await route.hands.pointer(await frame(), pointerActs.scroll(at, direction, notches(amount)));
        }
        if (route.via === "sway") {
            return await swayAt(at, swayPress(SWAY_WHEEL[direction], notches(amount)));
        }
        const { why } = route;
        await ydotoolMove(at, why);
        await ydotool(ydotoolScrollArgs(direction, amount), why);
    },
});

/* Every input method, each choosing X11 or Wayland as it is called (one process may serve both, through
   `desktop({ env })`). */
export const linuxInput = (options: InputOptions = {}): InputMethods => {
    const wayland = waylandInput(options);
    const pick = (): InputMethods => (isWayland() ? wayland : x11Input);
    return {
        move: async (to) => await pick().move(to),
        click: async (at, button) => await pick().click(at, button),
        doubleClick: async (at) => await pick().doubleClick(at),
        drag: async (from, to) => await pick().drag(from, to),
        type: async (text) => await pick().type(text),
        key: async (combo) => await pick().key(combo),
        scroll: async (at, direction, amount) => await pick().scroll(at, direction, amount),
    };
};
