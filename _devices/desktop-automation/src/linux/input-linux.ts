import { setTimeout as sleep } from "node:timers/promises";
import { errorMessage } from "@intentic/base/errors";
import { wtypeArgs, xdotoolChord } from "../keys.js";
import { carryOut, clickActs, dragActs, everythingUp, lettingGo, moveActs, notchesOf, type PointerAct, restsHolding, scrollActs, scrollAxis, withoutDrop } from "../pointer-acts.js";
import { environment, has, run, runOutput } from "../run.js";
import { frame, isWayland } from "../screen.js";
import { type Desktop, DesktopError, type MouseButton, type Point, type ScreenFrame, type ScrollDirection } from "../types.js";
import { type Hands, handsOf } from "./hands.js";
import { chordKeysyms, MODIFIER_KEYSYM, textKeysyms } from "./keysyms.js";
import { portalTypingCaveat, ydotoolTypingCaveat } from "./layouts.js";
import { type RemoteDesktop, remoteDesktop } from "./portal.js";
import { cursorTo, swayCommands, swayLayout, swayRunning } from "./sway.js";
import { x11AwaitPerson, x11Point } from "./x11.js";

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
const YDOTOOL_BUTTON = { left: 0, right: 1, middle: 2 } satisfies Record<MouseButton, number>;

const xdotool = (args: readonly string[]): Promise<string> => run("xdotool", args, XDOTOOL_INSTALL);

// xdotool answers a key name it does not know on stderr ("No such key name 'X'. Ignoring it.") and exits 0, so without
// this the press of it is reported as done.
export const unknownKeyIn = (stderr: string): string | undefined => /No such key name '([^']*)'/.exec(stderr)?.[1];

// Everything the pointer does goes through one door per way in, which takes the steps worked out in pointer-acts.ts. False
// when the desktop says that nothing took what was dragged.
type Pointing = (acts: readonly PointerAct[]) => Promise<false | undefined>;

const spot = (at: Point): [string, string] => [String(Math.round(at.x)), String(Math.round(at.y))];

// X11 has no scroll axis: the wheel is buttons 4/5 (vertical) and 6/7 (horizontal).
const XDOTOOL_WHEEL = { up: "4", down: "5", left: "6", right: "7" } satisfies Record<ScrollDirection, string>;

const xdotoolWords = (act: PointerAct): string[] => {
    switch (act[0]) {
        case "move":
            return ["mousemove", ...spot(act[1])];
        case "press":
            return ["mousedown", XDOTOOL_BUTTON[act[1]]];
        case "release":
        case "drop":
            return ["mouseup", XDOTOOL_BUTTON[act[1]]];
        case "key":
            return [act[2] === "down" ? "keydown" : "keyup", act[1]];
        case "scroll":
            return ["click", "--repeat", String(notchesOf(act[2])), XDOTOOL_WHEEL[act[1]]];
        case "rest":
            return ["sleep", String(act[1] / 1_000)];
    }
};

// 40 ms between two clicks of one double click, so that toolkits register both, as xdotool's own --delay 40 had it.
const X11_CLICK_GAP_MS = 40;

// Pointer actions go straight over the X11 wire with XTEST (~0.09 ms vs ~110 ms per xdotool spawn). One that holds a button
// for a while goes as one chain of one xdotool where there is one: it finishes whatever becomes of this process, where the
// server drops the rest of what a closed connection asked for and leaves the button down (Xvfb, 2027-01-02).
const x11Pointing: Pointing = async (acts) => {
    await x11AwaitPerson();
    const outlives = restsHolding(acts) && (await has("xdotool"));
    if (outlives || !(await x11Point(acts))) {
        try {
            await xdotool(withoutDrop(acts).flatMap(xdotoolWords));
        } catch (error) {
            // best effort: it may have been stopped while it held something, and its own failure is the answer
            await x11Point(everythingUp(acts)).catch(() => undefined);
            throw error;
        }
    }
    return undefined;
};

type KeyboardMethods = Pick<Desktop, "type" | "key">;

// Typing and key chords stay on xdotool for layout/Unicode remapping, per-key pacing and X11 keysym name validation.
const x11Keyboard: KeyboardMethods = {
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
};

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
const openRoute = async ({ tokenFile, hands: command }: InputOptions): Promise<Extract<Route, { via: "portal" | "hands" }> | { readonly via: "neither"; readonly why: string; readonly helper?: string }> => {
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
    return without === undefined ? { via: "neither", why } : { via: "neither", why: `${why}; the keyboard and pointer of its own did not start (${without})`, helper: without };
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

// A way in that has a pointer and no keyboard cannot hold a key for a click.
const withoutKeys = (acts: readonly PointerAct[], why: string): readonly Exclude<PointerAct, readonly ["key", ...unknown[]]>[] =>
    acts.map((act) => {
        if (act[0] === "key") {
            throw new DesktopError(`This desktop lets the agent hold no key while it clicks (${why}), so nothing was clicked.`);
        }
        return act;
    });

// Sway's own socket, with everything between two rests in one round trip. `-` is the seat in use.
const swayPointing = async (acts: readonly PointerAct[]): Promise<undefined> => {
    const steps = withoutKeys(withoutDrop(acts), "the helper that has a keyboard did not start");
    const layout = await swayLayout();
    const words = (act: PointerAct): string[] => {
        switch (act[0]) {
            case "move":
                return [cursorTo(layout, act[1])];
            case "press":
            case "release":
                return [`seat - cursor ${act[0]} ${SWAY_BUTTON[act[1]]}`];
            case "scroll":
                return Array.from({ length: notchesOf(act[2]) }, () => [`seat - cursor press ${SWAY_WHEEL[act[1]]}`, `seat - cursor release ${SWAY_WHEEL[act[1]]}`]).flat();
            default:
                return [];
        }
    };
    const done: PointerAct[] = [];
    let next: string[] = [];
    try {
        for (const act of steps) {
            if (act[0] === "rest") {
                await swayCommands(...next);
                next = [];
                await sleep(act[1]);
            } else {
                done.push(act);
                next.push(...words(act));
            }
        }
        await swayCommands(...next);
    } catch (error) {
        // best effort: the failure itself is the answer
        await swayCommands(...lettingGo(done).flatMap(words)).catch(() => undefined);
        throw error;
    }
    return undefined;
};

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

// The portal takes a part of a notch as the smooth scrolling of a touchpad, in the desktop's units.
const PORTAL_NOTCH = 15;

export const portalPointing = async (
    portal: Pick<RemoteDesktop, "motion" | "button" | "keysym" | "scroll" | "scrollSmoothly">,
    acts: readonly PointerAct[],
    // Read once for all of it, rather than before every move.
    screen: ScreenFrame,
): Promise<undefined> => {
    await carryOut(
        withoutDrop(acts),
        async (act) => {
            switch (act[0]) {
                case "move":
                    return await portal.motion(act[1], screen);
                case "press":
                    return await portal.button(act[1], true);
                case "release":
                case "drop":
                    return await portal.button(act[1], false);
                case "key":
                    return await portal.keysym(MODIFIER_KEYSYM[act[1]], act[2] === "down");
                case "scroll": {
                    const { axis, sign } = scrollAxis(act[1]);
                    return await (Number.isInteger(act[2]) ? portal.scroll(axis, sign * act[2]) : portal.scrollSmoothly(axis, sign * act[2] * PORTAL_NOTCH));
                }
            }
        },
        sleep,
    );
    return undefined;
};

// A program per step, and a click as one: 0x40 presses, 0x80 lets go, 0xC0 is both. The wheel's `-y` is REL_WHEEL (positive
// scrolls up), its `-x` REL_HWHEEL (positive scrolls right).
const ydotoolPointing = async (acts: readonly PointerAct[], why: string): Promise<undefined> => {
    const steps = withoutKeys(withoutDrop(acts), "ydotool, the only tool here, presses no key by name");
    const at = (index: number): PointerAct | undefined => steps[index];
    const isClick = (index: number): boolean => at(index)?.[0] === "press" && at(index + 1)?.[0] === "release";
    const words = (act: PointerAct, index: number): string[] => {
        switch (act[0]) {
            case "move": {
                const [x, y] = spot(act[1]);
                return ["mousemove", "--absolute", "-x", x, "-y", y];
            }
            case "press":
                return ["click", `0x${((isClick(index) ? 0xc0 : 0x40) + YDOTOOL_BUTTON[act[1]]).toString(16).toUpperCase()}`];
            case "release":
                return isClick(index - 1) ? [] : ["click", `0x${(0x80 + YDOTOOL_BUTTON[act[1]]).toString(16).toUpperCase()}`];
            case "scroll": {
                const { axis, sign } = scrollAxis(act[1]);
                const turned = sign * notchesOf(act[2]);
                return ["mousemove", "--wheel", "-x", String(axis === 1 ? turned : 0), "-y", String(axis === 0 ? -turned : 0)];
            }
            default:
                return [];
        }
    };
    const planned = new Map(steps.map((act, index) => [act as PointerAct, words(act, index)]));
    await carryOut(
        steps,
        async (act) => {
            const args = planned.get(act) ?? words(act, -1);
            if (args.length > 0) {
                await ydotool(args, why);
            }
        },
        sleep,
    );
    return undefined;
};

const waylandPointing =
    (options: InputOptions): Pointing =>
    async (acts) => {
        const route = await pointerRoute(options);
        switch (route.via) {
            case "portal":
                return await portalPointing(route.portal, acts, await frame());
            case "hands":
                return await route.hands.point(await frame(), acts);
            case "sway":
                return await swayPointing(acts);
            case "ydotool":
                return await ydotoolPointing(acts, route.why);
        }
    };

const waylandKeyboard = (options: InputOptions): KeyboardMethods => ({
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
});

// What takes fingers from a program: the helper on Intentic OS, and nothing else on Linux.
const fingersOf = async (options: InputOptions): Promise<Hands> => {
    const route = isWayland() ? await openRoute(options) : undefined;
    if (route?.via !== "hands") {
        const why =
            route?.via === "neither" && route.helper !== undefined
                ? `The helper that lends fingers did not start (${route.helper}).`
                : `${isWayland() ? desktopName() : "An X11 desktop"} takes no touch and no pinch from a program.`;
        throw new DesktopError(`${why} Use the mouse: left_click for a tap, scroll for a swipe, and scroll with \`holding: ["ctrl"]\` to zoom.`);
    }
    return route.hands;
};

/* Every input method, each choosing X11 or Wayland as it is called (one process may serve both, through
   `desktop({ env })`). */
export const linuxInput = (options: InputOptions = {}): Pick<Desktop, "move" | "click" | "drag" | "touch" | "pinch" | "type" | "key" | "scroll"> => {
    const wayland = { point: waylandPointing(options), gapMs: 0, ...waylandKeyboard(options) };
    const x11 = { point: x11Pointing, gapMs: X11_CLICK_GAP_MS, ...x11Keyboard };
    const pick = (): typeof wayland => (isWayland() ? wayland : x11);
    return {
        move: async (to) => void (await pick().point(moveActs(to))),
        click: async (at, button, press) => void (await pick().point(clickActs(at, button, press, pick().gapMs))),
        drag: async (path, press) => await pick().point(dragActs(path, press)),
        scroll: async (at, direction, amount, holding) => void (await pick().point(scrollActs(at, direction, amount, holding))),
        touch: async (path, ms) => await (await fingersOf(options)).touch(await frame(), path, ms),
        pinch: async (at, scale) => await (await fingersOf(options)).pinch(await frame(), at, scale),
        type: async (text) => await pick().type(text),
        key: async (combo) => await pick().key(combo),
    };
};
