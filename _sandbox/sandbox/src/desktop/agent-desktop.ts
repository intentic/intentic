import { type ChildProcess, spawn } from "node:child_process";
import { exec } from "@intentic/base/git";
import { type Desktop, DesktopError, desktop } from "@intentic/desktop-automation";
import type { DesktopState, DesktopWindow } from "@intentic/sandbox-contract/schemas/terminal";
import { adoptDisplay, type Display, displayOf, ensureDisplay } from "../browser/cast/display.js";
import { watchXEvents } from "../browser/events/x-events.js";
import { imageCarries } from "../image/image-file.js";
import { publishRuntimeChange } from "../seams/runtime-feed.js";
import { desktopShellPrefix, ensureDesktopBus, screenEnv } from "./desktop-bus.js";

/* The sandbox's own desktop: one virtual X display beside the browsers' (display.ts), with a window manager on it, that
   an agent drives through the `desktop` tools and the owner can watch and take over. For whatever has a window and no
   other way in: an app the agent is building, a GUI installer, a native tool's settings. One per sandbox, shared by
   every conversation, since a desktop is a place rather than a session. */

export const DESKTOP_KEY = "desktop";

// WXGA, the size computer-use models are trained around: a screenshot of it is read whole, with nothing shrunk, so
// every coordinate the agent reads off it is a real pixel.
export const DESKTOP_SIZE = { width: 1280, height: 800 } as const;

// What the desktop needs that the browser pack brings (Xvfb, ffmpeg for its picture, xdotool for its hands), and what
// it adds for windows (openbox to manage them, wmctrl and xwininfo to list them, xclip for the clipboard). The first
// three decide whether the tools are offered at all; the rest degrade one tool each, with a sentence saying so.
const REQUIRED = ["/usr/bin/Xvfb", "/usr/bin/ffmpeg", "/usr/bin/xdotool"] as const;

export const desktopAvailable = (): boolean => REQUIRED.every(imageCarries);

// The window manager, per display it was started on. Without one, windows open undecorated at (0,0), focus follows
// nothing and wmctrl has nothing to ask: it is what makes the display a desktop.
const managers = new Map<string, ChildProcess>();

// Whoever waits on the desktop's windows: a window's view following its window off the list, a use waiting for the
// window manager. Told each time the list or the focus changes, the root's watch ends, or the window manager exits.
const moved = new Set<() => void>();

const tellMoved = (): void => {
    for (const listener of moved) {
        listener();
    }
};

/** Calls `listener` each time the desktop's windows may have changed (one opened, closed or took the focus); answers how to stop. */
export const onDesktopWindows = (listener: () => void): (() => void) => {
    moved.add(listener);
    return () => moved.delete(listener);
};

const managerRunning = (display: Display): boolean => {
    const running = managers.get(display.name);
    return running !== undefined && running.exitCode === null && running.signalCode === null;
};

const startWindowManager = (display: Display): void => {
    if (managerRunning(display)) {
        return;
    }
    // A manager left from a previous daemon life (the display is adopted across restarts) makes this one exit at once
    // with "another window manager is already running", which is the outcome wanted. In a process group of its own, as
    // its display is, so a crashed daemon's group going with it leaves the desktop whole.
    const child = spawn("openbox", [], { env: { ...process.env, DISPLAY: display.name }, stdio: "ignore", detached: true });
    // Not installed until the sandbox is rebuilt with the browser pack: the desktop still works, undecorated.
    child.on("error", () => {
        managers.delete(display.name);
        tellMoved();
    });
    // Exited (another manager already holds the screen): a use waiting for it to take the screen waits no longer.
    child.on("exit", tellMoved);
    child.unref();
    managers.set(display.name, child);
};

/* What is on the desktop: which windows, off the window manager's client list (_NET_CLIENT_LIST on the root, the list
   wmctrl reads), and which of them has the keyboard (_NET_ACTIVE_WINDOW). Watched rather than polled: xev hears every
   property change on the root (x-events.ts), and a change to either is read once with xprop, so the rail tile and the
   view hear of a window as it opens, closes or takes the focus, and an idle desktop costs one sleeping process. It is
   what tells an empty desktop, which is all black, from a picture that never arrived.

   Not `xprop -spy` on the two properties, as before 2026-12-07: a spy started before openbox has made the two atoms (a
   fresh display, where both start together) answers "no such atom" once and is deaf for good, which left the list
   unknown and every first use of the desktop waiting out MANAGER_WAIT_MS (measured). */

// The ids one line of xprop names ("…: window id # 0x400024, 0x400031"), as numbers, none on an empty desktop. Numbers
// because xprop spells an id 0x400024 and wmctrl 0x00400024. Undefined for anything else, "not found" included: a
// display with no window manager on it has no list to read.
export const clientIds = (line: string): readonly number[] | undefined => {
    const list = /^_NET_CLIENT_LIST\(WINDOW\): window id #(.*)$/.exec(line.trim());
    return list === null ? undefined : (list[1]?.match(/0x[0-9a-f]+/gi) ?? []).map(Number);
};

// The window with the keyboard, off the same read; 0 when none has it, undefined for a line about something else.
export const activeWindow = (line: string): number | undefined => {
    const active = /^_NET_ACTIVE_WINDOW\(WINDOW\): window id # (0x[0-9a-f]+)/i.exec(line.trim());
    return active?.[1] === undefined ? undefined : Number(active[1]);
};

const XPROP = "/usr/bin/xprop";
const ROOT_ATOMS: ReadonlySet<string> = new Set(["_NET_CLIENT_LIST", "_NET_ACTIVE_WINDOW"]);
// A display that stopped answering must not hold a read of its root forever.
const ROOT_READ_MS = 3_000;

let clients: readonly number[] | undefined;
let active: number | undefined;
// The watch on the root's properties, while there is one: its stop.
let watcher: (() => void) | undefined;

const sameIds = (left: readonly number[] | undefined, right: readonly number[]): boolean =>
    left !== undefined && left.length === right.length && left.every((id, index) => id === right[index]);

// One line of a read of the root: the list (the first one too, which is what a use waits for, managerUp) or the focus.
const heardRoot = (display: Display, line: string): void => {
    const ids = clientIds(line);
    if (ids !== undefined) {
        if (!sameIds(clients, ids)) {
            clients = ids;
            publishRuntimeChange("desktop");
            followTitles(display);
            tellMoved();
        }
        return;
    }
    const focus = activeWindow(line);
    if (focus !== undefined && focus !== active) {
        active = focus;
        publishRuntimeChange("desktop");
        tellMoved();
    }
};

// The watch a read is under way for, and whether a change came in during it: one read at a time per watch, and one more
// after a burst. A read left over from a watch that ended does not stand in for the next watch's first one.
let reading: (() => void) | undefined;
let readAgain = false;

const readRoot = async (display: Display, watch: () => void): Promise<void> => {
    if (reading === watch) {
        readAgain = true;
        return;
    }
    reading = watch;
    try {
        do {
            readAgain = false;
            const read = await exec(XPROP, ["-root", "_NET_CLIENT_LIST", "_NET_ACTIVE_WINDOW"], {
                env: { ...process.env, DISPLAY: display.name },
                timeout: ROOT_READ_MS,
            })
                // a display that did not answer leaves what was heard last; its next change reads again.
                .catch(() => undefined);
            if (watcher !== watch) {
                return;
            }
            for (const line of read?.stdout.split("\n") ?? []) {
                heardRoot(display, line);
            }
        } while (readAgain);
    } finally {
        if (reading === watch) {
            reading = undefined;
        }
    }
};

const watchWindows = (display: Display): void => {
    if (watcher !== undefined || !imageCarries(XPROP)) {
        return;
    }
    const stop = watchXEvents(
        display.name,
        "root",
        ["property"],
        (event) => {
            if (event.atom !== undefined && ROOT_ATOMS.has(event.atom)) {
                void readRoot(display, stop ?? (() => undefined));
            }
        },
        // Its display gone (or the watch itself), the list is nobody's: the next start of the desktop watches afresh.
        () => {
            if (watcher === stop) {
                watcher = undefined;
                clients = undefined;
                active = undefined;
                publishRuntimeChange("desktop");
                followTitles(display);
                tellMoved();
            }
        },
    );
    if (stop === undefined) {
        return;
    }
    watcher = stop;
    // What the root says already: a desktop adopted, or a window manager quicker than the watch.
    void readRoot(display, stop);
};

// Whether the window manager still lists this window: undefined while there is no list to ask (the root has not been
// read yet, or there is no window manager), which is not the same as gone.
export const windowListed = (id: string): boolean | undefined => (clients === undefined ? undefined : clients.includes(Number(id)));

/** The ids on the window manager's list now, as numbers; undefined while there is no list to read. */
export const listedWindows = (): readonly number[] | undefined => clients;

// The desktop as desktop-automation drives it: its display, its session bus and the image's cua-driver, which together
// give `elements`, `element` and `elementAct` a window's accessibility tree (desktop-bus.ts).
const screenOn = (display: Display): Desktop => desktop({ env: screenEnv(display) });

// Each window as the contract names it, read the way the agent's list_windows reads it. Undefined where there is no
// window manager to ask, or no wmctrl to ask it with.
const readList = async (display: Display): Promise<DesktopWindow[] | undefined> => {
    try {
        const windows = await screenOn(display).windows();
        return windows.map(({ id, app, title, focused }) => ({ id, app, title, focused }));
    } catch {
        // a desktop with no window manager, or no wmctrl, has no list to give; `list` is then absent.
        return undefined;
    }
};

/* A title changes on the window, not on the root, so the root's watch never hears of it. While somebody has the view
   open, each listed window is watched for its own name and class changing (an xev per window, its PropertyNotify), and
   the list is read again on each change and pushed like any other; with nobody looking nothing is watched, and the next
   look reads the list fresh anyway. */

// The properties a listed window's title and app are read from (wmctrl's title, desktop-automation's app).
const TITLE_ATOMS: ReadonlySet<string> = new Set(["WM_NAME", "_NET_WM_NAME", "WM_CLASS"]);

// The list as last answered or pushed, as one string, so a read that finds the same list says nothing.
let told: string | undefined;
let viewers = 0;
// The watch on each listed window's title, by its id, kept only while a view is open.
const titleWatches = new Map<number, () => void>();
// A read under way, and whether a change came in during it: one read at a time, and one more after a burst.
let relisting = false;
let relistAgain = false;

const relist = async (): Promise<void> => {
    if (relisting) {
        relistAgain = true;
        return;
    }
    relisting = true;
    try {
        do {
            relistAgain = false;
            const display = displayOf(DESKTOP_KEY);
            const list = display === undefined ? undefined : await readList(display);
            const said = list === undefined ? undefined : JSON.stringify(list);
            if (said !== undefined && said !== told) {
                told = said;
                publishRuntimeChange("desktop");
            }
        } while (relistAgain);
    } finally {
        relisting = false;
    }
};

// Keeps one title watch per listed window while a view is open, none otherwise: started for a window that joined the
// list, ended for one that left it (or all of them, once the last view closes or the list is gone).
const followTitles = (display: Display): void => {
    const wanted = viewers > 0 ? new Set(clients ?? []) : new Set<number>();
    for (const [id, stop] of titleWatches) {
        if (!wanted.has(id)) {
            stop();
            titleWatches.delete(id);
        }
    }
    for (const id of wanted) {
        if (titleWatches.has(id)) {
            continue;
        }
        const stop = watchXEvents(
            display.name,
            `0x${id.toString(16)}`,
            ["property"],
            (event) => {
                if (event.atom !== undefined && TITLE_ATOMS.has(event.atom)) {
                    void relist();
                }
            },
            // The window is gone, which the list says by itself; a later change of the list watches what is left.
            () => {
                if (titleWatches.get(id) === stop) {
                    titleWatches.delete(id);
                }
            },
        );
        if (stop !== undefined) {
            titleWatches.set(id, stop);
        }
    }
};

// One open desktop view, for as long as the returned release is not called.
export const desktopWatched = (): (() => void) => {
    viewers += 1;
    const display = displayOf(DESKTOP_KEY);
    if (display !== undefined) {
        followTitles(display);
    }
    let released = false;
    return () => {
        if (released) {
            return;
        }
        released = true;
        viewers -= 1;
        const at = displayOf(DESKTOP_KEY);
        if (at !== undefined) {
            followTitles(at);
        } else if (viewers === 0) {
            for (const stop of titleWatches.values()) {
                stop();
            }
            titleWatches.clear();
        }
    };
};

// Where one window is on the screen right now, off `xwininfo -id` ("Absolute upper-left X:  51", "Width: 300"): its
// inside, without the frame the window manager draws, the same rectangle list_windows reports. Undefined for output
// that does not say.
export const windowPlace = (output: string): { x: number; y: number; width: number; height: number } | undefined => {
    const field = (name: string): number | undefined => {
        const found = new RegExp(`^\\s*${name}:\\s*(-?\\d+)\\s*$`, "m").exec(output);
        return found?.[1] === undefined ? undefined : Number(found[1]);
    };
    const x = field("Absolute upper-left X");
    const y = field("Absolute upper-left Y");
    const width = field("Width");
    const height = field("Height");
    return x === undefined || y === undefined || width === undefined || height === undefined ? undefined : { x, y, width, height };
};

const XWININFO = "/usr/bin/xwininfo";
// A display that stopped answering must not hold the view's next look forever.
const PLACE_TIMEOUT_MS = 3_000;

// One window's place, or "gone" once X itself says there is no such window. Undefined when the read failed for any
// other reason (no xwininfo, a slow display): the caller keeps what it had and asks again.
export const readWindowPlace = async (display: Display, id: string): Promise<ReturnType<typeof windowPlace> | "gone"> => {
    try {
        const { stdout } = await exec(XWININFO, ["-id", id], { env: { ...process.env, DISPLAY: display.name }, timeout: PLACE_TIMEOUT_MS });
        return windowPlace(stdout);
    } catch (error) {
        const said = error instanceof Error && "stderr" in error ? String(error.stderr) : "";
        // any failure but "no such window" is a read to retry, said by the undefined answer.
        return /No such window|BadWindow|Bad Drawable/i.test(said) ? "gone" : undefined;
    }
};

export interface AgentDesktop {
    readonly display: Display;
    readonly screen: Desktop;
    // What goes before a command in the agent's own shell for its window to open here and be readable: the display, and
    // the session bus when one runs ("DISPLAY=:99 DBUS_SESSION_BUS_ADDRESS=unix:path=…").
    readonly shellPrefix: string;
}

/* A window mapped while openbox is still taking the screen is never managed: it stays unmapped and off the client list
   for good, so the first program an agent starts on a desktop just started could never be seen, listed or clicked.
   Measured 2026-11-20: 14 of 20 xmessage windows started together with openbox were lost, none of 70 started once the
   root carried openbox's client list (about 30 ms after its start). So a use waits for that list, which the root's
   watch hears, unless there is no watch to hear it (no xprop or xev) or no window manager starting (openbox absent, or
   exited because another one already holds the screen, whose list the watch then reads at once). */
const MANAGER_WAIT_MS = 5_000;

// Resolves once one of those holds, each of them told by the event that makes it so (tellMoved): the root's first list,
// its watch's exit, the window manager's exit. Five seconds at most.
const managerUp = (display: Display): Promise<void> => {
    const up = (): boolean => clients !== undefined || watcher === undefined || !managerRunning(display);
    if (up()) {
        return Promise.resolve();
    }
    return new Promise((resolve) => {
        const done = (): void => {
            clearTimeout(deadline);
            stop();
            resolve();
        };
        const deadline = setTimeout(done, MANAGER_WAIT_MS);
        const stop = onDesktopWindows(() => {
            if (up()) {
                done();
            }
        });
    });
};

// The desktop, started on first use: a turn that never calls a desktop tool never pays for a display.
export const agentDesktop = async (): Promise<AgentDesktop> => {
    const before = displayOf(DESKTOP_KEY);
    const display = await ensureDisplay(DESKTOP_KEY, DESKTOP_SIZE);
    startWindowManager(display);
    watchWindows(display);
    await managerUp(display);
    await ensureDesktopBus(display);
    if (before?.name !== display.name) {
        publishRuntimeChange("desktop");
    }
    return { display, screen: screenOn(display), shellPrefix: desktopShellPrefix(display) };
};

// Asked once per daemon life: after that a desktop this process does not know of is one nobody has started.
let adoptionAsked = false;

// The desktop's display while it is up, never started; one a previous daemon life left running is adopted on the first
// ask, its windows still there to be seen.
const displayUp = async (): Promise<Display | undefined> => {
    const display = displayOf(DESKTOP_KEY);
    if (display !== undefined || adoptionAsked) {
        return display;
    }
    adoptionAsked = true;
    return adoptDisplay(DESKTOP_KEY);
};

/** The desktop while it is up, for a look at its windows: undefined when there is none, which this never starts. */
export const runningDesktop = async (): Promise<Pick<AgentDesktop, "display" | "screen"> | undefined> => {
    const display = await displayUp();
    return display === undefined ? undefined : { display, screen: screenOn(display) };
};

/** Asks a window on the desktop to close, as its close button does: its app may ask something first, or refuse. */
export const closeDesktopWindow = async (id: string): Promise<void> => {
    const display = await displayUp();
    if (display !== undefined) {
        await exec("wmctrl", ["-i", "-c", id], { env: { ...process.env, DISPLAY: display.name }, timeout: ROOT_READ_MS })
            // a window gone already has nothing to close; one that would not is still listed, which the caller reads.
            .catch(() => undefined);
    }
};

// Whether the desktop is up and what is on it (system.desktop). Never starts one, since a look at the rail is not a use
// of it.
export const desktopState = async (): Promise<DesktopState> => {
    const display = await displayUp();
    if (display === undefined) {
        return { running: false };
    }
    watchWindows(display);
    const state: DesktopState = { running: true, display: display.name };
    if (clients !== undefined) {
        state.windows = clients.length;
    }
    const list = await readList(display);
    if (list !== undefined) {
        state.list = list;
        // The root may not have been read yet on a desktop just started or adopted; the list has, and counts the same windows.
        state.windows ??= list.length;
        told = JSON.stringify(list);
    }
    return state;
};

/* Who holds the desktop. The owner takes it by taking control from their view, and holds it until they hand it back or
   close the view; while they hold it every agent action is refused, so the agent never clicks into what a person is in
   the middle of. Looking is never refused: a screenshot changes nothing. */

// The views driving the desktop now. Their input goes to castd, which the daemon never sees, so a hold has no idle end.
let openHolds = 0;

/** Holds the desktop for the owner until the returned release is called. */
export const ownerHoldOpen = (): (() => void) => {
    openHolds += 1;
    let released = false;
    return () => {
        if (!released) {
            released = true;
            openHolds -= 1;
        }
    };
};

export const ownerHolds = (): boolean => openHolds > 0;

export class DesktopHeldError extends DesktopError {}

export const assertAgentMayDrive = (): void => {
    if (ownerHolds()) {
        throw new DesktopHeldError(
            `Refused: the owner is using this desktop right now, from their view in the editor. Wait for them to hand it back ` +
                `(when they press Hand back or close their view), then take a fresh screenshot: the screen will have changed under you.`,
        );
    }
};
