import type { ChildProcess } from "node:child_process";
import { type FileHandle, mkdtemp, open } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import type { WindowInfo } from "@intentic/desktop-automation";
import { errorMessage } from "@intentic/base/errors";
import { readTextIfExists } from "@intentic/base/fs";
import { type AgentDesktop, agentDesktop, desktopAvailable, onDesktopWindows } from "../../desktop/agent-desktop.js";
import { programEnv } from "../../desktop/desktop-bus.js";
import { GPU_RUN_BIN, gpuHere } from "../../hosts/gpu/gpu-state.js";
import { procFile } from "../../seams/session-processes.js";
import { runCheck } from "../../workload/run-check.js";
import { spawnAs } from "../../workload/workload-class.js";
import { AppRefusal } from "../source.js";

/* OPENING AN APP ON THE SANDBOX'S DESKTOP (2026-12-21): the display the agent's desktop tools drive, started if it is
   not up yet. The app starts in a process group of its own, so it outlives a daemon restart as an app a person opened
   should, and the open answers with the window it opened once one appears on the desktop's list, for the Browsers tab
   the editor opens on it. An app that ends as it starts is a failed open, said in its own last words.

   Two things an app needs here that a person's desktop gives it without asking: Electron and Chromium refuse to start
   as root with their own sandbox, so Electron is told in its environment (as bin/on-screen does) and one that still ends
   asking for --no-sandbox is started again with it; and a 3D app the catalog marks
   as needing a GPU runs through gpu-run when this sandbox has one, since every other process renders on the CPU. */

// How long a start is watched for ending at once (screen-apps.ts measures the same).
const EARLY_EXIT_MS = 1_200;
// How long the open waits for the app's window to appear: GIMP's first start, which reads every plug-in behind its
// splash screen, took 12 s on a sandbox's CPU (2026-12-21).
const WINDOW_WAIT_MS = 20_000;

export interface DesktopOpened {
    readonly window: string | undefined;
    // The process group the app runs in, which `running` reads.
    readonly group: number;
}

export interface OpenOptions {
    readonly name: string;
    // Marked by the catalog: started through gpu-run when this sandbox has a GPU.
    readonly gpu: boolean;
    // Told when the app's own process ends, so the dock stops showing it running.
    readonly exited: () => void;
    // Whether one of these windows' processes is the app (an app already running hands the open to its own window).
    readonly ownsWindow: (pid: number | undefined) => Promise<boolean>;
}

// What an app said as it ended: its last few lines, where a refusal usually is (VLC's "not supposed to be run as root"
// comes a few lines before its end).
const lastWords = (log: string): string =>
    log
        .split("\n")
        .map((line) => line.trim())
        .filter((line) => line !== "")
        .slice(-4)
        .join(" ")
        .slice(-240);

const groupOf = async (pid: number): Promise<number | undefined> => {
    // A window whose process ended since is no window of this app's.
    const stat = await procFile(`/proc/${pid}/stat`);
    const group = Number(stat.slice(stat.lastIndexOf(")") + 2).split(" ")[2]);
    return Number.isInteger(group) ? group : undefined;
};

/** What a window is to its app, from its type and whether it belongs to another window: its main window, a dialog, or
 *  a splash screen that goes away. Pure. */
export const kindOfWindow = (xprop: string): "main" | "dialog" | "splash" => {
    if (/_NET_WM_WINDOW_TYPE_SPLASH/.test(xprop)) {
        return "splash";
    }
    const transient = /^WM_TRANSIENT_FOR\(WINDOW\): window id/m.test(xprop);
    const typed = /_NET_WM_WINDOW_TYPE\(ATOM\) = (.*)$/m.exec(xprop)?.[1] ?? "";
    return !transient && (typed === "" || typed.includes("_NET_WM_WINDOW_TYPE_NORMAL")) ? "main" : "dialog";
};

// A window gone already, or no xprop, reads as a dialog: answered only if nothing better came.
export const windowKind = async (display: string, id: string): Promise<"main" | "dialog" | "splash"> => {
    const read = await runCheck({
        argv: ["xprop", "-id", id, "_NET_WM_WINDOW_TYPE", "WM_TRANSIENT_FOR"],
        env: { ...process.env, DISPLAY: display },
        timeoutMs: 3_000,
        workload: { class: "service" },
        kind: "probe",
        captureBytes: 16 * 1024,
    });
    return read.exitCode === 0 ? kindOfWindow(read.stdout) : "dialog";
};

// The desktop's windows, or the open refused when the desktop cannot list them.
const windowsOn = (desk: AgentDesktop): Promise<readonly WindowInfo[]> =>
    desk.screen.windows().catch((error: unknown) => {
        throw new AppRefusal("failed", `The sandbox desktop did not list its windows: ${errorMessage(error)}`);
    });

// allow(module-state): where each app's last start on the desktop wrote what it printed, by its name; kept as long as
// the failed open a Fix press reads it for (dock.ts `problems`), this daemon's life
const openLogs = new Map<string, string>();

/** What an app's last start on the desktop printed, for a Fix press; empty when it was not started since. */
export const readOpenLog = async (name: string): Promise<string> => {
    const path = openLogs.get(name);
    return path === undefined ? "" : ((await readTextIfExists(path)) ?? "");
};

// An empty log for one start of an app, in a new directory of its own (scratch-sweep.ts removes it in time): under a
// fixed name in /tmp, a link left there would have the start truncate what it points at.
export const newOpenLog = async (name: string): Promise<FileHandle> => {
    const path = join(await mkdtemp(join(tmpdir(), "intentic-linux-app-")), "output.log");
    const log = await open(path, "wx", 0o600);
    openLogs.set(name, path);
    return log;
};

// One start of the program, what it prints written to its log: answers it and how it ended within EARLY_EXIT_MS
// (undefined: still running).
const startLogged = async (args: readonly string[], name: string, desk: AgentDesktop): Promise<{ child: ChildProcess; ended: number | null | undefined }> => {
    const log = await newOpenLog(name);
    let child: ChildProcess;
    try {
        const [program = "", ...rest] = args;
        child = spawnAs({ class: "panel" }, program, rest, {
            detached: true,
            cwd: homedir(),
            env: { ...process.env, ...(process.getuid?.() === 0 ? { ELECTRON_DISABLE_SANDBOX: "1" } : {}), ...programEnv(desk.display) },
            stdio: ["ignore", log.fd, log.fd],
        });
    } finally {
        await log.close();
    }
    const ended = await new Promise<number | null | undefined>((resolve) => {
        const timer = setTimeout(() => resolve(undefined), EARLY_EXIT_MS);
        child.once("error", () => {
            clearTimeout(timer);
            resolve(-1);
        });
        child.once("exit", (code, signal) => {
            clearTimeout(timer);
            resolve(signal === null ? code : -1);
        });
    });
    return { child, ended };
};

// The program started, again with --no-sandbox when it ended saying it needs that; refused in its own last words when
// it ended as it started.
const startProgram = async (command: readonly string[], name: string, desk: AgentDesktop): Promise<{ child: ChildProcess; ended: number | null | undefined }> => {
    let started = await startLogged(command, name, desk);
    const failed = (): boolean => started.ended !== undefined && started.ended !== 0;
    if (failed() && /--no-sandbox/.test(await readOpenLog(name))) {
        started = await startLogged([...command, "--no-sandbox"], name, desk);
    }
    if (failed()) {
        const words = lastWords(await readOpenLog(name));
        throw new AppRefusal("failed", `${name} ended as it started${words === "" ? "." : `: ${words}`}`);
    }
    return started;
};

interface WindowSearch {
    readonly desk: AgentDesktop;
    // The windows the desktop had before the start.
    readonly before: ReadonlySet<string>;
    readonly group: number;
    // Whether the start ended cleanly, at once or since: it handed the open to the app already running.
    readonly handedOver: () => boolean;
    // Told when the start ends later, which can hand the open over without any window changing.
    readonly onEnded: (look: () => void) => void;
    readonly ownsWindow: OpenOptions["ownsWindow"];
}

// The app's main window among the desktop's windows now, and a dialog of its own to answer if no main one comes.
const lookFor = async (search: WindowSearch): Promise<{ readonly main?: string; readonly dialog?: string }> => {
    const windows = await windowsOn(search.desk);
    const fresh = windows.filter((each) => !search.before.has(each.id));
    const candidates = search.handedOver() ? [...fresh, ...windows.filter((each) => search.before.has(each.id))] : fresh;
    let dialog: string | undefined;
    for (const window of candidates) {
        const ours = window.pid === undefined ? fresh.includes(window) : (await groupOf(window.pid)) === search.group || (await search.ownsWindow(window.pid));
        const kind = ours ? await windowKind(search.desk.display.name, window.id) : undefined;
        if (kind === "main") {
            return { main: window.id };
        }
        if (kind === "dialog") {
            dialog ??= window.id;
        }
    }
    return dialog === undefined ? {} : { dialog };
};

// Its own new main window first; an app already running hands the open to the window it has (ended 0, or a new
// process that only signalled the old one), which is the app's window all the same. A splash screen or a dialog is
// not the window a tab should follow (GIMP shows both before its own): one is answered only if nothing better came.
// Looked for again each time the desktop's window list changes, until WINDOW_WAIT_MS.
const appWindow = (search: WindowSearch): Promise<string | undefined> =>
    new Promise((resolve, reject) => {
        let fallback: string | undefined;
        let settled = false;
        let looking: Promise<void> = Promise.resolve();
        const settle = (end: () => void): void => {
            if (!settled) {
                settled = true;
                stop();
                clearTimeout(deadline);
                end();
            }
        };
        const look = (): void => {
            looking = looking
                .then(async () => {
                    if (settled) {
                        return;
                    }
                    const found = await lookFor(search);
                    fallback ??= found.dialog;
                    if (found.main !== undefined) {
                        const main = found.main;
                        settle(() => resolve(main));
                    }
                })
                .catch((error: unknown) => settle(() => reject(error)));
        };
        const stop = onDesktopWindows(look);
        const deadline = setTimeout(() => settle(() => resolve(fallback)), WINDOW_WAIT_MS);
        search.onEnded(look);
        look();
    });

/** Starts `argv` on the sandbox desktop and answers the window it opened, or refuses with why it did not start. */
export const openOnDesktop = async (argv: readonly string[], options: OpenOptions): Promise<DesktopOpened> => {
    if (!desktopAvailable()) {
        throw new AppRefusal("refused", "This sandbox has no desktop to open apps on: its image lacks the browser pack that brings one.");
    }
    const desk = await agentDesktop();
    const before = new Set((await windowsOn(desk)).map((window) => window.id));
    const command = options.gpu && gpuHere() ? [GPU_RUN_BIN, "--if-available", "--", ...argv] : [...argv];
    const { child, ended } = await startProgram(command, options.name, desk);
    const group = child.pid ?? 0;
    let handedOver = ended === 0;
    const looks: (() => void)[] = [];
    if (ended === undefined) {
        child.once("exit", (code) => {
            handedOver = code === 0;
            options.exited();
            for (const look of looks) {
                look();
            }
        });
        child.unref();
    }
    const window = await appWindow({ desk, before, group, handedOver: () => handedOver, onEnded: (look) => looks.push(look), ownsWindow: options.ownsWindow });
    return { window, group };
};
