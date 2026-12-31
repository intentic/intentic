import type { ChildProcess } from "node:child_process";
import { readFile, rm, writeFile } from "node:fs/promises";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SingleFlight } from "@intentic/base/async";
import { pathExists } from "@intentic/base/fs";
import { programPath } from "../../seams/program-root.js";
import { spawnAs } from "../../workload/workload-class.js";
import { freeScreensLeft, freeWithServer } from "./screen-memory.js";

// A virtual X display per browser, not shared, since the picture comes from the display itself (castd, live-view.ts):
// sharing would overlap windows and share one cursor across browsers. Cheap (Xvfb, ~16 MB), bounded by connected
// accounts; ships with the browser capability, so an unconnected sandbox has none.

// A browser's screen: the largest a viewer's box × pixel ratio may make it, since castd resizes it to the viewer with
// RandR, which on Xvfb only ever shrinks the screen it started with (castd's resizer.blood). A 1920×1200 pane at a ratio of 2.
export const CAST_SCREEN_WIDTH = 3840;
export const CAST_SCREEN_HEIGHT = 2400;
// A browser window's size before any viewer has asked for one.
export const WINDOW_WIDTH = 1280;
export const WINDOW_HEIGHT = 880;

// The launch flags for a window someone watches: fullscreen, so it has no tab strip and no toolbar, the screen is the
// viewport and castd sizes the screen to the viewer (screen-fit.ts has what was measured). Tabs, popups, <select> and
// context menus, autofill and dialogs are Chromium's as on any desktop; only the toolbar is gone, which the editor
// draws. Not --kiosk, which drops the page's context menu, and no --window-size, which keeps the toolbar. And without the
// "Restore pages?" bubble a profile asks for after any unclean exit (a daemon restart is one), drawn over the page.
export const CHROMIUM_WINDOW_ARGS: readonly string[] = ["--start-fullscreen", "--hide-crash-restore-bubble"];

// The launch flags for an agent's window, which most often nobody watches: on a cast screen it opens at the default size
// too, not at the half of 3840×2400 Chromium picks by itself (1905×2380), which its page is then drawn at in software
// for nobody (measured 2026-12-22: a frame took 2 to 3 times the CPU). A window Playwright opens has its toolbar
// whatever the flags, so --window-size costs it nothing, and a viewer's arrival makes it fullscreen and sizes it as any
// other (live-view.ts).
export const AGENT_WINDOW_ARGS: readonly string[] = [...CHROMIUM_WINDOW_ARGS, `--window-size=${WINDOW_WIDTH},${WINDOW_HEIGHT}`];

// Display numbers climb from FIRST (:99, unchanged from before); LAST only backstops a runaway.
const FIRST = 99;
const LAST = 160;

export interface Display {
    // The DISPLAY value, ":99". What Chromium is launched with and what castd serves.
    readonly name: string;
    // The size the X server was started at (or, adopted, the size its claim says it was): the most the screen can be.
    readonly width: number;
    readonly height: number;
}

interface Server {
    readonly display: Display;
    // Held so the display dies with its browser; undefined when adopted, since adopting isn't owning.
    readonly child: ChildProcess | undefined;
}

const running = new Map<string, Server>();

// Keys whose display something outlives a single browser on: an agent's @playwright/mcp server, which keeps DISPLAY=:N
// for its whole life and launches a new Chromium there on the next call after `browser_close`. The release that close
// sets off (browser-sessions.ts finishing the session) waits in `deferred` until the last hold goes, instead of
// killing an X server the next launch is about to need: it did, and the next call died on "Missing X server" for the
// rest of the turn (2026-11-03, 10 conversations).
const holds = new Map<string, number>();
const deferred = new Set<string>();
// One spawn per key even with concurrent callers; dropped once settled, so a later death starts a fresh spawn.
const starting = new SingleFlight<string, Display>();

// Allocation is serialized across keys: probe-then-spawn is two steps; racing keys could land on one number.
let allocating: Promise<unknown> = Promise.resolve();

const socketPath = (number: number): string => `/tmp/.X11-unix/X${number}`;
// The second socket an X server binds on Linux: abstract-namespace, unlinkable, released only when the process exits.
const abstractPath = (number: number): string => `\0${socketPath(number)}`;
const lockPath = (number: number): string => `/tmp/.X${number}-lock`;

const XVFB_BINARY = "/usr/bin/Xvfb";
// castd's Xvfb: the stock one with scroll axes on its XTEST pointer, so a trackpad scrolls a page as smoothly as it would
// locally rather than in wheel notches. The stock one serves wherever it is absent (a developer's machine, CI).
const CASTD_XVFB = programPath("/opt/castd/bin/Xvfb");

// A claim file beside the X socket names which key owns it, so a restarted daemon adopts its own display (browsers and
// all) instead of leaking one per restart; an exit handler can't cover a SIGKILL or a container stop.
// In the temp folder, so a run with one of its own (a test's) never adopts, clicks on or ends this daemon's display.
const CLAIM_PREFIX = ".intentic-display-";
const claimPath = (number: number): string => join(tmpdir(), `${CLAIM_PREFIX}${number}`);

// Claims being taken away with their servers: a new claim waits for them, or one could go with the server before it.
let unclaiming: Promise<unknown> = Promise.resolve();

export interface DisplaySize {
    readonly width: number;
    readonly height: number;
}

const BROWSER_SIZE: DisplaySize = { width: CAST_SCREEN_WIDTH, height: CAST_SCREEN_HEIGHT };

interface ClaimRecord {
    readonly number: number;
    readonly key: string;
    readonly size: DisplaySize;
}

const parseClaim = (number: number, text: string): ClaimRecord | undefined => {
    const [rawKey = "", rawSize = ""] = text.split("\n");
    const key = rawKey.trim();
    if (key === "") {
        return undefined;
    }
    const [width, height] = rawSize.trim().split("x").map(Number);
    const size = width !== undefined && height !== undefined && width > 0 && height > 0 ? { width, height } : BROWSER_SIZE;
    return { number, key, size };
};

// Reads the 62 candidate claim paths directly in parallel without readdir(tmpdir()), which stalls when /tmp holds
// tens of thousands of unrelated scratch files.
const readClaimsForKey = async (key: string, skip?: ReadonlySet<number>): Promise<ClaimRecord[]> => {
    const numbers: number[] = [];
    for (let number = FIRST; number <= LAST; number += 1) {
        if (!skip?.has(number)) {
            numbers.push(number);
        }
    }
    const read = await Promise.all(
        numbers.map(async (number) => {
            try {
                return parseClaim(number, await readFile(claimPath(number), "utf8"));
            } catch {
                return undefined;
            }
        }),
    );
    return read.filter((claim): claim is ClaimRecord => claim !== undefined && claim.key === key);
};

// "usable": a client can connect. "free": safe to claim. "held": neither — nothing to launch against, nothing to clobber.
type Presence = "usable" | "held" | "free";

// ENOENT (no file) and ECONNREFUSED (nothing bound) are the only answers that prove a socket is nobody's; every other
// outcome, silence included, leaves an owner possible.
const reach = (path: string): Promise<"connected" | "absent" | "busy"> =>
    new Promise((resolve) => {
        const socket = connect({ path });
        const settle = (answer: "connected" | "absent" | "busy"): void => {
            socket.destroy();
            resolve(answer);
        };
        socket.once("connect", () => settle("connected"));
        socket.once("error", (error: NodeJS.ErrnoException) =>
            settle(error.code === "ENOENT" || error.code === "ECONNREFUSED" ? "absent" : "busy"),
        );
        socket.setTimeout(500, () => settle("busy"));
    });

// Liveness is probed, not inferred from the socket file: /tmp can survive a restart with a dead server's socket still
// on disk, which once made every browser tool fail until a human deleted the stale files.
// Both sockets are probed, since a server whose file was unlinked still owns the number through the abstract one:
// claiming it unlinks nothing Xvfb will rebind, and the respawn dies on "server already running" forever after.
export const presenceOf = async (number: number): Promise<Presence> => {
    const [file, abstract] = await Promise.all([reach(socketPath(number)), reach(abstractPath(number))]);
    if (file === "connected" || abstract === "connected") {
        return "usable";
    }
    return file === "absent" && abstract === "absent" ? "free" : "held";
};

const answers = async (number: number): Promise<boolean> => (await presenceOf(number)) === "usable";

// How long a starting X server is given to say it listens.
const DISPLAY_WAIT_MS = 5_000;
// The descriptor Xvfb is handed with `-displayfd`: once its sockets listen it writes the display's number there and
// closes it, which is the X server's own readiness signal. Its closing without a number is the server gone.
const READY_FD = 3;

// Whether the starting server said it listens: settled once its readiness descriptor closes (with the number, or without
// one by a server that died), it exits, or the wait runs out; never on a clock of probes.
const announced = (child: ChildProcess): Promise<boolean> =>
    new Promise((resolve) => {
        const ready = child.stdio[READY_FD];
        let said = false;
        const done = (): void => {
            clearTimeout(deadline);
            ready?.destroy();
            resolve(said);
        };
        const deadline = setTimeout(done, DISPLAY_WAIT_MS);
        child.once("exit", done);
        child.once("error", done);
        if (ready === null || ready === undefined) {
            done();
            return;
        }
        // Read to its end: the number, then the close.
        ready.on("data", () => {
            said = true;
        });
        ready.once("close", done);
        ready.once("error", done);
    });

// False when the number went to another process's server between the probe and the start: that one answers there, and
// taking its answer for this one's put two browsers on one display, which ended under the second when the first let go.
const cameUp = async (number: number, child: ChildProcess): Promise<boolean> => {
    if (await announced(child)) {
        return true;
    }
    if (await answers(number)) {
        return false;
    }
    // A missing Xvfb and an unusable display number wear one symptom; naming the wrong one sends owners to rebuild a
    // sandbox whose browser pack was never the problem.
    throw new Error(
        (await pathExists(XVFB_BINARY))
            ? `Xvfb did not come up on :${number} (nothing answering on ${socketPath(number)})`
            : `Xvfb is not installed (no ${XVFB_BINARY}): rebuild the sandbox to install the browser pack`,
    );
};

const displayAt = (number: number, size: DisplaySize): Display => ({ name: `:${number}`, ...size });

// Two passes: first any live server this key already claimed (read off existing claim files in parallel, cheaper to
// adopt), else the lowest number nothing answers on (stopping at the first free one instead of probing all 62).
const placeFor = async (key: string): Promise<{ readonly number: number; readonly adopt: boolean; readonly size?: DisplaySize }> => {
    const held = new Set([...running.values()].map((server) => Number(server.display.name.slice(1))));
    const claims = await readClaimsForKey(key, held);
    for (const claim of claims) {
        if ((await presenceOf(claim.number)) === "usable") {
            return { number: claim.number, adopt: true, size: claim.size };
        }
    }
    for (let number = FIRST; number <= LAST; number++) {
        if (held.has(number)) {
            continue;
        }
        // Only a number proved to be nobody's is claimable; "held" is skipped rather than taken, since taking it
        // unlinks a live server's socket and leaves the display unreachable to everyone.
        if ((await presenceOf(number)) === "free") {
            return { number, adopt: false };
        }
    }
    throw new Error(`no free X display between :${FIRST} and :${LAST}`);
};

const start = async (key: string, size: DisplaySize): Promise<Display> => {
    const placed = await placeFor(key);
    const { number, adopt } = placed;
    if (adopt) {
        // A previous life started this, still serving this key's browsers; nothing to spawn, and not ours to kill.
        const display = displayAt(number, placed.size ?? BROWSER_SIZE);
        running.set(key, { display, child: undefined });
        return display;
    }
    // Socket/lock of a server not actually there; Xvfb treats either as taken, so remove them beside sweeping leaked screens.
    const [, , , hasCastdXvfb] = await Promise.all([
        freeScreensLeft(),
        rm(socketPath(number), { force: true }),
        rm(lockPath(number), { force: true }),
        pathExists(CASTD_XVFB),
    ]);
    // -nolisten tcp: local socket only. -ac: no X access control (single-tenant sandbox). -shmem: the screen in a SysV
    // segment castd reads in place instead of copying it out per frame. -noreset: a server otherwise starts over when its
    // last client leaves and refuses who connects meanwhile, so a browser opened as the one before it closed died on
    // "Missing X server" (2 to 4 of 250 connections, 2026-12-28). In a process group of its own, since intentic-netd ends
    // a crashed daemon's group with it, and this server is the next daemon's to adopt.
    const child = spawnAs(
        { class: "service" },
        hasCastdXvfb ? CASTD_XVFB : "Xvfb",
        [`:${number}`, "-screen", "0", `${size.width}x${size.height}x24`, "-nolisten", "tcp", "-ac", "-shmem", "-noreset", "-displayfd", String(READY_FD)],
        { stdio: ["ignore", "ignore", "ignore", "pipe"], detached: true },
    );
    // Swallow ENOENT (Xvfb not installed until the owner rebuilds); it surfaces as the display not answering.
    child.on("error", () => {});
    // Unref'd so an idle display never keeps the daemon alive.
    child.unref();
    if (!(await cameUp(number, child))) {
        return start(key, size);
    }
    // Only now, since a number lost to another process carries that one's claim.
    await unclaiming;
    await writeFile(claimPath(number), `${key}\n${size.width}x${size.height}`, { mode: 0o600 });
    if (child.pid !== undefined) {
        await freeWithServer(child.pid);
    }
    const display = displayAt(number, size);
    running.set(key, { display, child });
    return display;
};

// Ensures a display answers for `key`, idempotent and concurrency-safe: concurrent callers share one spawn, nothing
// dead stays remembered as up. Same key always lands on the same display, login window and later tools alike. `size`
// applies when a server is started; one already running keeps the size it has.
export const ensureDisplay = async (key: string, size: DisplaySize = BROWSER_SIZE): Promise<Display> => {
    // Someone wants this display now, so a release asked for while it was held no longer stands; they release it later.
    deferred.delete(key);
    const existing = running.get(key);
    if (existing !== undefined && (await answers(Number(existing.display.name.slice(1))))) {
        return existing.display;
    }
    running.delete(key);
    const pending = starting.joined(key);
    if (pending !== undefined) {
        return pending;
    }
    // Queued behind every other allocation: probe-and-claim is two steps; interleaving can collide on one number.
    const attempt = starting.run(key, () => allocating.then(() => start(key, size)));
    // Chain must not break on failure: a display that won't start is this caller's problem, not the next one's.
    allocating = attempt.catch(() => undefined);
    return attempt;
};

// The display a key already has, without starting one; what the view route asks, since it's looking at a browser
// someone else launched.
export const displayOf = (key: string): Display | undefined => running.get(key)?.display;

// The display a previous daemon life started for `key` and left serving, adopted without starting one; undefined when
// there is none. For a reader that must not start a display but should see one that is already up: the agent desktop's
// state after a restart, before anything in this process has asked ensureDisplay for it.
export const adoptDisplay = async (key: string): Promise<Display | undefined> => {
    const known = displayOf(key);
    if (known !== undefined) {
        return known;
    }
    for (const claim of await readClaimsForKey(key)) {
        if (await answers(claim.number)) {
            return ensureDisplay(key, claim.size);
        }
    }
    return undefined;
};

// Whether a display still answers: what a browser started against it needs before it is driven again.
export const displayAnswers = (display: Display): Promise<boolean> => answers(Number(display.name.slice(1)));

// Stops the display for `key` once its browser is gone. Best-effort, never awaited on a path that matters; an adopted
// display is only forgotten, since killing a server this process didn't start could take down whatever else is on it.
// A held display is not stopped yet: the release is remembered and carried out when the last hold goes.
export const releaseDisplay = (key: string): void => {
    if ((holds.get(key) ?? 0) > 0) {
        deferred.add(key);
        return;
    }
    const server = running.get(key);
    running.delete(key);
    // What serves the display goes before it, whoever started the server: castd, its sound (cast-window.ts).
    if (server !== undefined) {
        for (const listener of releaseListeners) {
            listener(key, server.display);
        }
    }
    if (server?.child === undefined) {
        return;
    }
    try {
        server.child.kill();
    } catch {
        // already gone, which is the outcome asked for
    }
    // Claim goes with the server; left behind it would misattribute a reused number, harmless but sloppy.
    const unclaimed = rm(claimPath(Number(server.display.name.slice(1))), { force: true }).catch(() => undefined);
    unclaiming = Promise.all([unclaiming, unclaimed]);
};

// Told of each display as it is released, before its server is stopped.
const releaseListeners = new Set<(key: string, display: Display) => void>();

export const onDisplayRelease = (listener: (key: string, display: Display) => void): (() => void) => {
    releaseListeners.add(listener);
    return () => releaseListeners.delete(listener);
};

// Keeps `key`'s display up until the returned release is called; the release is safe to call more than once.
export const holdDisplay = (key: string): (() => void) => {
    holds.set(key, (holds.get(key) ?? 0) + 1);
    let released = false;
    return () => {
        if (released) {
            return;
        }
        released = true;
        const left = (holds.get(key) ?? 1) - 1;
        if (left > 0) {
            holds.set(key, left);
            return;
        }
        holds.delete(key);
        if (deferred.delete(key)) {
            releaseDisplay(key);
        }
    };
};
