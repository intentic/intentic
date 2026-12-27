import { sleep } from "@intentic/base/async";
import { errnoCode } from "@intentic/base/errors";
import { runCheck } from "../workload/run-check.js";
import { procFile } from "../seams/session-processes.js";
import { type AgentDesktop, listedWindows, onDesktopWindows } from "./agent-desktop.js";

/* AN APP'S WINDOWS ON THE SANDBOX'S DESKTOP: what each is to its app, and which one comes after the one that closed.
   A person opens an app, not a window, and many show a small one first: Discord's updater is a window of its own, of the
   normal type, that closes as the real one opens. A tab that held on to it went dead with the app running behind it
   (the owner, 2026-12-27). So a view whose window closed asks here for the app's next one (desktop-view.ts):
   - a window that was only passing (a splash, a dialog, or one of a fixed size) gives way to the app's main window,
     whether that came before it closed or some seconds after;
   - any other is followed only by a window that came up in its place, about when it closed: an app's second window,
     open beside it all along, is another tab's. */

/** What a window is to its app, and whether it is of one size only. */
export interface WindowFace {
    readonly kind: "main" | "dialog" | "splash";
    readonly fixed: boolean;
}

/** The process group a process is in; undefined once it is gone. */
export const groupOf = async (pid: number): Promise<number | undefined> => {
    // A window whose process ended since is no window of this app's.
    const stat = await procFile(`/proc/${pid}/stat`);
    const group = Number(stat.slice(stat.lastIndexOf(")") + 2).split(" ")[2]);
    return Number.isInteger(group) ? group : undefined;
};

const sizeIn = (xprop: string, which: "minimum" | "maximum"): string | undefined =>
    new RegExp(`^\\s*program specified ${which} size: (\\d+ by \\d+)`, "m").exec(xprop)?.[1];

/** What a window is to its app, from its type and whether it belongs to another window: its main window, a dialog, or
 *  a splash screen that goes away; and whether its least and its greatest size are the same. Pure. */
export const faceOfWindow = (xprop: string): WindowFace => {
    const least = sizeIn(xprop, "minimum");
    const fixed = least !== undefined && least === sizeIn(xprop, "maximum");
    if (/_NET_WM_WINDOW_TYPE_SPLASH/.test(xprop)) {
        return { kind: "splash", fixed };
    }
    const transient = /^WM_TRANSIENT_FOR\(WINDOW\): window id/m.test(xprop);
    const typed = /_NET_WM_WINDOW_TYPE\(ATOM\) = (.*)$/m.exec(xprop)?.[1] ?? "";
    return { kind: !transient && (typed === "" || typed.includes("_NET_WM_WINDOW_TYPE_NORMAL")) ? "main" : "dialog", fixed };
};

/** A window as xprop describes it. One gone already, or no xprop, reads as a dialog: answered only if nothing better came. */
export const windowFace = async (display: string, id: string): Promise<WindowFace> => {
    const read = await runCheck({
        argv: ["xprop", "-id", id, "_NET_WM_WINDOW_TYPE", "WM_TRANSIENT_FOR", "WM_NORMAL_HINTS"],
        env: { ...process.env, DISPLAY: display },
        timeoutMs: 3_000,
        workload: { class: "service" },
        kind: "probe",
        captureBytes: 16 * 1024,
    });
    return read.exitCode === 0 ? faceOfWindow(read.stdout) : { kind: "dialog", fixed: false };
};

/** The app a window belongs to: its process, and the process group it was started in where this daemon started it. */
export interface WindowOwner {
    readonly pid: number;
    readonly group: number | undefined;
}

// Whose each window is, and whether it was a passing one, for the windows somebody opened or looked at: read once the
// window is gone, when X no longer says. The newest KEPT_OWNERS; X hands an id out again, and the newer window wins.
interface Known extends WindowOwner {
    readonly passing: boolean;
}
const KEPT_OWNERS = 64;
const known = new Map<number, Known>();

/** Keeps whose window this is, for whoever is looking at it when it closes. */
export const rememberWindow = (id: string, owner: WindowOwner, face: WindowFace): void => {
    const key = Number(id);
    known.delete(key);
    known.set(key, { pid: owner.pid, group: owner.group, passing: face.fixed || face.kind !== "main" });
    for (const oldest of known.keys()) {
        if (known.size <= KEPT_OWNERS) {
            return;
        }
        known.delete(oldest);
    }
};

/** What looking for an app's next window reads. */
export interface AppWindowsPlace {
    readonly windows: () => Promise<readonly { readonly id: string; readonly pid?: number | undefined }[]>;
    readonly face: (id: string) => Promise<WindowFace>;
    readonly groupOf: (pid: number) => Promise<number | undefined>;
    readonly running: (owner: WindowOwner) => boolean;
    // The ids on the window manager's list now, without a read; undefined while there is no list.
    readonly listed: () => readonly number[] | undefined;
    readonly onWindows: (listener: () => void) => () => void;
}

// Signal 0 asks whether there is such a process (or, negative, any in such a group) and sends nothing.
const alive = (pid: number): boolean => {
    try {
        process.kill(pid, 0);
        return true;
    } catch (error) {
        return errnoCode(error) === "EPERM";
    }
};

export const appWindowsOn = (desk: AgentDesktop): AppWindowsPlace => ({
    // a desktop that does not list its windows now shows no next one; the search looks again until its time is up.
    windows: () => desk.screen.windows().catch(() => []),
    face: (id) => windowFace(desk.display.name, id),
    groupOf,
    running: ({ pid, group }) => alive(pid) || (group !== undefined && alive(-group)),
    listed: listedWindows,
    onWindows: onDesktopWindows,
});

export interface HeirTimes {
    /** How long an app may take from its passing window to its main one: Discord took 2 s, one that unpacks takes longer. */
    readonly passing: number;
    /** How long a window that takes another's place may take to come up, or to have come up before that closed. */
    readonly replaced: number;
    readonly look: number;
}
const TIMES: HeirTimes = { passing: 15_000, replaced: 2_000, look: 250 };

export interface WindowHeir {
    /** Whether the window's app still runs, so another window of it may come. */
    readonly hopeful: () => boolean;
    /** Once the window closed: the app's window that takes its place, or undefined when none came. */
    readonly next: () => Promise<string | undefined>;
    readonly stop: () => void;
}

/** Watches the window `id` of a view's app for the one that will come after it. */
export const windowHeir = (place: AppWindowsPlace, id: string, times: HeirTimes = TIMES): WindowHeir => {
    const own = Number(id);
    const ended = new AbortController();
    // When each other window joined the list, as this watch saw it: 0 for those there already.
    const since = new Map<number, number>((place.listed() ?? []).map((each) => [each, 0]));
    const stopList = place.onWindows(() => {
        const listed = place.listed();
        if (listed === undefined) {
            return;
        }
        for (const each of [...since.keys()].filter((seen) => !listed.includes(seen))) {
            since.delete(each);
        }
        for (const each of listed.filter((there) => !since.has(there))) {
            since.set(each, Date.now());
        }
    });
    const learn = async (): Promise<void> => {
        const window = (await place.windows()).find((each) => Number(each.id) === own);
        if (window?.pid === undefined) {
            return;
        }
        const face = await place.face(window.id);
        // Its group only as its start wrote it down: a program somebody ran from a shell shares its group with others.
        const before = known.get(own);
        rememberWindow(id, { pid: window.pid, group: before?.pid === window.pid ? before.group : undefined }, face);
    };
    const learnt = learn();

    // The app's main window among the desktop's, of those that may take this one's place. That may have this one's id: X hands
    // out a program's again once that ended. The one that closed, still on a list read as it did, has no face to be taken by.
    const look = async (owner: Known, closedAt: number): Promise<string | undefined> => {
        for (const window of await place.windows()) {
            const at = Number(window.id);
            const inPlace = owner.passing || closedAt - (since.get(at) ?? closedAt) <= times.replaced;
            if (window.pid === undefined || !inPlace) {
                continue;
            }
            if (window.pid !== owner.pid && (owner.group === undefined || (await place.groupOf(window.pid)) !== owner.group)) {
                continue;
            }
            const face = await place.face(window.id);
            if (face.kind === "main") {
                rememberWindow(window.id, { pid: window.pid, group: owner.group }, face);
                return window.id;
            }
        }
        return undefined;
    };

    return {
        hopeful: () => {
            const owner = known.get(own);
            return owner !== undefined && place.running(owner);
        },
        next: async () => {
            const closedAt = Date.now();
            await learnt;
            const owner = known.get(own);
            if (owner === undefined) {
                return undefined;
            }
            const deadline = closedAt + (owner.passing ? times.passing : times.replaced);
            // allow(product-polling): the app's end has no event to wait on (it need not be this daemon's child) and says that no window will come; one closing, bounded by its deadline.
            while (!ended.signal.aborted) {
                const found = await look(owner, closedAt);
                if (found !== undefined || !place.running(owner) || Date.now() >= deadline) {
                    return found;
                }
                await sleep(times.look);
            }
            return undefined;
        },
        stop: () => {
            ended.abort();
            stopList();
        },
    };
};
