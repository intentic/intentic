import { spawn } from "node:child_process";
import { readdir, readFile, readlink, stat } from "node:fs/promises";
import { basename, join } from "node:path";
import { isInside } from "@intentic/base/contained";
import { runBounded } from "@intentic/base/process";
import { homeDir } from "@intentic/local-agent";
import { appIdFrom, type AppLaunch, iconUrl, onPath, type PlatformApp, type RunningMatch, type RunningPrograms } from "./app-reading.js";

/* THE PROGRAMS WITH A WINDOW ON A LINUX COMPUTER (2026-12-21), as its launcher lists them: the freedesktop desktop
   entries in the user's folder, Flatpak's exports, the system's data folders and Snap's, the first file of an id
   deciding it, as the Desktop Entry Specification says. The rules read are the ones that decide whether a launcher shows
   an entry and how it starts it (Type, Hidden, NoDisplay, Terminal, OnlyShowIn and NotShowIn against this desktop,
   TryExec, Exec's quoting and field codes), as the sandbox's own reading does for its screen (_sandbox/sandbox
   desktop/desktop-entries.ts, which knows no desktop of its own and so hides every OnlyShowIn entry). Localised names are
   not read.

   Its package is read from where it lies: a Flatpak's export names its app, and dpkg says which Debian package owns a
   file in /usr/share. Its icon is the theme's PNG or SVG of a size a dock draws, or the file Icon names. */

// Where desktop entries are, first wins, under a home and data dirs the caller can name (tests use a folder of their own).
export interface LinuxPlaces {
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

// The keys of the `[Desktop Entry]` group, unlocalised; a key of another group (an action's) is not the app's.
export const entryKeys = (text: string): ReadonlyMap<string, string> => {
    const keys = new Map<string, string>();
    let inEntry = false;
    for (const raw of text.split(/\r?\n/)) {
        const line = raw.trim();
        if (line === "" || line.startsWith("#")) {
            continue;
        }
        if (line.startsWith("[")) {
            inEntry = line === "[Desktop Entry]";
            continue;
        }
        const at = line.indexOf("=");
        if (inEntry && at > 0 && !keys.has(line.slice(0, at).trim())) {
            keys.set(line.slice(0, at).trim(), line.slice(at + 1).trim());
        }
    }
    return keys;
};

const unescapeValue = (value: string): string =>
    value.replace(/\\([sntr\\])/g, (_, code: string) => ({ s: " ", n: "\n", t: "\t", r: "\r", "\\": "\\" })[code] ?? code);

/** Exec split into its arguments: spaces separate, double quotes group, and inside quotes a backslash escapes `"`, `` ` ``,
 *  `$` and `\`. Undefined for an unclosed quote. Pure. */
export const splitExec = (exec: string): string[] | undefined => {
    const args: string[] = [];
    let current = "";
    let started = false;
    let quoted = false;
    for (let index = 0; index < exec.length; index++) {
        const char = exec.charAt(index);
        if (quoted) {
            if (char === "\\" && index + 1 < exec.length && '"`$\\'.includes(exec.charAt(index + 1))) {
                current += exec.charAt(++index);
            } else if (char === '"') {
                quoted = false;
            } else {
                current += char;
            }
        } else if (char === '"') {
            quoted = true;
            started = true;
        } else if (char === " " || char === "\t") {
            if (started) {
                args.push(current);
                current = "";
                started = false;
            }
        } else {
            current += char;
            started = true;
        }
    }
    if (quoted) {
        return undefined;
    }
    return started ? [...args, current] : args;
};

// Field codes for files and URLs go, since nothing is handed to the app; `%c` is its name, `%k` its file, `%%` a percent.
export const expandFieldCodes = (args: readonly string[], fields: { readonly name: string; readonly icon: string | undefined; readonly file: string }): string[] =>
    args.flatMap((arg) => {
        if (arg === "%i") {
            return fields.icon === undefined ? [] : ["--icon", fields.icon];
        }
        if (/^%[fFuUdDnNvm]$/.test(arg)) {
            return [];
        }
        return [arg.replace(/%(.)/g, (whole, code: string) => (code === "%" ? "%" : code === "c" ? fields.name : code === "k" ? fields.file : /[fFuUdDnNvmi]/.test(code) ? "" : whole))];
    });

const listOf = (value: string | undefined): string[] => (value ?? "").split(";").filter((item) => item !== "");

// Why a launcher on this desktop would not show the entry, from its keys; undefined when it would.
export const notShownBecause = (keys: ReadonlyMap<string, string>, desktops: readonly string[]): string | undefined => {
    if (keys.get("Type") !== "Application") {
        return "not an application";
    }
    if (keys.get("Hidden") === "true" || keys.get("NoDisplay") === "true") {
        return "hidden from launchers";
    }
    if (keys.get("Terminal") === "true") {
        return "a terminal program";
    }
    const only = listOf(keys.get("OnlyShowIn"));
    if (only.length > 0 && !only.some((desktop) => desktops.includes(desktop))) {
        return "made for another desktop";
    }
    return listOf(keys.get("NotShowIn")).some((desktop) => desktops.includes(desktop)) ? "kept off this desktop" : undefined;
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

export interface DesktopEntryRead {
    readonly id: string;
    readonly file: string;
    // The data folder it was found under.
    readonly dir: string;
    readonly name: string;
    readonly icon: string | undefined;
    readonly argv: readonly string[];
}

// One file as a launcher on `desktops` reads it: an entry it shows, or undefined. `installed` answers TryExec.
const readEntry = (
    text: string,
    where: { readonly id: string; readonly file: string; readonly dir: string },
    desktops: readonly string[],
    installed: (program: string) => boolean,
): DesktopEntryRead | undefined => {
    const keys = entryKeys(text);
    if (notShownBecause(keys, desktops) !== undefined) {
        return undefined;
    }
    const name = unescapeValue(keys.get("Name") ?? "");
    const exec = unescapeValue(keys.get("Exec") ?? "");
    const tryExec = unescapeValue(keys.get("TryExec") ?? "");
    if (name === "" || exec === "" || (tryExec !== "" && !installed(tryExec))) {
        return undefined;
    }
    const iconKey = unescapeValue(keys.get("Icon") ?? "");
    const icon = iconKey === "" ? undefined : iconKey;
    const argv = expandFieldCodes(splitExec(exec) ?? [], { name, icon, file: where.file });
    return argv.length === 0 || argv[0] === "" ? undefined : { ...where, name, icon, argv };
};

// Every `.desktop` file under one applications folder, with its desktop file id (`kde/okular.desktop` is `kde-okular`).
const entryFiles = async (folder: string): Promise<{ id: string; file: string }[]> => {
    // allow(silent-catch): a data folder with no applications folder has no entries
    const names = await readdir(folder, { recursive: true }).catch((): string[] => []);
    return names
        .filter((name) => name.endsWith(".desktop"))
        .toSorted()
        .map((name) => ({ id: name.replace(/\.desktop$/, "").split("/").join("-"), file: join(folder, name) }));
};

// The desktops this session is (XDG_CURRENT_DESKTOP, colon-separated), which OnlyShowIn and NotShowIn are read against.
const currentDesktops = (env: NodeJS.ProcessEnv): string[] => (env["XDG_CURRENT_DESKTOP"] ?? "").split(":").filter((name) => name !== "");

// The entries a launcher on this desktop shows, first file of an id deciding it (a user's copy that hides an app hides
// the system's), in name order.
export const readDesktopEntries = async (places: LinuxPlaces): Promise<DesktopEntryRead[]> => {
    const desktops = currentDesktops(places.env);
    const decided = new Map<string, DesktopEntryRead | undefined>();
    const tryExecs = new Map<string, boolean>();
    for (const dir of dataDirs(places)) {
        // in order: an earlier folder's file of an id decides it
        for (const { id, file } of await entryFiles(join(dir, "applications"))) {
            if (decided.has(id)) {
                continue;
            }
            // allow(silent-catch): an unreadable file hides nothing below it and shows nothing
            const text = await readFile(file, "utf8").catch(() => undefined);
            if (text === undefined) {
                continue;
            }
            const tryExec = unescapeValue(entryKeys(text).get("TryExec") ?? "");
            if (tryExec !== "" && !tryExecs.has(tryExec)) {
                tryExecs.set(tryExec, (await onPath(tryExec, places.env)) !== undefined);
            }
            decided.set(
                id,
                readEntry(text, { id, file, dir }, desktops, (program) => tryExecs.get(program) === true),
            );
        }
    }
    return [...decided.values()].filter((entry) => entry !== undefined).toSorted((one, other) => one.name.localeCompare(other.name) || one.id.localeCompare(other.id));
};

/* ICONS: the theme's own (hicolor, which every app installs into) at a size a dock draws, else the legacy pixmaps, else
   the file Icon names. */

const ICON_SIZES = ["48x48", "64x64", "32x32", "96x96", "128x128", "256x256", "scalable"];

const iconCandidates = (icon: string, dirs: readonly string[], home: string): string[] => {
    if (icon.startsWith("/")) {
        return [icon];
    }
    const themes = [join(home, ".icons"), ...dirs.map((dir) => join(dir, "icons"))];
    return [
        ...ICON_SIZES.flatMap((size) => themes.flatMap((theme) => [join(theme, "hicolor", size, "apps", `${icon}.png`), join(theme, "hicolor", size, "apps", `${icon}.svg`)])),
        ...dirs.flatMap((dir) => [join(dir, "pixmaps", `${icon}.png`), join(dir, "pixmaps", `${icon}.svg`)]),
        `/usr/share/pixmaps/${icon}.png`,
        `/usr/share/pixmaps/${icon}.svg`,
    ];
};

const readIcon = async (icon: string | undefined, places: LinuxPlaces): Promise<string | undefined> => {
    if (icon === undefined) {
        return undefined;
    }
    for (const path of iconCandidates(icon, dataDirs(places), places.home)) {
        const type = path.endsWith(".png") ? "png" : path.endsWith(".svg") ? "svg" : undefined;
        // in order: the first size found is the one drawn
        // allow(silent-catch): an icon file that is not there is the next size looked for
        const found = type === undefined ? undefined : await stat(path).catch(() => undefined);
        if (type !== undefined && found?.isFile() === true && found.size < 32_000) {
            // allow(silent-catch): an icon that cannot be read is an app drawn with its letter
            const bytes = await readFile(path).catch(() => undefined);
            return bytes === undefined ? undefined : iconUrl(bytes, type);
        }
    }
    return undefined;
};

/* PACKAGES */

// A command's output, or nothing when the program is not here or failed: every package reading is optional.
const output = async (command: string, args: readonly string[]): Promise<string> => {
    const result = await runBounded(command, args, { timeoutMs: 15_000, maxOutput: 1_000_000 });
    return result.spawnError === undefined ? result.stdout.text : "";
};

export interface FlatpakApp {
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
const flatpakOf = (entryId: string, apps: readonly FlatpakApp[]): FlatpakApp | undefined =>
    apps.filter((app) => entryId === app.id || entryId.startsWith(`${app.id}.`)).toSorted((one, other) => other.id.length - one.id.length)[0];


// Every shown entry as an installed app: its package and version where Flatpak or dpkg says, and its icon.
export const readLinuxApps = async (places: LinuxPlaces = machinePlaces()): Promise<PlatformApp[]> => {
    const entries = await readDesktopEntries(places);
    const userExports = userFlatpak(places.home);
    const flatpakEntry = (entry: DesktopEntryRead): "user" | "system" | undefined =>
        isInside(userExports, entry.dir) ? "user" : isInside(SYSTEM_FLATPAK, entry.dir) ? "system" : undefined;
    const packaged = entries.filter((entry) => flatpakEntry(entry) === undefined && entry.file.startsWith("/usr/"));
    const [flatpaks, owners] = await Promise.all([
        entries.some((entry) => flatpakEntry(entry) !== undefined) ? output("flatpak", ["list", "--app", "--columns=application,version,installation"]).then(parseFlatpakList) : [],
        packaged.length === 0 ? new Map<string, string>() : output("dpkg-query", ["-S", ...packaged.map((entry) => entry.file)]).then(parseDpkgOwners),
    ]);
    const debs = [...new Set(owners.values())];
    const versions = debs.length === 0 ? new Map<string, string>() : parseDpkgVersions(await output("dpkg-query", ["-W", "-f", "${Package}\t${Version}\n", ...debs]));
    return await Promise.all(
        entries.map(async (entry): Promise<PlatformApp> => {
            const scope = flatpakEntry(entry);
            const flatpak = scope === undefined ? undefined : (flatpakOf(entry.id, flatpaks) ?? { id: entry.id, version: "", installation: scope });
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
                icon: await readIcon(entry.icon, places),
                package: flatpak !== undefined ? { manager: "flatpak", id: flatpak.id } : deb === undefined ? undefined : { manager: "debian", id: deb },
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
    // allow(silent-catch): no /proc to read is no process known to run
    const pids = (await readdir(proc).catch((): string[] => [])).filter((name) => /^\d+$/.test(name));
    await Promise.all(
        pids.map(async (pid) => {
            // allow(silent-catch): another account's process, or one that just ended, says nothing
            const exe = await readlink(join(proc, pid, "exe")).catch(() => undefined);
            // allow(silent-catch): as above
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
