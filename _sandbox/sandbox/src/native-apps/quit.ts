import { sleep } from "@intentic/base/async";
import type { AppStopped } from "@intentic/sandbox-contract/schemas/native-apps";
import type { ProcessInfo } from "./debian/system.js";

/* QUITTING AN APP (2026-12-22). A window on the sandbox's desktop had no close button a person could reach without
   taking the desktop over, and closing its Browsers tab leaves the program running, so an app once opened ran until the
   sandbox stopped (the owner, with a FileZilla they could not end). Two presses:
   - Quit asks, as a close button does: its dialogs are closed first (a modal one swallows the main window's close), then
     its windows. A window it puts up in answer is it asking something back (unsaved work), so it is left alone and that
     window is answered. One that closed every window and stayed (a tray app) is told to end.
   - Force quit ends its processes, and everything they started.
   An app on the screen of the owner's own computer has no window here to close and is never ended unasked: it answers
   that it still runs, and its own close button or a force quit is what is left. */

export interface QuitWindow {
    readonly id: string;
    readonly pid: number | undefined;
    // A dialog or splash over another window, closed before it.
    readonly over: boolean;
}

/** What a quit reads and does: the process table, the sandbox desktop's windows, a window's close and a signal. */
export interface QuitPlace {
    readonly processes: () => Promise<readonly ProcessInfo[]>;
    readonly windows: () => Promise<readonly QuitWindow[]>;
    readonly close: (id: string) => Promise<void>;
    readonly signal: (pid: number, signal: "SIGTERM" | "SIGKILL") => void;
}

export interface QuitTimes {
    /** How long an app may take over closing its windows, or to put one up asking something. */
    readonly ask: number;
    /** How long one with no window left may go on before it is told to end. */
    readonly windowless: number;
    /** How long a told program may take to end. */
    readonly end: number;
    readonly look: number;
}

const TIMES: QuitTimes = { ask: 8_000, windowless: 2_500, end: 2_500, look: 150 };

const ancestorsOf = (byPid: ReadonlyMap<number, ProcessInfo>, pid: number): ReadonlySet<number> => {
    const found = new Set<number>();
    for (let at: number | undefined = pid; at !== undefined && !found.has(at); at = byPid.get(at)?.parent) {
        found.add(at);
    }
    return found;
};

/** These processes and everything they started, never this daemon or what it runs under. Pure. */
export const familyOf = (processes: readonly ProcessInfo[], roots: Iterable<number>, self: number = process.pid): ReadonlySet<number> => {
    const byPid = new Map(processes.map((each) => [each.pid, each]));
    const spared = ancestorsOf(byPid, self);
    const family = new Set([...roots].filter((pid) => byPid.has(pid) && !spared.has(pid)));
    for (let grew = family.size > 0; grew; ) {
        const children = processes.filter((each) => !family.has(each.pid) && !spared.has(each.pid) && family.has(each.parent));
        for (const child of children) {
            family.add(child.pid);
        }
        grew = children.length > 0;
    }
    return family;
};

/**
 * Quits the app whose processes `rootsOf` picks out of the table: asked, or with `force` ended. Answers whether it still
 * runs, and the window it asks something in.
 */
export const quit = async (
    place: QuitPlace,
    rootsOf: (processes: readonly ProcessInfo[]) => Iterable<number>,
    force: boolean,
    times: QuitTimes = TIMES,
): Promise<AppStopped> => {
    const pids = async (): Promise<ReadonlySet<number>> => {
        const processes = await place.processes();
        return familyOf(processes, rootsOf(processes));
    };
    const windows = async (): Promise<readonly QuitWindow[]> => {
        const ours = await pids();
        return ours.size === 0 ? [] : (await place.windows()).filter((window) => window.pid !== undefined && ours.has(window.pid));
    };
    // Whether `reached` held within `ms`.
    const within = async (ms: number, reached: () => Promise<boolean>): Promise<boolean> => {
        const deadline = Date.now() + ms;
        // allow(product-polling): an app's processes are not this daemon's children (one opened before a restart, a program an agent started), so their end has no event to wait on; one press, bounded by its deadline.
        while (!(await reached())) {
            if (Date.now() >= deadline) {
                return false;
            }
            await sleep(times.look);
        }
        return true;
    };
    const ended = async (): Promise<boolean> => (await pids()).size === 0;
    const tell = async (signal: "SIGTERM" | "SIGKILL"): Promise<boolean> => {
        for (const pid of await pids()) {
            place.signal(pid, signal);
        }
        return within(times.end, ended);
    };

    if (force) {
        return { running: !((await tell("SIGTERM")) || (await tell("SIGKILL"))) };
    }

    const open = await windows();
    if (open.length === 0) {
        return { running: !(await ended()) };
    }
    const over = open.filter((window) => window.over);
    for (const window of over) {
        await place.close(window.id);
    }
    const listed = async (): Promise<ReadonlySet<string>> => new Set((await windows()).map((window) => window.id));
    if (over.length > 0) {
        await within(1_000, async () => {
            const now = await listed();
            return over.every((window) => !now.has(window.id));
        });
    }
    for (const window of open.filter((each) => !each.over)) {
        await place.close(window.id);
    }

    const known = new Set(open.map((window) => window.id));
    let bareSince: number | undefined;
    let asking: string | undefined;
    const settled = await within(times.ask, async () => {
        if (await ended()) {
            return true;
        }
        const now = await windows();
        const fresh = now.find((window) => !known.has(window.id));
        if (fresh !== undefined) {
            // The window it was asked from is the one a tab shows, with the question drawn over it.
            asking = now.find((window) => known.has(window.id) && !window.over)?.id ?? fresh.id;
            return true;
        }
        bareSince = now.length === 0 ? (bareSince ?? Date.now()) : undefined;
        return bareSince !== undefined && Date.now() - bareSince >= times.windowless;
    });
    if (asking !== undefined) {
        return { running: true, window: asking };
    }
    if (settled) {
        return { running: !((await ended()) || (await tell("SIGTERM"))) };
    }
    const left = (await windows()).find((window) => !window.over);
    return left === undefined ? { running: true } : { running: true, window: left.id };
};
