import type { ChildProcess } from "node:child_process";
import { access, constants, mkdtemp, open, readdir, stat } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, extname, isAbsolute, join, relative } from "node:path";
import { type DesktopEntry, desktopFileId, type ReadEntry, readDesktopEntry, shownEntries, tryExecOf } from "@intentic/desktop-automation/desktop-entries";
import { type ScreenApp, type ScreenApps, ScreenUrlSchema } from "@intentic/sandbox-contract/schemas/screen-apps";
import { undefinedIfMissing } from "@intentic/base/errors";
import { readTextIfExists } from "@intentic/base/fs";
import { withRegularFile } from "../store/plain-files/regular-file.js";
import { spawnAs } from "../workload/workload-class.js";
import { drivableBrowser } from "./on-screen.js";

/* THE APPS THIS SANDBOX CAN SHOW ON ITS OWNER'S SCREEN (2026-12-07), for Intentic OS's launcher (the editor's
   shell/os/OsLauncher.vue) and the Apps view's Open (native-apps/debian/presses.ts): the `.desktop` entries installed here (@intentic/desktop-automation's desktop-entries.ts says which a launcher shows), each
   with its icon as a data: URL the editor draws as it stands, and the press that starts one through `on-screen`. The
   sandbox's own Chromium, which Playwright installs with no entry of its own, is offered beside them, since a browser
   the agent can drive (bin/on-screen) is the first thing an owner wants on the screen from a sandbox. */

/** Where this sandbox's screen apps are read from and started with. A test hands in its own. */
export interface ScreenAppsPlace {
    /** The screen socket: there only while this sandbox may draw (on-screen.ts SCREEN_SOCKET). */
    readonly socket: string;
    /** The data directories whose `applications/` and `icons/` are read, the first winning. */
    readonly dataDirs: readonly string[];
    /** `bin/on-screen`. */
    readonly onScreen: string;
    /** The sandbox's own Chromium executable, when it is installed; never rejects. */
    readonly ownBrowser: () => Promise<string | undefined>;
    /** PATH, for a TryExec named without a directory. */
    readonly path: string;
    /** How long a start is watched for ending at once; EARLY_EXIT_MS unless a test shortens it. */
    readonly earlyExitMs?: number;
}

// THE SANDBOX'S OWN CHROMIUM, as the list names it. An underscore is no desktop file id an app installs.
const OWN_BROWSER_APP = "_browser";

/** The data directories, the user's own first: XDG_DATA_HOME, then Flatpak's exports (the user's, the system's), then
 *  XDG_DATA_DIRS, as Flatpak's own profile script orders them. Pure. */
export const screenDataDirs = (env: NodeJS.ProcessEnv = process.env, home: string = homedir()): string[] => {
    const dataHome = env["XDG_DATA_HOME"] !== undefined && isAbsolute(env["XDG_DATA_HOME"]) ? env["XDG_DATA_HOME"] : join(home, ".local/share");
    const system = (env["XDG_DATA_DIRS"] ?? "").split(":").filter((dir) => isAbsolute(dir));
    const dirs = [dataHome, join(dataHome, "flatpak/exports/share"), "/var/lib/flatpak/exports/share", ...(system.length > 0 ? system : ["/usr/local/share", "/usr/share"])];
    return [...new Set(dirs)];
};

/** Whether this sandbox may draw on the screen now, and if not, why, in the owner's words. Read on every ask: the owner
 *  turns it on and off while the sandbox runs. */
export const screenDrawing = async (socket: string): Promise<Pick<ScreenApps, "drawing" | "reason">> => {
    // No mount or no socket is the answer itself; any other failure to look is a fault, said as one.
    const info = await stat(socket).catch(undefinedIfMissing);
    if (info?.isSocket() === true) {
        return { drawing: true, reason: null };
    }
    return {
        drawing: false,
        reason:
            "This sandbox can't show windows on this computer's screen now: that takes a sandbox running on Intentic OS's desktop edition, or on Windows through Intentic's own engine, and the owner not having turned it off there (on Intentic OS: System settings, Sandbox windows).",
    };
};

// Big enough for any one app's directory; past it the rest is not read, rather than a list a launcher cannot use.
const MOST_APPS = 300;
// A desktop entry is a few kilobytes; a bigger file is not one.
const ENTRY_BYTES = 64 * 1024;

// Every `.desktop` under one `applications/` directory, subdirectories included (their path is part of the id).
const entryFiles = async (root: string, under = root, depth = 0): Promise<string[]> => {
    const listed = (await readdir(under, { withFileTypes: true }).catch(undefinedIfMissing)) ?? [];
    const files: string[] = [];
    for (const item of listed.toSorted((one, other) => one.name.localeCompare(other.name))) {
        const path = join(under, item.name);
        if (item.isDirectory() && depth < 3) {
            files.push(...(await entryFiles(root, path, depth + 1)));
        } else if ((item.isFile() || item.isSymbolicLink()) && item.name.endsWith(".desktop")) {
            files.push(path);
        }
    }
    return files;
};

const executable = async (path: string): Promise<boolean> =>
    access(path, constants.X_OK).then(
        () => true,
        () => false,
    );

// The programs every TryExec names, found once each, so the pure reader can ask synchronously.
const installedPrograms = async (names: readonly string[], path: string): Promise<Set<string>> => {
    const found = new Set<string>();
    const dirs = path.split(":").filter((dir) => isAbsolute(dir));
    for (const name of new Set(names)) {
        const candidates = isAbsolute(name) ? [name] : name.includes("/") ? [] : dirs.map((dir) => join(dir, name));
        for (const candidate of candidates) {
            if (await executable(candidate)) {
                found.add(name);
                break;
            }
        }
    }
    return found;
};

/** One entry a launcher shows, with the file that decided it and that file's text, for a reader that needs more than
 *  the launcher does (the Apps view's Linux apps: which package owns it, which extension wrote it). */
export interface EntryOnDisk {
    readonly entry: DesktopEntry;
    readonly file: string;
    readonly text: string;
}

/** Every desktop entry a launcher shows from these directories, in name order, with its file. */
export const readEntriesOnDisk = async (place: Pick<ScreenAppsPlace, "dataDirs" | "path">): Promise<EntryOnDisk[]> => {
    const files: { readonly id: string; readonly file: string; readonly text: string }[] = [];
    for (const dir of place.dataDirs) {
        const root = join(dir, "applications");
        for (const file of await entryFiles(root)) {
            // A link to nothing is no entry; a file too big to be one is not read.
            const size = (await stat(file).catch(undefinedIfMissing))?.size;
            const text = size !== undefined && size <= ENTRY_BYTES ? await readTextIfExists(file) : undefined;
            if (text !== undefined) {
                files.push({ id: desktopFileId(relative(root, file)), file, text });
            }
            if (files.length >= MOST_APPS * 2) {
                break;
            }
        }
    }
    const installed = await installedPrograms(
        files.flatMap(({ text }) => tryExecOf(text) ?? []),
        place.path,
    );
    const read: ReadEntry[] = files.map(({ id, file, text }) => readDesktopEntry(text, { id, file }, (program) => installed.has(program)));
    // The first file of an id decided it (shownEntries), so that is the file it is read with.
    return shownEntries(read)
        .slice(0, MOST_APPS)
        .flatMap((entry) => {
            const decided = files.find((each) => each.id === entry.id);
            return decided === undefined ? [] : [{ entry, file: decided.file, text: decided.text }];
        });
};

const readEntries = async (place: Pick<ScreenAppsPlace, "dataDirs" | "path">): Promise<DesktopEntry[]> =>
    (await readEntriesOnDisk(place)).map(({ entry }) => entry);

/* ICONS. The icon theme specification's lookup, cut to what an app installs: hicolor (every app's fallback theme), at a
   size a launcher tile shows sharply, then pixmaps. PNG and SVG only, which an <img> draws; XPM is not. An SVG in an
   <img> runs no script. */

// A tile is drawn at 32–48 CSS pixels, so 64–128 is sharp on a dense screen; a scalable SVG next, then whatever is there.
const ICON_SIZES: readonly (readonly [string, ".png" | ".svg"])[] = [
    ["128x128", ".png"],
    ["96x96", ".png"],
    ["64x64", ".png"],
    ["scalable", ".svg"],
    ["256x256", ".png"],
    ["48x48", ".png"],
    ["512x512", ".png"],
    ["32x32", ".png"],
];
// Carried inside the list, once per app: an icon past this is left out rather than making the list heavy.
const ICON_BYTES = 96 * 1024;
const ICON_TYPES = new Map([
    [".png", "image/png"],
    [".svg", "image/svg+xml"],
]);

const iconCandidates = (icon: string, dataDirs: readonly string[], home: string): string[] => {
    if (isAbsolute(icon)) {
        return [icon];
    }
    // A name written with its extension (against the spec, often) is looked up without it.
    const name = ICON_TYPES.has(extname(icon)) ? icon.slice(0, -extname(icon).length) : icon;
    if (name.includes("/") || name === "" || name.startsWith(".")) {
        return [];
    }
    const themes = [join(home, ".icons"), ...dataDirs.map((dir) => join(dir, "icons"))];
    return [
        ...themes.flatMap((base) => ICON_SIZES.map(([size, type]) => join(base, "hicolor", size, "apps", `${name}${type}`))),
        ...dataDirs.flatMap((dir) => [join(dir, "pixmaps", `${name}.png`), join(dir, "pixmaps", `${name}.svg`)]),
    ];
};

/** The icon an entry names, as a data: URL; null when none of its files is here, or the one found is too big to carry. */
export const iconDataUrl = async (icon: string | null, dataDirs: readonly string[], home: string = homedir()): Promise<string | null> => {
    if (icon === null) {
        return null;
    }
    for (const candidate of iconCandidates(icon, dataDirs, home)) {
        const type = ICON_TYPES.get(extname(candidate));
        if (type === undefined) {
            continue;
        }
        // null for one too big to carry, undefined for none here.
        const bytes = await withRegularFile(candidate, {}, async (handle, info) => (info.size > ICON_BYTES ? null : await handle.readFile())).catch(undefinedIfMissing);
        if (bytes === undefined) {
            continue;
        }
        return bytes === null ? null : `data:${type};base64,${bytes.toString("base64")}`;
    }
    return null;
};

// The launchable app behind each id: an entry, or the sandbox's own Chromium.
interface Launchable {
    readonly app: ScreenApp;
    readonly argv: readonly string[];
}

// Chromium's builds keep their product logo beside the binary.
const ownBrowserLaunchable = async (executablePath: string): Promise<Launchable> => ({
    app: {
        id: OWN_BROWSER_APP,
        name: "Chromium",
        note: "This sandbox's web browser",
        icon: await iconDataUrl(join(dirname(executablePath), "product_logo_48.png"), []),
        drivable: true,
    },
    argv: [executablePath],
});

const launchables = async (place: ScreenAppsPlace): Promise<Launchable[]> => {
    const entries = await readEntries(place);
    const listed = await Promise.all(
        entries.map(async (entry) => ({
            app: { id: entry.id, name: entry.name, note: entry.note, icon: await iconDataUrl(entry.icon, place.dataDirs), drivable: drivableBrowser(entry.argv) },
            argv: entry.argv,
        })),
    );
    // An installed Chromium with an entry of its own already is the browser to offer; the sandbox's own is not offered twice.
    const hasChromium = entries.some((entry) => entry.argv[0] !== undefined && /^chromium(?:-browser)?$/.test(basename(entry.argv[0])));
    const own = hasChromium ? undefined : await place.ownBrowser();
    return own === undefined ? listed : [await ownBrowserLaunchable(own), ...listed];
};

/** What the launcher lists for this sandbox, and the browser a web link opened anywhere on the OS goes to: the first
 *  drivable app listed, so the sandbox's own Chromium whenever it is offered, since it is listed first. */
export const listScreenApps = async (place: ScreenAppsPlace): Promise<ScreenApps> => {
    const apps = (await launchables(place)).map((entry) => entry.app);
    return { ...(await screenDrawing(place.socket)), apps, browser: apps.find((app) => app.drivable)?.id ?? null };
};

/** Why a launch did not happen: the sandbox may not draw, no such app, a web page handed to an app that is no browser,
 *  or the app ended at once. */
export class ScreenAppRefusal extends Error {
    constructor(
        readonly kind: "cannotDraw" | "unknown" | "notBrowser" | "failed",
        message: string,
    ) {
        super(message);
        this.name = "ScreenAppRefusal";
    }
}

// How long a start is watched for ending at once: on-screen's own refusals, a command that is not there, an X11-only app
// that finds no display. All take milliseconds; an app that starts keeps running far past this.
const EARLY_EXIT_MS = 1_200;

// What `on-screen` is written for (its first line says the same).
const SHELL = "/bin/sh";

// Where a started app's output goes under /tmp: a directory of this name, the app's id and a random ending.
const SCREEN_APP_LOG_PREFIX = "intentic-screen-app-";

// The last words the app said before it ended, for the refusal.
const lastWords = (log: string): string =>
    log
        .split("\n")
        .map((line) => line.trim())
        .filter((line) => line !== "")
        .slice(-3)
        .join(" ");

export interface ScreenOpenOptions {
    /** A web page for a drivable browser to open. */
    readonly url?: string;
    /** The command to start, from the entry's own: what the catalog adds to it. */
    readonly command?: (argv: readonly string[]) => readonly string[];
    /** Told when an app that started ends, with whether it ended in failure. */
    readonly exited?: (group: number, failed: boolean) => void;
}

/** What a start left running: its process group, or undefined when it ended cleanly at once. */
export interface ScreenLaunched {
    readonly group: number | undefined;
}

// One start through `on-screen`, watched for its first moment: how it ended within it (undefined: still running), and
// what it had printed.
const startOnScreen = async (
    place: ScreenAppsPlace,
    id: string,
    args: readonly string[],
): Promise<{ readonly child: ChildProcess; readonly ended: number | null | undefined; readonly said: () => Promise<string> }> => {
    // Kept after the start, for whoever wants to know why an app went away later (scratch-sweep.ts removes it in time). A
    // new directory each start: under a fixed name in /tmp, a link left there would have this truncate what it points at.
    const logPath = join(await mkdtemp(join(tmpdir(), `${SCREEN_APP_LOG_PREFIX}${id}-`)), "output.log");
    // The child gets its own copy of the descriptor as it is spawned, so the daemon's is closed straight after.
    const log = await open(logPath, "wx", 0o600);
    const child = await (async () => {
        try {
            // Read by its shell rather than run as a program: the daemon's own copy is a file of the checkout, whose mode
            // is whatever git kept (0644, so until 2026-12-27 no app the owner opened ever reached their screen from a
            // published image, and every one fell back to the picture in a tab).
            return spawnAs({ class: "panel" }, SHELL, [place.onScreen, ...args], { detached: true, stdio: ["ignore", log.fd, log.fd] });
        } finally {
            await log.close();
        }
    })();
    let unstarted = "";
    const ended = await new Promise<number | null | undefined>((resolve) => {
        const timer = setTimeout(() => resolve(undefined), place.earlyExitMs ?? EARLY_EXIT_MS);
        child.once("error", (error) => {
            clearTimeout(timer);
            unstarted = error.message;
            resolve(-1);
        });
        child.once("exit", (code, signal) => {
            clearTimeout(timer);
            resolve(signal === null ? code : -1);
        });
    });
    return { child, ended, said: async () => `${(await readTextIfExists(logPath)) ?? ""}\n${unstarted}` };
};

// A shell answers a signal its command ended by as 128 and up (a quit, `on-screen` being the shell): an end, no failure.
const endedInFailure = (code: number | null): boolean => code !== null && code > 0 && code <= 128;

// What an app that speaks only X11 says as it finds no X display ("cannot open display", Qt's xcb plugin, "Missing X
// server or $DISPLAY"), and the two programs that give it one (`on-screen --x11`, the xwayland image pack).
const WANTS_X11 = /\bdisplay\b|\bX ?server\b|\bxcb\b/i;
const X11_PROGRAMS = ["xwayland-satellite", "Xwayland"] as const;

/**
 * Starts one of this sandbox's apps on the owner's screen through `on-screen`, in its own process group so it outlives
 * a daemon restart, as an app the owner opened should. Settles once it has kept running past the first moment, or ended
 * cleanly within it (a browser handing its window to the one already open); throws a ScreenAppRefusal otherwise. One
 * that ends saying it found no X display is started again with one of its own, where this image can give it that.
 * With a url, a drivable browser opens that page: it is the last argument, after every flag on-screen adds, and a
 * Chromium already running on that profile takes it as a new tab while the process started for it ends at once with 0,
 * which is the clean hand-over above. Any other app is refused one.
 */
export const launchScreenApp = async (place: ScreenAppsPlace, id: string, { url, command = (argv) => argv, exited }: ScreenOpenOptions = {}): Promise<ScreenLaunched> => {
    const drawing = await screenDrawing(place.socket);
    if (!drawing.drawing) {
        throw new ScreenAppRefusal("cannotDraw", drawing.reason ?? "");
    }
    const app = (await launchables(place)).find((entry) => entry.app.id === id);
    if (app === undefined) {
        throw new ScreenAppRefusal("unknown", `No app ${id} is installed in this sandbox.`);
    }
    if (url !== undefined && !app.app.drivable) {
        throw new ScreenAppRefusal("notBrowser", `${app.app.name} doesn't open web pages: a link opens in this sandbox's browser.`);
    }
    // The route's schema has said so already; checked here too, since this becomes an argument the browser reads.
    if (url !== undefined && !ScreenUrlSchema.safeParse(url).success) {
        throw new ScreenAppRefusal("notBrowser", "Only an http or https link opens in this sandbox's browser.");
    }
    const args = url === undefined ? [...command(app.argv)] : [...command(app.argv), url];
    let started = await startOnScreen(place, id, args);
    const failed = (): boolean => started.ended !== undefined && started.ended !== 0;
    if (failed() && WANTS_X11.test(await started.said()) && (await installedPrograms(X11_PROGRAMS, place.path)).size === X11_PROGRAMS.length) {
        started = await startOnScreen(place, id, ["--x11", ...args]);
    }
    if (failed()) {
        const words = lastWords(await started.said());
        throw new ScreenAppRefusal("failed", `${app.app.name} ended as it started${words === "" ? "." : `: ${words}`}`);
    }
    const { child } = started;
    const group = started.ended === undefined ? child.pid : undefined;
    if (group !== undefined) {
        child.once("exit", (code, signal) => exited?.(group, signal === null && endedInFailure(code)));
        child.unref();
    }
    return { group };
};
