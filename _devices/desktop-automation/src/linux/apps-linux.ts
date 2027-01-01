import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { looksLikeUrl, parseWmctrl, parseXwininfoTree, withAbsoluteBounds } from "../parse.js";
import { environment, has, run } from "../run.js";
import { isWayland } from "../screen.js";
import { DesktopError, type WindowInfo } from "../types.js";
import { XDOTOOL_INSTALL } from "./input-linux.js";
import { swayCommands, swayRunning, swayWindows } from "./sway.js";
import { x11FocusWindow, x11Windows } from "./x11.js";

// Linux window listing/control. X11 uses wmctrl/xdotool. Wayland mostly refuses by design (a compositor won't let
// one client enumerate another's windows); the wlroots family (sway, Hyprland) exposes an i3-style `get_tree` IPC
// instead, so only sway is supported and everything else gets an explanatory error rather than an empty list.

const WMCTRL_INSTALL = "sudo apt install wmctrl  (or your distro's package)";
const CLIP_INSTALL_X11 = "sudo apt install xclip";
const CLIP_INSTALL_WAYLAND = "sudo apt install wl-clipboard";

const waylandDesktop = (): "GNOME" | "KDE" | undefined => {
    const named = (environment()["XDG_CURRENT_DESKTOP"] ?? "").toUpperCase();
    return named.includes("GNOME") ? "GNOME" : named.includes("KDE") ? "KDE" : undefined;
};

/* (2026-12-04) GNOME Shell answers a window list only to its own extensions (org.gnome.Shell.Eval has been closed
   since GNOME 41), and Intentic installs none into the person's desktop; KWin answers only to a KWin script. So each
   says which it is and what to do instead, rather than a generic refusal that reads as a fault. */
const noWindowList = (): string => {
    const named = waylandDesktop();
    if (named === "GNOME") {
        return "GNOME on Wayland gives no program a list of its windows: only a GNOME Shell extension could read one, and Intentic installs none. Take a screenshot to see what is open; to bring a window forward, click it, or press super and click it in the overview.";
    }
    if (named === "KDE") {
        return "KDE Plasma on Wayland gives a window list only to KWin scripts, which this agent does not run. Take a screenshot to see what is open; to bring a window forward, click it, or its entry in the task bar.";
    }
    return "This Wayland session does not let a program list other windows: the compositor refuses it by design, and only sway offers an IPC this agent reads. Take a screenshot to see what is open, or sign in to an Xorg session for full window control.";
};

const noWindowFocus = (): string =>
    `${waylandDesktop() === undefined ? "This Wayland session" : `${waylandDesktop()} on Wayland`} does not let a program focus another window. Click the window with the pointer instead, or sign in to an Xorg session.`;

// A window id as each lister spells it, checked before it reaches a command (parse.ts `isWindowId`). Sway reads what it
// is sent as its commands, where `;` or `,` starts another one and `exec` runs a program, so a sway container id is
// decimal digits and nothing more; an X window id is wmctrl's hex or xdotool's decimal.
const SWAY_CONTAINER = /^\d{1,20}$/;
const X_WINDOW = /^(?:\d{1,20}|0x[0-9a-f]{1,16})$/i;

const checkedId = (id: string, spelling: RegExp): string => {
    if (!spelling.test(id)) {
        throw new DesktopError(`"${id}" is not a window id from this device's window list.`);
    }
    return id;
};

const readXwininfoTree = async (): Promise<string> => ((await has("xwininfo")) ? await run("xwininfo", ["-root", "-tree"]).catch(() => "") : "");

// Some X11 clients (including ONLYOFFICE) omit WM_CLIENT_MACHINE. Debian's wmctrl can crash while
// listing them, losing every window on the desktop. Read the same managed clients from the root
// property in that case, using the geometry we already read. A client can close between these reads.
const clientsOf = async (tree: ReturnType<typeof parseXwininfoTree>, active: string): Promise<WindowInfo[]> => {
    const list = await run("xprop", ["-notype", "-root", "_NET_CLIENT_LIST"]);
    if (!list.startsWith("_NET_CLIENT_LIST: window id #")) {
        throw new DesktopError("The X11 window manager did not report its windows.");
    }
    const candidates = [...list.matchAll(/0x[0-9a-f]+/gi)]
        .map(([raw]) => ({ raw, bounds: tree.get(Number(raw)) }))
        .filter((entry): entry is { readonly raw: string; readonly bounds: NonNullable<ReturnType<typeof tree.get>> } => entry.bounds !== undefined);
    const activeNum = Number(active);
    const read = await Promise.all(
        candidates.map(async ({ raw, bounds }): Promise<WindowInfo | undefined> => {
            const text = await run("xprop", ["-notype", "-id", raw, "_NET_WM_PID", "WM_CLASS", "_NET_WM_NAME", "WM_NAME"]).catch(() => undefined);
            if (text === undefined) {
                return undefined;
            }
            const pid = Number(/^_NET_WM_PID = (\d+)$/m.exec(text)?.[1]);
            const window: WindowInfo = {
                id: `0x${raw.slice(2).padStart(8, "0")}`,
                title: /^_NET_WM_NAME = "(.*)"$/m.exec(text)?.[1] ?? /^WM_NAME = "(.*)"$/m.exec(text)?.[1] ?? "",
                app: /^WM_CLASS = ".*", "(.*)"$/m.exec(text)?.[1] ?? "unknown",
                bounds,
                focused: Number(raw) === activeNum,
            };
            return pid > 0 ? { ...window, pid } : window;
        }),
    );
    return read.filter((window): window is WindowInfo => window !== undefined);
};

const WEB_PAGE = /^(?:https?:\/\/|www\.)/i;

/* What opens `target`: xdg-open, or on Intentic OS, which has none, the app its screen is (2026-12-31): a web page is a tab
   of Intentic Browser's on the monitor the person is at, a file or a folder the app's own page of it. */
const openerOf = async (target: string): Promise<readonly [string, readonly string[]]> => {
    if (await has("xdg-open")) {
        return ["xdg-open", [target]];
    }
    if (!(await has("intentic-desktop"))) {
        throw new DesktopError(`This device has no "xdg-open" to open "${target}" with.`, "sudo apt install xdg-utils");
    }
    if (WEB_PAGE.test(target)) {
        return ["intentic-desktop", ["--browser", target.replace(/^www\./i, "https://www.")]];
    }
    if (/^file:\/\//i.test(target) || existsSync(target)) {
        return ["intentic-desktop", [existsSync(target) ? resolve(target) : target]];
    }
    throw new DesktopError(`Nothing on this device opens "${target}": it opens web pages, files and folders.`);
};

export const linuxApps = {
    windows: async (): Promise<WindowInfo[]> => {
        if (isWayland()) {
            if (swayRunning()) {
                return await swayWindows();
            }
            throw new DesktopError(noWindowList());
        }
        // Direct X11 wire EWMH read (~0.5 ms vs spawning xdotool + wmctrl + xwininfo ~230 ms).
        const direct = await x11Windows();
        if (direct !== undefined) {
            return direct;
        }
        // Active window, client list and xwininfo tree are independent reads; run them in parallel rather than serially.
        const [active, wmctrlOut, tree] = await Promise.all([
            // no window holding the focus (an empty desktop) leaves `focused` unset, not the list unread
            run("xdotool", ["getactivewindow"], XDOTOOL_INSTALL).catch(() => ""),
            run("wmctrl", ["-lGpx"], WMCTRL_INSTALL).catch((error: unknown) => ({ error })),
            // xwininfo's tree only corrects the bounds; without it wmctrl's own stand
            readXwininfoTree(),
        ]);
        if (typeof wmctrlOut !== "string") {
            if (tree === "" || !(await has("xprop"))) {
                throw wmctrlOut.error;
            }
            return clientsOf(parseXwininfoTree(tree), active);
        }
        const listed = parseWmctrl(wmctrlOut, active.trim() === "" ? undefined : active.trim());
        return withAbsoluteBounds(listed, parseXwininfoTree(tree));
    },

    focusWindow: async (id: string): Promise<void> => {
        if (isWayland()) {
            if (swayRunning()) {
                return await swayCommands(`[con_id=${checkedId(id, SWAY_CONTAINER)}] focus`);
            }
            throw new DesktopError(noWindowFocus());
        }
        const checked = checkedId(id, X_WINDOW);
        if (await x11FocusWindow(checked)) {
            return;
        }
        // windowactivate, not windowfocus: it also raises the window and switches desktop, matching "bring it up".
        await run("xdotool", ["windowactivate", "--sync", checked], XDOTOOL_INSTALL);
    },

    // A URL or existing file goes to what the desktop opens things with; anything else is a program to start, decided by
    // looking rather than guessing. Detached with streams discarded, so this agent isn't the parent a launched app's
    // lifetime depends on.
    launch: async (target: string): Promise<void> => {
        const [command, args] =
            looksLikeUrl(target) || existsSync(target)
                ? await openerOf(target)
                : ([target.split(/\s+/)[0] ?? target, target.split(/\s+/).slice(1)] as const);
        const child = spawn(command, [...args], { detached: true, stdio: "ignore", env: environment() });
        child.unref();
        // Spawn errors arrive asynchronously: answered on the child's own `spawn` or `error`, whichever it raises, rather
        // than after a fixed 50 ms that a slow spawn could outlast.
        await new Promise<void>((resolvePromise, reject) => {
            child.once("error", (error) => reject(new DesktopError(`Could not start "${target}": ${error.message}`)));
            child.once("spawn", () => resolvePromise());
        });
    },

    readClipboard: async (): Promise<string> =>
        isWayland()
            ? await run("wl-paste", ["--no-newline"], CLIP_INSTALL_WAYLAND)
            : await run("xclip", ["-selection", "clipboard", "-o"], CLIP_INSTALL_X11),

    writeClipboard: async (text: string): Promise<void> => {
        const [command, args, install] = isWayland()
            ? (["wl-copy", [], CLIP_INSTALL_WAYLAND] as const)
            : (["xclip", ["-selection", "clipboard"], CLIP_INSTALL_X11] as const);
        await setClipboard(command, args, install, text);
    },
};

// How long a clipboard tool may take to read the text and hand the selection to its background copy.
const CLIPBOARD_TIMEOUT_MS = 5_000;

/* (2026-12-04) The clipboard tools read the text, then leave a copy of themselves running to serve it, and exit: their
   exit status is the answer, which was not read, so a wl-copy that could not reach the compositor reported the
   clipboard set. That background copy keeps stderr open, so the answer is the exit, not the streams closing; what a
   failing tool said is waited for briefly, since it can arrive after its exit. */
const setClipboard = (command: string, args: readonly string[], install: string, text: string): Promise<void> =>
    new Promise<void>((resolvePromise, reject) => {
        const child = spawn(command, [...args], { stdio: ["pipe", "ignore", "pipe"], env: environment() });
        let said = "";
        child.stderr.on("data", (chunk: Buffer) => {
            said += chunk.toString();
        });
        const timer = setTimeout(() => {
            child.kill();
            reject(new DesktopError(`"${command}" did not finish setting the clipboard within ${CLIPBOARD_TIMEOUT_MS / 1_000}s, so it was stopped.`));
        }, CLIPBOARD_TIMEOUT_MS);
        child.once("error", (error: NodeJS.ErrnoException) => {
            clearTimeout(timer);
            reject(
                error.code === "ENOENT"
                    ? new DesktopError(`This device has no "${command}" to set the clipboard with.`, install)
                    : new DesktopError(`Could not set the clipboard with "${command}": ${error.message}`),
            );
        });
        child.once("exit", (code, signal) => {
            clearTimeout(timer);
            if (code === 0) {
                child.stderr.destroy();
                resolvePromise();
                return;
            }
            const fail = (): void => {
                const ended = code === null ? `ended by ${signal ?? "a signal"}` : `exit ${code}`;
                reject(new DesktopError(`"${command}" could not set the clipboard: ${said.trim() === "" ? ended : said.trim()}`));
            };
            const late = setTimeout(fail, 200);
            child.stderr.once("close", () => {
                clearTimeout(late);
                fail();
            });
        });
        // A tool that died before reading answers EPIPE here; its exit says why.
        child.stdin.on("error", () => undefined);
        child.stdin.end(text);
    });
