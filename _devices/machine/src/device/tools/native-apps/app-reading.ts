import { createHash } from "node:crypto";
import { access, constants } from "node:fs/promises";
import { delimiter, isAbsolute, join } from "node:path";
import { DEVICE_APP_ID_PATTERN, type DeviceApp, type DeviceAppPackage } from "@intentic/sandbox-contract/schemas/device-apps";

/* ONE INSTALLED APP AS A PLATFORM READS IT (2026-12-21): what installed_apps says of it, and what only this agent keeps:
   how to open it, which programs say it is running, and, on Windows, the uninstaller its installer registered. Each
   platform's reader (linux-apps.ts, windows-apps.ts, macos-apps.ts) answers these; native-apps.ts adds whether it runs,
   what this agent installed it from, and the jobs. */

// What tells that an app is running: a process whose program is one of these paths, or has one of these file names, or
// a Flatpak instance of this app id.
export interface RunningMatch {
    readonly paths: readonly string[];
    readonly names: readonly string[];
    readonly flatpak?: string | undefined;
    // Inside an app bundle: a process whose program is under this folder (macOS).
    readonly under?: string | undefined;
}

// How the app is opened on this computer's screen.
export type AppLaunch =
    | { readonly kind: "desktop-entry"; readonly file: string; readonly id: string; readonly argv: readonly string[] }
    | { readonly kind: "shortcut"; readonly path: string }
    | { readonly kind: "bundle"; readonly path: string };

export interface PlatformApp {
    readonly id: string;
    readonly name: string;
    readonly version?: string | undefined;
    readonly icon?: string | undefined;
    readonly package?: DeviceAppPackage | undefined;
    // A system Flatpak or a Debian package needs root to take out; a user's Flatpak does not.
    readonly scope?: "user" | "system" | undefined;
    readonly launch: AppLaunch;
    readonly running: RunningMatch;
    // Windows: the command line its installer registered to take it out, and whether it runs without asking anything.
    readonly uninstaller?: { readonly command: string; readonly quiet: boolean } | undefined;
    // What removing it takes out when that is more than this app (a suite's one uninstaller): its name, for the job.
    readonly removes?: string | undefined;
}

// What a running-process scan found: every program's full path and file name, lowercased on Windows and macOS, and the
// running Flatpak app ids.
export interface RunningPrograms {
    readonly paths: ReadonlySet<string>;
    readonly names: ReadonlySet<string>;
    readonly flatpaks: ReadonlySet<string>;
}

export const NOTHING_RUNNING: RunningPrograms = { paths: new Set(), names: new Set(), flatpaks: new Set() };

// Windows and macOS file systems ignore case, so a path is compared lowercased there.
const folded = (text: string, platform: NodeJS.Platform): string => (platform === "linux" ? text : text.toLowerCase());

const hasPathUnder = (paths: ReadonlySet<string>, under: string): boolean => {
    for (const path of paths) {
        if (path.startsWith(under)) {
            return true;
        }
    }
    return false;
};

export const isRunning = (match: RunningMatch, running: RunningPrograms, platform: NodeJS.Platform = process.platform): boolean => {
    if (match.flatpak !== undefined && running.flatpaks.has(match.flatpak)) {
        return true;
    }
    if (
        match.paths.some((path) => running.paths.has(folded(path, platform))) ||
        match.names.some((name) => running.names.has(folded(name, platform)))
    ) {
        return true;
    }
    const under = match.under === undefined ? undefined : folded(match.under, platform);
    return under !== undefined && hasPathUnder(running.paths, under);
};

// Precomputes every directory prefix of `running.paths` once so matching hundreds of apps with `under` directories
// (Windows app folders and macOS .app bundles) is O(1) per app instead of scanning every running process path per app.
export const createRunningMatcher = (running: RunningPrograms, platform: NodeJS.Platform = process.platform): ((match: RunningMatch) => boolean) => {
    let dirPrefixes: Set<string> | undefined;
    const dirsOf = (): Set<string> => {
        if (dirPrefixes !== undefined) {
            return dirPrefixes;
        }
        dirPrefixes = new Set<string>();
        for (const path of running.paths) {
            for (let i = 0; i < path.length; i += 1) {
                const c = path.charCodeAt(i);
                if (c === 47 || c === 92) {
                    dirPrefixes.add(path.slice(0, i + 1));
                }
            }
        }
        return dirPrefixes;
    };
    return (match) => {
        if (match.flatpak !== undefined && running.flatpaks.has(match.flatpak)) {
            return true;
        }
        if (
            match.paths.some((path) => running.paths.has(folded(path, platform))) ||
            match.names.some((name) => running.names.has(folded(name, platform)))
        ) {
            return true;
        }
        if (match.under === undefined) {
            return false;
        }
        const under = folded(match.under, platform);
        const last = under.charCodeAt(under.length - 1);
        return last === 47 || last === 92 ? dirsOf().has(under) : hasPathUnder(running.paths, under);
    };
};

// An app's id from what names it on this computer: kept as it is where it already reads as an id (a desktop file id, a
// bundle id), else a digest of it, so the id stays the same for as long as what it was made from does.
export const appIdFrom = (raw: string, prefix: string): string => {
    const cleaned = raw.replace(/[^A-Za-z0-9._@+-]/g, "-");
    if (DEVICE_APP_ID_PATTERN.test(cleaned) && cleaned === raw) {
        return cleaned;
    }
    return `${prefix}-${createHash("sha256").update(raw).digest("hex").slice(0, 16)}`;
};

// The largest icon carried, base64 included: a 48×48 PNG is a few kilobytes; a bigger file is a picture, not a mark.
export const ICON_MAX_CHARS = 24_000;

export const iconUrl = (bytes: Uint8Array, type: "png" | "svg"): string | undefined => {
    const url = `data:image/${type === "png" ? "png" : "svg+xml"};base64,${Buffer.from(bytes).toString("base64")}`;
    return url.length > ICON_MAX_CHARS ? undefined : url;
};

// What installed_apps says of one app, once whether it runs is known.
export const deviceAppOf = (app: PlatformApp, running: boolean, removable: boolean): DeviceApp => {
    const said: DeviceApp = { id: app.id, name: app.name, running, removable };
    if (app.version !== undefined && app.version !== "") {
        said.version = app.version.slice(0, 100);
    }
    if (app.icon !== undefined) {
        said.icon = app.icon;
    }
    if (app.package !== undefined) {
        said.package = app.package;
    }
    return said;
};

// A program by name on PATH, found by looking rather than by running anything; an absolute path is taken as it is.
export const onPath = async (program: string, env: NodeJS.ProcessEnv = process.env): Promise<string | undefined> => {
    const executable = async (path: string): Promise<boolean> =>
        await access(path, process.platform === "win32" ? constants.F_OK : constants.X_OK).then(
            () => true,
            () => false,
        );
    if (isAbsolute(program)) {
        return (await executable(program)) ? program : undefined;
    }
    const dirs = [...new Set((env["PATH"] ?? env["Path"] ?? "").split(delimiter).filter((dir) => dir !== ""))];
    const names = process.platform === "win32" && !/\.[a-z]+$/i.test(program) ? [`${program}.exe`, `${program}.cmd`, program] : [program];
    for (const dir of dirs) {
        for (const name of names) {
            // in order: the first directory on PATH that has it is the one a shell would run
            if (await executable(join(dir, name))) {
                return join(dir, name);
            }
        }
    }
    return undefined;
};
