import { sleep, whenAborted } from "@intentic/base/async";
import type { Runner } from "../../run.js";
import type { Desktop, DesktopWatch } from "../helper.js";
import { watchFolder, type WatchFolder, watchPath } from "../path-watch.js";

/* WHETHER THE PERSON'S DESKTOP IS THERE TO ASK IN (2026-12-04). With linger, the user manager starts the session helper
   at boot, before anyone is signed in, and its sign-in proof went to polkit at once. polkit had nobody to ask (no
   session yet, or GNOME's polkit agent not registered yet: Ubuntu 24.04 refused it a second before the agent came up),
   the refusal read as the person saying no, and the helper waited for a need; the need then asked twice, once for the
   proof and once for itself. The helper now waits for this: an active, local session of this user (logind's Display,
   the graphical one where there is one), with its desktop up. GNOME and Plasma reach graphical-session.target once their
   shell, and the polkit agent with it, is running; a desktop that never reaches it (startx from a console, a window
   manager of its own) is taken as up a while after its session turned active.

   NOT ON A TIMER (2026-12-07). The helper read all this again every 5 s while nobody was signed in, which on a
   computer nobody sits at (a lingering server) was three processes every 5 s for as long as it ran. It now reads it when
   logind says something changed: logind rewrites its state files under /run/systemd/ (by renaming a new one over the
   old) whenever a session starts, ends or turns active, and a user's display session with it; sd_login_monitor(3),
   which desktop programs follow logind with, is a watch on those same folders. Only while a desktop is starting is
   graphical-session.target asked about once a second, at most SETTLE_MS: the user manager tells only its D-Bus
   subscribers that a target was reached, and the helper is none. */

// How long a session that never reaches graphical-session.target is given to bring its polkit agent up.
export const SETTLE_MS = 20_000;
const LOGINCTL_TIMEOUT_MS = 5_000;
// logind's state folders: its users' files (each naming its display session) and its sessions' (each saying whether
// it is active, and where).
const LOGIND_FOLDERS = ["/run/systemd/users", "/run/systemd/sessions"] as const;
// While a desktop is starting, how often graphical-session.target is asked about.
const STARTING_CHECK_MS = 1_000;
// Where logind's folders cannot be watched at all, how often a desktop nobody is at is read again, as it always was.
const AWAY_FALLBACK_MS = 5_000;

/** What logind and the user manager say of this user's desktop. */
export interface DesktopFacts {
    // The user's session at this computer's screen (logind's Display for the user), undefined while they have none;
    // `ageMs` is how long ago logind started it, where it says.
    readonly session: { readonly id: string; readonly active: boolean; readonly remote: boolean; readonly ageMs: number | undefined } | undefined;
    // Whether graphical-session.target is active in the user manager.
    readonly graphicalTarget: boolean;
}

/** `KEY=VALUE` lines, as `loginctl show-*` and `systemctl show` print them. Pure. */
export const propertiesOf = (text: string): ReadonlyMap<string, string> => {
    const found = new Map<string, string>();
    for (const line of text.split("\n")) {
        const at = line.indexOf("=");
        if (at > 0) {
            found.set(line.slice(0, at), line.slice(at + 1).trim());
        }
    }
    return found;
};

/** Whether the desktop is there to ask in, given the facts and how long the session has been seen active. Pure. */
export const desktopOf = (facts: DesktopFacts, activeForMs: number): Desktop => {
    const session = facts.session;
    // polkit asks only in a local, active session: anywhere else it says no without asking.
    if (session === undefined || !session.active || session.remote) {
        return "away";
    }
    return facts.graphicalTarget || activeForMs >= SETTLE_MS ? "ready" : "starting";
};

// CLOCK_MONOTONIC in microseconds, the clock logind's TimestampMonotonic is on (Node's hrtime on Linux).
const monotonicUs = (): bigint => process.hrtime.bigint() / 1000n;

/**
 * The facts, or undefined where loginctl cannot say (not installed, no logind): the helper then asks as it always did.
 * A helper runs as a user logind knows (signed in, or lingering), so a show-user that fails is logind not answering.
 */
export const readDesktopFacts = async (runner: Runner, uid: string, nowUs: () => bigint = monotonicUs): Promise<DesktopFacts | undefined> => {
    const user = await runner({ command: "loginctl", args: ["show-user", uid, "--property=Display"], timeoutMs: LOGINCTL_TIMEOUT_MS });
    if (user.exitCode !== 0 || user.timedOut) {
        return undefined;
    }
    const id = propertiesOf(user.stdout).get("Display") ?? "";
    if (id === "") {
        return { session: undefined, graphicalTarget: false };
    }
    const [shown, target] = await Promise.all([
        runner({ command: "loginctl", args: ["show-session", id, "--property=Active", "--property=Remote", "--property=TimestampMonotonic"], timeoutMs: LOGINCTL_TIMEOUT_MS }),
        runner({ command: "systemctl", args: ["--user", "is-active", "graphical-session.target"], timeoutMs: LOGINCTL_TIMEOUT_MS }),
    ]);
    const session = propertiesOf(shown.stdout);
    const stamp = session.get("TimestampMonotonic") ?? "";
    const started = /^\d+$/u.test(stamp) ? BigInt(stamp) : 0n;
    const at = nowUs();
    const ageMs = started > 0n && at > started ? Number((at - started) / 1000n) : undefined;
    return {
        session: shown.exitCode === 0 ? { id, active: session.get("Active") === "yes", remote: session.get("Remote") === "yes", ageMs } : undefined,
        graphicalTarget: target.stdout.trim() === "active",
    };
};

/** What `linuxDesktop` reads the clocks and watches the folders with: the real ones, unless a test passes its own. */
export interface DesktopSeams {
    readonly now?: () => number;
    readonly nowUs?: () => bigint;
    readonly folders?: readonly string[];
    readonly folder?: WatchFolder;
}

/**
 * The helper's watch on this user's desktop: `read` reads it afresh, and `changes` says when it may have changed (logind
 * rewrote a state file; while it is starting, graphical-session.target reached or SETTLE_MS passed). A session's time
 * active counts from when logind started it, or from when this watch first saw it active where logind does not say.
 */
export const linuxDesktop = (runner: Runner, uid: string, { now = Date.now, nowUs = monotonicUs, folders = LOGIND_FOLDERS, folder = watchFolder }: DesktopSeams = {}): DesktopWatch => {
    let since: { readonly id: string; readonly at: number } | undefined;
    const read = async (): Promise<Desktop> => {
        const facts = await readDesktopFacts(runner, uid, nowUs);
        if (facts === undefined) {
            return "ready";
        }
        const session = facts.session;
        if (session === undefined || !session.active) {
            since = undefined;
        } else if (since?.id !== session.id) {
            since = { id: session.id, at: now() - (session.ageMs ?? 0) };
        }
        return desktopOf(facts, since === undefined ? 0 : now() - since.at);
    };
    const targetReached = async (): Promise<boolean> =>
        (await runner({ command: "systemctl", args: ["--user", "is-active", "graphical-session.target"], timeoutMs: LOGINCTL_TIMEOUT_MS })).stdout.trim() === "active";
    // Resolves once the target is reached, or when `signal` aborts.
    const untilTarget = async (signal: AbortSignal): Promise<void> => {
        // allow(product-polling): the user manager says a target was reached only to its D-Bus subscribers, which the
        // helper is not; asked once a second only while a desktop is starting, which SETTLE_MS bounds
        while (!signal.aborted) {
            await sleep(STARTING_CHECK_MS, { signal });
            if (!signal.aborted && (await targetReached())) {
                return;
            }
        }
    };
    return {
        read,
        changes: () => {
            // Set by a change since the last `next` returned, so one that lands while the helper reads is not missed.
            let changed = false;
            let wake: (() => void) | undefined;
            const mark = (): void => {
                changed = true;
                wake?.();
            };
            const watches = folders.map((path) => watchPath(path, mark, { within: true, folder }));
            const watched = watches.some((watch) => watch.watching);
            return {
                next: async (desktop, signal) => {
                    const over = new AbortController();
                    const unhook = whenAborted(signal, () => over.abort());
                    try {
                        const waits = [
                            new Promise<void>((resolve) => {
                                if (changed) {
                                    resolve();
                                    return;
                                }
                                wake = resolve;
                                whenAborted(over.signal, resolve);
                            }),
                        ];
                        if (desktop === "starting") {
                            waits.push(sleep(Math.max(0, (since?.at ?? now()) + SETTLE_MS - now()), { signal: over.signal }), untilTarget(over.signal));
                        } else if (!watched) {
                            waits.push(sleep(AWAY_FALLBACK_MS, { signal: over.signal }));
                        }
                        await Promise.race(waits);
                    } finally {
                        over.abort();
                        unhook();
                        changed = false;
                        wake = undefined;
                    }
                },
                close: () => {
                    for (const watch of watches) {
                        watch.close();
                    }
                },
            };
        },
    };
};
