import { constants } from "node:fs";
import { access, mkdir } from "node:fs/promises";
import { connect } from "node:net";
import { SingleFlight } from "@intentic/base/async";
import { exec } from "@intentic/base/git";
import type { Display } from "../browser/cast/display.js";
import { untilReady, watchEntry } from "../browser/events/until-ready.js";
import { watchXEvents } from "../browser/events/x-events.js";
import { spawnAs } from "../workload/workload-class.js";

/* THE DESKTOP'S BUSES (2026-11-30): a session D-Bus and the AT-SPI accessibility bus beside the sandbox desktop's
   display, so a window's controls can be read and acted on (cua-driver, through desktop-automation), not only its
   pixels. Started with the desktop and gone with its display; one per display, at a path its number decides, so a
   restarted daemon finds the one it left without remembering anything.

   What a program needs to be read, measured on this desktop under Xvfb with cua-driver-rs 0.69.0 and at-spi2-core
   2.56: GTK 3 and 4, Chromium 156 and Electron 45 need only DISPLAY, since the accessibility bus's launcher writes its
   address on the root window (AT_SPI_BUS) and each of them reads it there; neither --force-renderer-accessibility nor
   ACCESSIBILITY_ENABLED=1 was needed, Chromium building its tree once asked. Qt 6.8 (FeatherPad) joins only once it
   reaches a session bus: with DBUS_SESSION_BUS_ADDRESS it joined through the same root-window address, without it it
   never did, QT_LINUX_ACCESSIBILITY_ALWAYS_ON=1 or not. So every way a program reaches this desktop carries the session
   bus: `open` and a repository's run through programEnv, the agent's own shell through the line desktopShellPrefix
   gives the tool text.

   Rejected: dbus-x11's autolaunch, which would have made DISPLAY alone enough for Qt too. It hands every display a
   session bus of its own, the browsers' displays included, and measured here a program on a display with none started
   one and a second accessibility-bus launcher with it, which took over the first's socket and the root-window address. */

const DBUS_DAEMON = "/usr/bin/dbus-daemon";
const AT_SPI_LAUNCHER = "/usr/libexec/at-spi-bus-launcher";
const XPROP = "/usr/bin/xprop";
// Where the browser pack puts the cua-driver it pins; the desktop's own Desktop names it to desktop-automation.
const CUA_DRIVER_IN_IMAGE = "/opt/cua-driver/cua-driver";

const busDir = (display: Display): string => `/tmp/.intentic-desktop-${display.name.slice(1)}`;
const busSocket = (display: Display): string => `${busDir(display)}/bus`;
export const busAddress = (display: Display): string => `unix:path=${busSocket(display)}`;

const installed = async (path: string): Promise<boolean> =>
    await access(path, constants.X_OK).then(
        () => true,
        // allow(silent-catch): a program that is not there, or not runnable, is what the false answer says
        () => false,
    );

/* The supervisor, one shell in a process group of its own as the display's other servers are, so it outlives a daemon
   restart and is found again by its socket. It starts the session bus, waits for it to say it listens (its address,
   printed into a fifo once its socket is bound: no clock), then the accessibility bus's launcher on it (its socket in
   the same folder, through XDG_RUNTIME_DIR, not the per-display path under ~/.cache that any other
   launcher would also take), then waits on the X server: `xprop -spy` returns only once the display is gone, and
   `kill 0` takes the whole group with it, launcher, accessibility bus and registry included, as it does when the shell
   itself is signalled (the trap, which a shell runs only between commands: hence `& wait`). Every one of them is
   given the display: the launcher names its socket after it and writes the address on that display's root window.
   Arguments: the display, the folder, the launcher (empty when at-spi2-core is not installed). */
const SUPERVISOR = `umask 077
trap 'trap - TERM; kill 0' HUP INT TERM
export DISPLAY="$1"
dir=$2
mkdir -p "$dir" && rm -f "$dir/bus" "$dir/ready" && mkfifo "$dir/ready"
${DBUS_DAEMON} --session --address="unix:path=$dir/bus" --nofork --nopidfile --print-address=3 3>"$dir/ready" &
read -r _ < "$dir/ready"; rm -f "$dir/ready"
if [ -n "$3" ] && [ -x "$3" ]; then DBUS_SESSION_BUS_ADDRESS="unix:path=$dir/bus" XDG_RUNTIME_DIR="$dir" "$3" --launch-immediately & fi
if command -v xprop >/dev/null 2>&1; then xprop -root -spy _NET_SUPPORTED >/dev/null 2>&1 & wait $!; else wait; fi
kill 0
`;

// Whether something answers on the socket; a file nothing is bound to (a bus killed outright) does not count.
const answers = (path: string): Promise<boolean> =>
    new Promise((resolve) => {
        const socket = connect({ path });
        const settle = (up: boolean): void => {
            socket.destroy();
            resolve(up);
        };
        socket.once("connect", () => settle(true));
        socket.once("error", () => settle(false));
        socket.setTimeout(500, () => settle(false));
    });

// Whether the accessibility bus's address is on the display's root window, where GTK 3 looks for it once, as it starts:
// a program started between the session bus answering and the launcher writing it was never readable (measured: yad,
// started at once after the session bus's socket answered, joined nothing).
const atSpiPublished = async (display: Display): Promise<boolean> => {
    try {
        const { stdout } = await exec(XPROP, ["-root", "AT_SPI_BUS"], { env: { ...process.env, DISPLAY: display.name }, timeout: 2_000 });
        return stdout.includes(`${busDir(display)}/at-spi/`);
    } catch {
        // allow(silent-catch): a display that does not answer has published nothing yet; the wait asks again
        return false;
    }
};

// Up: the session bus answers and, where at-spi2-core is installed, the accessibility bus is published.
const busesUp = async (display: Display, publishes: boolean): Promise<boolean> =>
    (await answers(busSocket(display))) && (!publishes || (await atSpiPublished(display)));

const BUS_WAIT_MS = 5_000;
const starting = new SingleFlight<string, boolean>();

// What this process last found, so a program's environment is built without touching the disk: the displays whose
// session bus answered, and whether the image carries its cua-driver. Both are learned by ensureDesktopBus, which every
// use of the desktop runs first.
const busUp = new Set<string>();
let imageDriver = false;

// Up once asked again on what says so: the session bus's socket appearing in its folder, and the accessibility bus's
// address landing on the root window (its PropertyNotify), each heard as it happens. A supervisor that exits has failed.
const start = async (display: Display): Promise<boolean> => {
    const launcher = (await installed(AT_SPI_LAUNCHER)) ? AT_SPI_LAUNCHER : "";
    const publishes = launcher !== "" && (await installed(XPROP));
    // Made here first, so its socket's arrival can be watched from before the supervisor starts.
    await mkdir(busDir(display), { recursive: true, mode: 0o700 });
    const child = spawnAs({ class: "service" }, "sh", ["-c", SUPERVISOR, "intentic-desktop-bus", display.name, busDir(display), launcher], {
        stdio: "ignore",
        detached: true,
    });
    // A shell that cannot start, or a supervisor that gave up, leaves nothing to wait for.
    const gone = new Promise<void>((resolve) => {
        child.once("error", () => resolve());
        child.once("exit", () => resolve());
    });
    child.unref();
    return await untilReady({
        check: () => busesUp(display, publishes),
        watch: (changed) => {
            const stopSocket = watchEntry(busSocket(display), changed);
            const stopRoot = publishes
                ? watchXEvents(display.name, "root", ["property"], (event) => {
                      if (event.atom === "AT_SPI_BUS") {
                          changed();
                      }
                  })
                : undefined;
            return () => {
                stopSocket();
                stopRoot?.();
            };
        },
        gone,
        timeoutMs: BUS_WAIT_MS,
    });
};

// The display's buses, started where they are not up. False without dbus-daemon (a sandbox built before the browser
// pack carried it): the desktop then works as before, its windows read by their pixels alone.
export const ensureDesktopBus = async (display: Display): Promise<boolean> => {
    imageDriver = await installed(CUA_DRIVER_IN_IMAGE);
    if (!(await installed(DBUS_DAEMON))) {
        return false;
    }
    // A start in flight is joined before the socket is asked: the session bus answers before the launcher has published
    // the accessibility bus, and a program started in between would never be readable.
    const up = (await starting.joined(display.name)) ?? ((await answers(busSocket(display))) || (await starting.run(display.name, async () => await start(display))));
    if (up) {
        busUp.add(display.name);
    } else {
        busUp.delete(display.name);
    }
    return up;
};

// What a program started on the desktop runs with: its display, and the session bus a Qt program needs to be read,
// once this process has found it up.
export interface ProgramEnv {
    readonly DISPLAY: string;
    readonly DBUS_SESSION_BUS_ADDRESS?: string;
}

export const programEnv = (display: Display): ProgramEnv =>
    busUp.has(display.name) ? { DISPLAY: display.name, DBUS_SESSION_BUS_ADDRESS: busAddress(display) } : { DISPLAY: display.name };

// The environment the desktop's own Desktop (desktop-automation) drives it with: a program's, and the cua-driver the
// image carries, unless the process names one of its own.
export const screenEnv = (display: Display, base: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv => {
    const env: NodeJS.ProcessEnv = { ...base, ...programEnv(display) };
    if (env["INTENTIC_CUA_DRIVER"] === undefined && imageDriver) {
        env["INTENTIC_CUA_DRIVER"] = CUA_DRIVER_IN_IMAGE;
    }
    return env;
};

// The variables to put before a command in the agent's own shell, as the tool text writes them.
export const desktopShellPrefix = (display: Display): string =>
    Object.entries(programEnv(display))
        .map(([name, value]) => `${name}=${value}`)
        .join(" ");
