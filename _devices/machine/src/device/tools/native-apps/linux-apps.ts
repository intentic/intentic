import { spawn } from "node:child_process";
import { readdir, readFile, readlink, stat } from "node:fs/promises";
import { basename, join } from "node:path";
import { isInside } from "@intentic/base/contained";
import { runBounded } from "@intentic/base/process";
import { type DesktopEntry, desktopFileId, readDesktopEntry, tryExecOf } from "@intentic/desktop-automation/desktop-entries";
import { homeDir } from "@intentic/local-agent";
import { appIdFrom, type AppLaunch, iconUrl, onPath, type PlatformApp, type RunningMatch, type RunningPrograms } from "./app-reading.js";

/* THE PROGRAMS WITH A WINDOW ON A LINUX COMPUTER (2026-12-21), as its launcher lists them: the freedesktop desktop
   entries in the user's folder, Flatpak's exports, the system's data folders and Snap's, the first file of an id
   deciding it, as the Desktop Entry Specification says. Whether a launcher on this desktop shows an entry, and how it
   starts it, is read by @intentic/desktop-automation's desktop-entries.ts, as a sandbox's own entries are.

   Its package is read from where it lies: a Flatpak's export names its app, and dpkg says which Debian package owns a
   file in /usr/share. Its icon is the theme's PNG or SVG of a size a dock draws, or the file Icon names. */

// Where desktop entries are, first wins, under a home and data dirs the caller can name (tests use a folder of their own).
interface LinuxPlaces {
    readonly home: string;
    readonly env: NodeJS.ProcessEnv;
    // The system-wide Flatpak and Snap folders; absent in a test.
    readonly system?: boolean;
}

const machinePlaces = (): LinuxPlaces => ({ home: homeDir(), env: process.env, system: true });

const SYSTEM_FLATPAK = "/var/lib/flatpak/exports/share";
const SNAP_DESKTOP = "/var/lib/snapd/desktop";
const userFlatpak = (home: string): string => join(home, ".local/share/flatpak/exports/share");

// The data folders, in the order a desktop reads them: the user's, the user's Flatpak exports, XDG_DATA_DIRS (which a
// desktop session already extends with Flatpak's; the agent's own environment may not), the system's Flatpak, Snap's.
const dataDirs = (places: LinuxPlaces): string[] => {
    const own = places.env["XDG_DATA_HOME"] || join(places.home, ".local/share");
    const listed = (places.env["XDG_DATA_DIRS"] || "/usr/local/share:/usr/share").split(":").filter((dir) => dir !== "");
    const all = [own, userFlatpak(places.home), ...listed, ...(places.system === true ? [SYSTEM_FLATPAK, SNAP_DESKTOP] : [])];
    return [...new Set(all.map((dir) => dir.replace(/\/+$/, "")))];
};

// The program Exec starts, past `env` and its assignments: what a process of the app is called.
export const programOf = (argv: readonly string[]): string | undefined => {
    let index = 0;
    if (basename(argv[0] ?? "") === "env") {
        index = 1;
        while (index < argv.length && (/^[A-Za-z_][A-Za-z0-9_]*=/.test(argv[index] ?? "") || (argv[index] ?? "").startsWith("-"))) {
            index += 1;
        }
    }
    return argv[index];
};

// The app id `flatpak run … <id>` starts, which is what `flatpak ps` lists while it runs.
export const flatpakRunOf = (argv: readonly string[]): string | undefined => {
    const program = programOf(argv);
    const at = program === undefined ? -1 : argv.indexOf(program);
    if (program === undefined || basename(program) !== "flatpak" || argv[at + 1] !== "run") {
        return undefined;
    }
    return argv.slice(at + 2).find((arg) => !arg.startsWith("-") && arg.includes("."));
};

interface DesktopEntryRead extends DesktopEntry {
    readonly file: string;
    // The data folder it was found under.
    readonly dir: string;
}

// Every `.desktop` file under one applications folder, with its desktop file id (`kde/okular.desktop` is `kde-okular`).
const entryFiles = async (folder: string): Promise<{ id: string; file: string }[]> => {
    // a data folder with no applications folder has no entries
    const names = await readdir(folder, { recursive: true }).catch((): string[] => []);
    return names
        .filter((name) => name.endsWith(".desktop"))
        .toSorted()
        .map((name) => ({ id: desktopFileId(name), file: join(folder, name) }));
};

// The desktops this session is (XDG_CURRENT_DESKTOP, colon-separated), which OnlyShowIn and NotShowIn are read against.
const currentDesktops = (env: NodeJS.ProcessEnv): string[] => (env["XDG_CURRENT_DESKTOP"] ?? "").split(":").filter((name) => name !== "");

// The entries a launcher on this desktop shows, first file of an id deciding it (a user's copy that hides an app hides
// the system's), in name order.
export const readDesktopEntries = async (places: LinuxPlaces): Promise<DesktopEntryRead[]> => {
    const desktops = currentDesktops(places.env);
    const decided = new Map<string, DesktopEntryRead | undefined>();
    const onPathCache = new Map<string, Promise<boolean>>();
    const checkOnPath = (program: string): Promise<boolean> => {
        const hit = onPathCache.get(program);
        if (hit !== undefined) {
            return hit;
        }
        const pending = onPath(program, places.env).then((found) => found !== undefined);
        onPathCache.set(program, pending);
        return pending;
    };
    for (const dir of dataDirs(places)) {
        // in order: an earlier folder's file of an id decides it
        for (const { id, file } of await entryFiles(join(dir, "applications"))) {
            if (decided.has(id)) {
                continue;
            }
            // an unreadable file hides nothing below it and shows nothing
            const text = await readFile(file, "utf8").catch(() => undefined);
            if (text === undefined) {
                continue;
            }
            const tryExec = tryExecOf(text);
            const installed = tryExec === undefined || (await checkOnPath(tryExec));
            const read = readDesktopEntry(text, { id, file }, () => installed, desktops);
            decided.set(id, read.shown ? { ...read.entry, file, dir } : undefined);
        }
    }
    return [...decided.values()]
        .filter((entry) => entry !== undefined)
        .toSorted((one, other) => one.name.localeCompare(other.name) || one.id.localeCompare(other.id));
};

/* ICONS: the theme's own (hicolor, which every app installs into) at a size a dock draws, else the legacy pixmaps, else
   the file Icon names. */

const ICON_SIZES = ["48x48", "64x64", "32x32", "96x96", "128x128", "256x256", "scalable"];

const iconSearchDirs = (dirs: readonly string[], home: string): string[] => {
    const themes = [join(home, ".icons"), ...dirs.map((dir) => join(dir, "icons"))];
    return [
        ...new Set([
            ...ICON_SIZES.flatMap((size) => themes.map((theme) => join(theme, "hicolor", size, "apps"))),
            ...dirs.map((dir) => join(dir, "pixmaps")),
            "/usr/share/pixmaps",
        ]),
    ];
};

const readIconFile = async (path: string, type: "png" | "svg"): Promise<string | undefined> => {
    // an icon file that is not there is the next size looked for
    const found = await stat(path).catch(() => undefined);
    if (found?.isFile() === true && found.size < 32_000) {
        // an icon that cannot be read is an app drawn with its letter
        const bytes = await readFile(path).catch(() => undefined);
        return bytes === undefined ? undefined : iconUrl(bytes, type);
    }
    return undefined;
};

// Indexes each candidate icon directory via readdir once per readLinuxApps pass so missing theme sizes and icons cost
// zero per-app stat syscalls while preserving the exact hicolor size and pixmaps search order.
const createIconReader = (places: LinuxPlaces): ((icon: string | null) => Promise<string | undefined>) => {
    const dirs = iconSearchDirs(dataDirs(places), places.home);
    const dirEntries = new Map<string, Promise<ReadonlySet<string> | undefined>>();
    const filesIn = (dir: string): Promise<ReadonlySet<string> | undefined> => {
        const hit = dirEntries.get(dir);
        if (hit !== undefined) {
            return hit;
        }
        const pending = readdir(dir).then(
            (names) => new Set(names),
            () => undefined,
        );
        dirEntries.set(dir, pending);
        return pending;
    };
    return async (icon: string | null): Promise<string | undefined> => {
        if (icon === null) {
            return undefined;
        }
        if (icon.startsWith("/")) {
            const type = icon.endsWith(".png") ? "png" : icon.endsWith(".svg") ? "svg" : undefined;
            return type === undefined ? undefined : await readIconFile(icon, type);
        }
        const hasSlash = icon.includes("/");
        const pngName = `${icon}.png`;
        const svgName = `${icon}.svg`;
        for (const dir of dirs) {
            if (!hasSlash) {
                const names = await filesIn(dir);
                if (names === undefined) {
                    continue;
                }
                if (names.has(pngName)) {
                    const url = await readIconFile(join(dir, pngName), "png");
                    if (url !== undefined) {
                        return url;
                    }
                }
                if (names.has(svgName)) {
                    const url = await readIconFile(join(dir, svgName), "svg");
                    if (url !== undefined) {
                        return url;
                    }
                }
            } else {
                const png = await readIconFile(join(dir, pngName), "png");
                if (png !== undefined) {
                    return png;
                }
                const svg = await readIconFile(join(dir, svgName), "svg");
                if (svg !== undefined) {
                    return svg;
                }
            }
        }
        return undefined;
    };
};

/* PACKAGES */

// A command's output, or nothing when the program is not here or failed: every package reading is optional.
const output = async (command: string, args: readonly string[]): Promise<string> => {
    const result = await runBounded(command, args, { timeoutMs: 15_000, maxOutput: 1_000_000 });
    return result.spawnError === undefined ? result.stdout.text : "";
};

interface FlatpakApp {
    readonly id: string;
    readonly version: string;
    readonly installation: string;
}

// `flatpak list --app --columns=application,version,installation`: one tab-separated line per app.
export const parseFlatpakList = (text: string): FlatpakApp[] =>
    text
        .split("\n")
        .map((line) => line.split("\t"))
        .filter((fields) => (fields[0] ?? "").includes("."))
        .map(([id = "", version = "", installation = ""]) => ({ id: id.trim(), version: version.trim(), installation: installation.trim() }));

// `dpkg-query -S <files>`: `package[:arch][, other]: /path` per file it knows.
export const parseDpkgOwners = (text: string): Map<string, string> => {
    const owners = new Map<string, string>();
    for (const line of text.split("\n")) {
        const match = /^([^:,\s]+)(?::[^,:\s]+)?(?:, [^:]+)?: (\/.+)$/.exec(line.trim());
        if (match?.[1] !== undefined && match[2] !== undefined) {
            owners.set(match[2], match[1]);
        }
    }
    return owners;
};

// `dpkg-query -W -f '${Package}\t${Version}\n'`.
export const parseDpkgVersions = (text: string): Map<string, string> =>
    new Map(
        text
            .split("\n")
            .map((line) => line.split("\t"))
            .filter(([name, version]) => name !== undefined && name !== "" && version !== undefined && version !== "")
            .map(([name = "", version = ""]) => [name, version]),
    );

// The Flatpak app an exported entry belongs to: the installed app whose id prefixes the entry's (an app may export
// several), or the entry's own id.
const flatpakOfIndexed = (entryId: string, byId: ReadonlyMap<string, FlatpakApp>): FlatpakApp | undefined => {
    const exact = byId.get(entryId);
    if (exact !== undefined) {
        return exact;
    }
    for (let dot = entryId.lastIndexOf("."); dot > 0; dot = entryId.lastIndexOf(".", dot - 1)) {
        const hit = byId.get(entryId.slice(0, dot));
        if (hit !== undefined) {
            return hit;
        }
    }
    return undefined;
};

// Every shown entry as an installed app: its package and version where Flatpak or dpkg says, and its icon.
export const readLinuxApps = async (places: LinuxPlaces = machinePlaces()): Promise<PlatformApp[]> => {
    const entries = await readDesktopEntries(places);
    const userExports = userFlatpak(places.home);
    const flatpakEntry = (entry: DesktopEntryRead): "user" | "system" | undefined =>
        isInside(userExports, entry.dir) ? "user" : isInside(SYSTEM_FLATPAK, entry.dir) ? "system" : undefined;
    const packaged = entries.filter((entry) => flatpakEntry(entry) === undefined && entry.file.startsWith("/usr/"));
    const [flatpaks, owners] = await Promise.all([
        entries.some((entry) => flatpakEntry(entry) !== undefined)
            ? output("flatpak", ["list", "--app", "--columns=application,version,installation"]).then(parseFlatpakList)
            : [],
        packaged.length === 0
            ? new Map<string, string>()
            : output("dpkg-query", ["-S", ...packaged.map((entry) => entry.file)]).then(parseDpkgOwners),
    ]);
    const flatpaksById = new Map<string, FlatpakApp>();
    for (const app of flatpaks) {
        if (!flatpaksById.has(app.id)) {
            flatpaksById.set(app.id, app);
        }
    }
    const readIcon = createIconReader(places);
    const debs = [...new Set(owners.values())];
    const versions =
        debs.length === 0
            ? new Map<string, string>()
            : parseDpkgVersions(await output("dpkg-query", ["-W", "-f", "${Package}\t${Version}\n", ...debs]));
    return await Promise.all(
        entries.map(async (entry): Promise<PlatformApp> => {
            const scope = flatpakEntry(entry);
            const flatpak =
                scope === undefined ? undefined : (flatpakOfIndexed(entry.id, flatpaksById) ?? { id: entry.id, version: "", installation: scope });
            const deb = owners.get(entry.file);
            const program = programOf(entry.argv);
            const running: RunningMatch = {
                paths: program !== undefined && program.startsWith("/") ? [program] : [],
                names: program === undefined || flatpakRunOf(entry.argv) !== undefined ? [] : [basename(program)],
                flatpak: flatpak?.id,
            };
            const launch: AppLaunch = { kind: "desktop-entry", file: entry.file, id: entry.id, argv: entry.argv };
            return {
                id: appIdFrom(entry.id, "desktop"),
                name: entry.name,
                version: flatpak?.version || (deb === undefined ? undefined : versions.get(deb)),
                icon: await readIcon(entry.icon),
                package:
                    flatpak !== undefined ? { manager: "flatpak", id: flatpak.id } : deb === undefined ? undefined : { manager: "debian", id: deb },
                scope: scope ?? (deb === undefined ? undefined : "system"),
                launch,
                running,
            };
        }),
    );
};

/* RUNNING */

// An interpreter a script's `#!` line names: the kernel starts it with the script as its second word.
const INTERPRETER = /^(?:python[\d.]*|perl|ruby|node|gjs|bash|sh)$/;

// Every program this account can see running, from /proc: each process's executable, the first word of its command
// line, and a script an interpreter runs (`/usr/bin/python3 /usr/bin/meld`), and the Flatpak apps `flatpak ps` lists.
export const readLinuxRunning = async (proc = "/proc"): Promise<RunningPrograms> => {
    const paths = new Set<string>();
    const names = new Set<string>();
    // no /proc to read is no process known to run
    const pids = (await readdir(proc).catch((): string[] => [])).filter((name) => /^\d+$/.test(name));
    await Promise.all(
        pids.map(async (pid) => {
            // another account's process, or one that just ended, says nothing
            const exe = await readlink(join(proc, pid, "exe")).catch(() => undefined);
            // as above
            const cmdline = await readFile(join(proc, pid, "cmdline"), "utf8").catch(() => "");
            const [first = "", second = ""] = cmdline.split("\0");
            const script = INTERPRETER.test(basename(first)) && second.startsWith("/") ? second : undefined;
            for (const program of [exe?.replace(/ \(deleted\)$/, ""), first, script]) {
                if (program !== undefined && program !== "") {
                    paths.add(program);
                    names.add(basename(program));
                }
            }
        }),
    );
    const flatpaks = new Set(
        (await onPath("flatpak")) === undefined
            ? []
            : (await output("flatpak", ["ps", "--columns=application"]))
                  .split("\n")
                  .map((line) => line.trim())
                  .filter((line) => line.includes(".")),
    );
    return { paths, names, flatpaks };
};

/* OPENING */

// How the entry is started: through GLib's own launcher where it is here (it reads the entry as the desktop would), else
// GTK's, else its Exec run as this agent's child, detached.
const linuxLaunchCommand = async (launch: Extract<AppLaunch, { kind: "desktop-entry" }>): Promise<readonly [string, readonly string[]]> => {
    if ((await onPath("gio")) !== undefined) {
        return ["gio", ["launch", launch.file]];
    }
    if ((await onPath("gtk-launch")) !== undefined) {
        return ["gtk-launch", [launch.id]];
    }
    return [launch.argv[0] ?? "", launch.argv.slice(1)];
};

export const launchLinuxApp = async (launch: Extract<AppLaunch, { kind: "desktop-entry" }>): Promise<void> => {
    const [command, args] = await linuxLaunchCommand(launch);
    const child = spawn(command, [...args], { detached: true, stdio: "ignore" });
    child.unref();
    await new Promise<void>((resolve, reject) => {
        child.once("error", (error) => reject(new Error(`Could not start it: ${error.message}`)));
        child.once("spawn", () => resolve());
    });
};
