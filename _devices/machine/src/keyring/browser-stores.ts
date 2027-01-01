import { spawn } from "node:child_process";
import { constants, type FSWatcher, watch } from "node:fs";
import { access, copyFile, mkdtemp, open, readdir, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { posix, win32 } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { sleep } from "@intentic/base/async";
import { errorMessage, isMissing } from "@intentic/base/errors";
import { runBounded } from "@intentic/base/process";
import { type FirefoxImportRow, firefoxImportRows } from "@intentic/keyring";
import { homeDir } from "@intentic/local-agent";
import { type CaptureCandidate, findCaptureTarget, normalizeHost, originKey } from "@intentic/sandbox-contract/policy/keyring-origins";
import { z } from "zod";
import { onPath } from "../device/tools/native-apps/app-reading.js";
import { BROWSERS, type BrowserPlace } from "./native-host-install.js";

// THE PASSWORDS A CHROMIUM BROWSER HOLDS HERE, for the Passwords app's "Bring in 89 passwords from Brave" (`keyring app
// stores|open-export|find-export|import-export`). Its values are encrypted for the browser alone (Chrome's and Brave's
// app-bound `v20`), so they are never read from its database: the profiles are found, and each one's logins counted, by
// address and user only, from private copies of `Login Data` removed at once. The passwords themselves come through the
// browser's own export, a CSV the person saves from its password page into Downloads: found there, read, deleted, and
// only then sealed for the keyring. Nothing here logs a value, a user name or an address.

export interface BrowserHome {
    readonly platform: NodeJS.Platform;
    readonly home: string;
    readonly localAppData: string;
    readonly env: NodeJS.ProcessEnv;
}

const hereHome = (): BrowserHome => {
    const home = homeDir();
    return { platform: process.platform, home, localAppData: process.env["LOCALAPPDATA"] ?? win32.join(home, "AppData", "Local"), env: process.env };
};

const pathOf = (home: BrowserHome): typeof posix => (home.platform === "win32" ? win32 : posix);

/** The browser's user data folder: one folder per profile under it. Pure. */
const userDataDir = (home: BrowserHome, browser: BrowserPlace): string =>
    home.platform === "win32" ? win32.join(home.localAppData, ...browser.windowsData.split("\\")) : posix.join(home.home, ".config", browser.linuxConfig);

const readIfThere = async (path: string): Promise<string | undefined> => {
    try {
        return await readFile(path, "utf8");
    } catch (error) {
        if (isMissing(error)) {
            return undefined;
        }
        throw error;
    }
};

const exists = async (path: string): Promise<boolean> =>
    await access(path, constants.F_OK).then(
        () => true,
        () => false,
    );

// ---- profiles ----

export interface ChromiumProfile {
    readonly browser: BrowserPlace;
    /** Its folder's name under the user data folder: `Default`, `Profile 1`. What `--profile-directory` takes. */
    readonly dir: string;
    /** What the browser calls it: `Person 1`, `Work`. */
    readonly name: string;
    readonly path: string;
    /** The one the browser opened last. */
    readonly default: boolean;
}

const PROFILE_DIR = /^(Default|Profile \d+|Guest Profile)$/u;

// Local State and Preferences as far as they are read here; anything else in them, or a file mid-write, is no profile and
// no folder of its own.
const LocalStateSchema = z.object({
    profile: z.object({
        info_cache: z.record(z.string(), z.object({ name: z.string().catch("") }).catch({ name: "" })).catch({}),
        last_used: z.string().optional().catch(undefined),
    }),
});
const PreferencesSchema = z.object({ download: z.object({ default_directory: z.string().min(1) }) });

export interface LocalState {
    readonly profiles: readonly { readonly dir: string; readonly name: string }[];
    readonly lastUsed?: string | undefined;
}

/** `raw` as JSON of `schema`'s shape; undefined for a file mid-write or one of another shape. */
const parseJson = <T>(schema: z.ZodType<T>, raw: string): T | undefined => {
    try {
        const parsed = schema.safeParse(JSON.parse(raw));
        return parsed.success ? parsed.data : undefined;
    } catch {
        // a file mid-write is read as holding nothing, and the caller falls back to its default
        return undefined;
    }
};

/** Local State's profiles, by folder and the name the browser shows, and the one used last. Pure. */
export const parseLocalState = (raw: string): LocalState => {
    const parsed = parseJson(LocalStateSchema, raw);
    if (parsed === undefined) {
        return { profiles: [] };
    }
    const profiles = Object.entries(parsed.profile.info_cache).map(([dir, info]) => ({ dir, name: info.name === "" ? dir : info.name }));
    return { profiles, lastUsed: parsed.profile.last_used };
};

/** Every profile of every Chromium browser this user has run here that has a login database. */
export const chromiumProfiles = async (home: BrowserHome = hereHome()): Promise<ChromiumProfile[]> => {
    const path = pathOf(home);
    const perBrowser = await Promise.all(
        BROWSERS.map(async (browser): Promise<ChromiumProfile[]> => {
            const data = userDataDir(home, browser);
            if (!(await exists(data))) {
                return [];
            }
            const state = parseLocalState((await readIfThere(path.join(data, "Local State"))) ?? "");
            // A browser that has not written Local State yet still has its folders.
            // a browser folder that cannot be listed has no profile to offer
            const named =
                state.profiles.length > 0
                    ? state.profiles
                    : (await readdir(data).catch(() => [])).filter((dir) => PROFILE_DIR.test(dir)).map((dir) => ({ dir, name: dir }));
            const checked = await Promise.all(
                named.map(async ({ dir, name }): Promise<ChromiumProfile | undefined> => {
                    const at = path.join(data, dir);
                    return (await exists(path.join(at, "Login Data")))
                        ? { browser, dir, name, path: at, default: dir === (state.lastUsed ?? "Default") }
                        : undefined;
                }),
            );
            return checked.filter((profile): profile is ChromiumProfile => profile !== undefined);
        }),
    );
    return perBrowser.flat();
};

// ---- the logins, counted ----

export interface StoredLogin {
    /** Where it was saved: `https://github.com/login`, or `android://…@com.example.app/`. */
    readonly url: string;
    readonly username: string;
}

// The local store and, in a Chrome signed in to a Google account, the account's own: the export holds both.
const LOGIN_FILES = ["Login Data", "Login Data For Account"];
// SQLite's companions of a database in use: the write-ahead log, or the rollback journal of a write under way.
const COMPANIONS = ["", "-wal", "-journal"];
// A login with a password the browser could fill: not a "never for this site", not a federated sign-in with no password.
// The value is measured, never read.
const LOGINS_SQL = "SELECT origin_url, signon_realm, username_value FROM logins WHERE blacklisted_by_user = 0 AND length(password_value) > 0";

const LoginRowSchema = z.object({ origin_url: z.string().catch(""), signon_realm: z.string().catch(""), username_value: z.string().catch("") });

const readLoginFile = async (file: string): Promise<StoredLogin[] | undefined> => {
    if (!(await exists(file))) {
        return undefined;
    }
    const scratch = await mkdtemp(posix.join(tmpdir(), "intentic-logins-"));
    try {
        const copy = posix.join(scratch, "logins.db");
        await Promise.all(
            COMPANIONS.map(async (suffix) => {
                try {
                    await copyFile(`${file}${suffix}`, `${copy}${suffix}`);
                } catch (error) {
                    // A companion is there only while the browser has the database open, or mid-write.
                    if (suffix === "" || !isMissing(error)) {
                        throw error;
                    }
                }
            }),
        );
        // Opened writable so SQLite can replay a copied journal into the copy; nothing is written to the profile.
        const db = new DatabaseSync(copy);
        try {
            return db
                .prepare(LOGINS_SQL)
                .all()
                .map((raw) => {
                    const row = LoginRowSchema.parse(raw);
                    // An Android app's login is known by its realm, `android://…@com.example.app/`, as the export writes it.
                    return { url: row.signon_realm.startsWith("android://") ? row.signon_realm : row.origin_url, username: row.username_value };
                });
        } finally {
            db.close();
        }
    } finally {
        await rm(scratch, { recursive: true, force: true });
    }
};

/**
 * A profile's saved logins by address and user, the same one in both stores counted once; undefined where its database
 * could not be read (a browser holding it locked, a schema this does not know).
 */
export const readChromiumLogins = async (profile: string): Promise<StoredLogin[] | undefined> => {
    const path = /^[A-Za-z]:[\\/]|^\\\\/u.test(profile) ? win32 : posix;
    let results: (StoredLogin[] | undefined)[];
    try {
        results = await Promise.all(LOGIN_FILES.map(async (name) => await readLoginFile(path.join(profile, name))));
    } catch {
        // a store that cannot be copied or read is counted as unknown, never as empty
        return undefined;
    }
    const seen = new Map<string, StoredLogin>();
    let read = false;
    for (const logins of results) {
        if (logins === undefined) {
            continue;
        }
        read = true;
        for (const login of logins) {
            seen.set(`${login.url}\u0000${login.username}`, login);
        }
    }
    return read ? [...seen.values()] : undefined;
};

/**
 * The logins as the import would place them, with no value: the keyring's own mapping of a login's address to a site or
 * an Android app (`firefoxImportRows`, which reads only the address and the user), one with no place left out. Pure.
 */
const placed = (logins: readonly StoredLogin[]): readonly FirefoxImportRow[] => firefoxImportRows(logins.map((login) => ({ ...login, password: "" }))).rows;

// Indexed vault lookup matching `findCaptureTarget`'s exact rules in O(1) per site/package instead of O(N * M).
export const createMissingCounter = (entries: readonly CaptureCandidate[]): ((logins: readonly StoredLogin[]) => number) => {
    const siteKeys = new Set<string>();
    const packageKeys = new Set<string>();
    const byUser = new Map<string, CaptureCandidate[]>();
    for (const entry of entries) {
        const user = (entry.username ?? "").trim().toLowerCase();
        const bucket = byUser.get(user);
        if (bucket === undefined) {
            byUser.set(user, [entry]);
        } else {
            bucket.push(entry);
        }
        for (const pattern of entry.rules.hosts) {
            const base = normalizeHost(pattern.startsWith("*.") ? pattern.slice(2) : pattern);
            siteKeys.add(`${user}\u0000${base}`);
        }
        for (const pkg of entry.rules.packages) {
            packageKeys.add(`${user}\u0000${pkg}`);
        }
    }
    const hasSite = (user: string, host: string): boolean => {
        const want = normalizeHost(host);
        if (siteKeys.has(`${user}\u0000${want}`)) {
            return true;
        }
        for (let dot = want.indexOf("."); dot !== -1; dot = want.indexOf(".", dot + 1)) {
            if (siteKeys.has(`${user}\u0000${want.slice(dot + 1)}`)) {
                return true;
            }
        }
        return false;
    };
    return (logins) => {
        const seen = new Set<string>();
        let missing = 0;
        for (const row of placed(logins)) {
            const user = (row.username ?? "").trim().toLowerCase();
            const key = `${originKey(row.origin)}\u0000${user}`;
            if (seen.has(key)) {
                continue;
            }
            seen.add(key);
            let found: boolean;
            if (row.origin.kind === "site") {
                found = hasSite(user, row.origin.host);
            } else if (row.origin.kind === "package") {
                found = packageKeys.has(`${user}\u0000${row.origin.package}`);
            } else {
                found = findCaptureTarget(byUser.get(user) ?? [], row.origin, row.username) !== undefined;
            }
            if (!found) {
                missing += 1;
            }
        }
        return missing;
    };
};

/**
 * How many of these logins the vault has no entry for: none used at the same place by the same user, as the import
 * would find one to update. The same place and user twice is one. Pure.
 */
export const missingFrom = (logins: readonly StoredLogin[], entries: readonly CaptureCandidate[]): number => createMissingCounter(entries)(logins);

// ---- where the export lands ----

const DOWNLOADS_GUID = "{374DE290-123F-4565-9164-39C4925E467B}";

/** The Downloads folder from `reg query …\Shell Folders /v {374DE290-…}`'s answer. Pure. */
export const parseShellFolder = (out: string): string | undefined => {
    const line = out.split(/\r?\n/u).find((candidate) => candidate.includes(DOWNLOADS_GUID));
    const match = line === undefined ? null : /REG_(?:EXPAND_)?SZ\s+(.+)$/u.exec(line.trim());
    const folder = match?.[1]?.trim();
    return folder === undefined || folder === "" ? undefined : folder;
};

/** XDG's Downloads folder from `user-dirs.dirs` (`XDG_DOWNLOAD_DIR="$HOME/Downloads"`). Pure. */
export const parseUserDirs = (text: string, home: string): string | undefined => {
    const match = /^\s*XDG_DOWNLOAD_DIR\s*=\s*"?([^"\n]+)"?\s*$/mu.exec(text);
    const folder = match?.[1]?.replace(/^\$HOME(?=\/|$)/u, home).trim();
    // `$HOME/` alone is how XDG says the folder is turned off.
    const bare = (path: string): string => posix.normalize(path).replace(/\/+$/u, "");
    return folder === undefined || folder === "" || bare(folder) === bare(home) ? undefined : folder;
};

/** This user's Downloads folder, as the system names it. */
const systemDownloads = async (home: BrowserHome): Promise<string> => {
    if (home.platform === "win32") {
        // no answer from the registry leaves Downloads in the home folder, where Windows puts it
        const read = await runBounded("reg.exe", ["query", "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\Shell Folders", "/v", DOWNLOADS_GUID], { timeoutMs: 10_000 }).catch(() => undefined);
        return (read?.exitCode === 0 ? parseShellFolder(read.stdout.text) : undefined) ?? win32.join(home.home, "Downloads");
    }
    const config = home.env["XDG_CONFIG_HOME"] || posix.join(home.home, ".config");
    // an unreadable user-dirs.dirs leaves ~/Downloads, as xdg-user-dir answers then
    const dirs = await readIfThere(posix.join(config, "user-dirs.dirs")).catch(() => undefined);
    return (dirs === undefined ? undefined : parseUserDirs(dirs, home.home)) ?? posix.join(home.home, "Downloads");
};

/** The profile's own download folder, where the person changed it (Preferences' `download.default_directory`). Pure. */
export const preferredDownloads = (preferences: string): string | undefined => {
    return parseJson(PreferencesSchema, preferences)?.download.default_directory;
};

/**
 * Where the browser's export is saved unless the person goes elsewhere: Chromium's save dialog opens on the profile's
 * download folder, which is the system's Downloads unless changed. Both are watched.
 */
export const exportFolders = async (profile: ChromiumProfile, home: BrowserHome = hereHome()): Promise<string[]> => {
    // a profile whose Preferences cannot be read saves into the system's Downloads
    const own = preferredDownloads((await readIfThere(pathOf(home).join(profile.path, "Preferences")).catch(() => undefined)) ?? "");
    const folders = [own, await systemDownloads(home)].filter((folder): folder is string => folder !== undefined);
    const key = (folder: string): string => (home.platform === "win32" ? win32.normalize(folder).toLowerCase() : posix.normalize(folder));
    return folders.filter((folder, at) => folders.findIndex((other) => key(other) === key(folder)) === at);
};

// ---- the export file ----

/** A password export's header: Chromium writes `name,url,username,password,note`. Pure. */
export const isPasswordExport = (firstLine: string): boolean => {
    const columns = new Set(
        firstLine
            .replace(/^\uFEFF/u, "")
            .split(",")
            .map((column) => column.trim().replace(/^"|"$/gu, "").toLowerCase()),
    );
    return ["name", "url", "username", "password"].every((column) => columns.has(column));
};

const firstLineOf = async (file: string): Promise<string> => {
    const handle = await open(file, "r");
    try {
        const buffer = Buffer.alloc(512);
        const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
        return buffer.subarray(0, bytesRead).toString("utf8").split(/\r?\n/u)[0] ?? "";
    } finally {
        await handle.close();
    }
};

export interface ExportFile {
    readonly path: string;
    readonly modifiedAt: number;
    readonly size: number;
}

// A file's time is written at the file system's grain (two seconds on FAT): a little before the button counts.
const SINCE_SLACK_MS = 2000;
const EXPORT_MAX_BYTES = 16 * 1024 * 1024;

/**
 * The newest password export saved into these folders since `since`: a `.csv` written after it with a password export's
 * header, and done being written (the same size a moment later). An older file, or another CSV, is never taken.
 */
export const findExportFile = async (folders: readonly string[], since: number, home: BrowserHome = hereHome()): Promise<ExportFile | undefined> => {
    const path = pathOf(home);
    const listed = await Promise.all(
        folders.map(async (folder) => {
            // a folder that cannot be listed holds no export to take
            const names: readonly string[] = await readdir(folder).catch(() => []);
            const csvs = names.filter((candidate) => candidate.toLowerCase().endsWith(".csv"));
            return await Promise.all(
                csvs.map(async (name): Promise<ExportFile | undefined> => {
                    const file = path.join(folder, name);
                    // a file gone between the listing and the look is not the export
                    const info = await stat(file).catch(() => undefined);
                    if (info === undefined || !info.isFile() || info.mtimeMs < since - SINCE_SLACK_MS || info.size === 0 || info.size > EXPORT_MAX_BYTES) {
                        return undefined;
                    }
                    return { path: file, modifiedAt: info.mtimeMs, size: info.size };
                }),
            );
        }),
    );
    // Check newest CSV candidates first so we stop as soon as the newest password export is found instead of opening all.
    const recent = listed
        .flat()
        .filter((file): file is ExportFile => file !== undefined)
        .sort((a, b) => b.modifiedAt - a.modifiedAt);
    let newest: ExportFile | undefined;
    for (const candidate of recent) {
        // a file that cannot be opened is not taken for the export
        if (isPasswordExport(await firstLineOf(candidate.path).catch(() => ""))) {
            newest = candidate;
            break;
        }
    }
    if (newest === undefined) {
        return undefined;
    }
    await sleep(250);
    // a file gone while it settled is not taken
    const again = await stat(newest.path).catch(() => undefined);
    return again !== undefined && again.size === newest.size && again.mtimeMs === newest.modifiedAt ? newest : undefined;
};

/**
 * `findExportFile` now, then again whenever one of the folders changes, until one is there or `waitMs` has passed: the
 * folders are watched, never looked at on a clock. One look runs at a time; changes meanwhile ask for one more.
 */
export const waitForExportFile = async (folders: readonly string[], since: number, waitMs: number, home: BrowserHome = hereHome()): Promise<ExportFile | undefined> => {
    // a look that fails finds nothing, and the next change looks again
    const lookOnce = (): Promise<ExportFile | undefined> => findExportFile(folders, since, home).catch(() => undefined);
    const first = await lookOnce();
    if (first !== undefined || waitMs <= 0) {
        return first;
    }
    return new Promise((resolve) => {
        const watchers: FSWatcher[] = [];
        let settled = false;
        let looking = false;
        let changedMeanwhile = false;
        const finish = (found: ExportFile | undefined): void => {
            if (settled) {
                return;
            }
            settled = true;
            clearTimeout(deadline);
            for (const watcher of watchers) {
                watcher.close();
            }
            resolve(found);
        };
        const look = async (): Promise<void> => {
            if (looking) {
                changedMeanwhile = true;
                return;
            }
            looking = true;
            changedMeanwhile = false;
            const found = await lookOnce();
            looking = false;
            if (found !== undefined) {
                finish(found);
            } else if (changedMeanwhile && !settled) {
                void look();
            }
        };
        // The last look, at the deadline, finds a file whose writing only just ended.
        const deadline = setTimeout(() => void lookOnce().then(finish), waitMs);
        for (const folder of folders) {
            try {
                const watcher = watch(folder, (_event, filename) => {
                    // Ignore unrelated Downloads activity when the OS reports a non-CSV filename.
                    if (filename === null || filename.toLowerCase().endsWith(".csv")) {
                        void look();
                    }
                });
                // a folder that stops being watchable is looked at once more, at the deadline
                watcher.on("error", () => undefined);
                watchers.push(watcher);
            } catch {
                // a folder that cannot be watched (gone, not allowed) is looked at once more, at the deadline
            }
        }
    });
};

/** The export's rows, each a list of cells, the header first: RFC 4180 as Chromium writes it. Pure; never logs a cell. */
const parseCsv = (csv: string): string[][] => {
    const rows: string[][] = [];
    let row: string[] = [];
    let cell = "";
    let quoted = false;
    const source = csv.replace(/^\uFEFF/u, "");
    const endRow = (): void => {
        row.push(cell);
        cell = "";
        if (row.length > 1 || row[0] !== "") {
            rows.push(row);
        }
        row = [];
    };
    for (let index = 0; index < source.length; index++) {
        const char = source[index];
        if (quoted) {
            if (char === '"' && source[index + 1] === '"') {
                cell += '"';
                index += 1;
            } else if (char === '"') {
                quoted = false;
            } else {
                cell += char;
            }
        } else if (char === '"') {
            quoted = true;
        } else if (char === ",") {
            row.push(cell);
            cell = "";
        } else if (char === "\n") {
            endRow();
        } else if (char !== "\r") {
            cell += char;
        }
    }
    if (cell !== "" || row.length > 0) {
        endRow();
    }
    return rows;
};

export interface ExportLogins {
    readonly rows: readonly FirefoxImportRow[];
    /** Rows with no password, or no place they are used. */
    readonly skipped: number;
}

/** A Chromium export's logins as the keyring's import rows. A password is kept as written, spaces and all. Pure. */
export const exportLogins = (csv: string): ExportLogins => {
    const [head, ...body] = parseCsv(csv);
    const names = (head ?? []).map((name) => name.trim().toLowerCase());
    const at = (name: string): number => names.indexOf(name);
    const [url, username, password] = [at("url"), at("username"), at("password")];
    let skipped = 0;
    const logins = body.flatMap((cells) => {
        const value = password < 0 ? "" : (cells[password] ?? "");
        if (value === "") {
            skipped += 1;
            return [];
        }
        return [{ url: (cells[url] ?? "").trim(), username: (cells[username] ?? "").trim(), password: value }];
    });
    const placedRows = firefoxImportRows(logins);
    return { rows: placedRows.rows, skipped: skipped + placedRows.skipped };
};

/** The export read and deleted at once, so it lies in plain text no longer than this takes. */
export interface TakenExport {
    readonly text: string;
    readonly deleted: boolean;
    /** Why it could not be deleted, said to the person with its path. */
    readonly deleteFailed?: string;
}

export const takeExportFile = async (file: string): Promise<TakenExport> => {
    const read = await readFile(file, "utf8");
    try {
        // A scanner may hold a new file for a moment on Windows: rm asks again (EBUSY, EPERM) before it fails. Only a
        // recursive rm retries; on one file it removes just that file. Gone already is deleted.
        await rm(file, { recursive: true, force: true, maxRetries: 5, retryDelay: 400 });
        return { text: read, deleted: true };
    } catch (error) {
        // Node's own words end by naming the call and the path, which the app says beside them already.
        return { text: read, deleted: false, deleteFailed: errorMessage(error).replace(/, (?:unlink|rm|rmdir) '.*'$/su, "") };
    }
};

// ---- the browser, opened ----

/** Where the browser's program is: its install folders first, then App Paths on Windows, PATH on Linux. */
const browserProgram = async (browser: BrowserPlace, home: BrowserHome): Promise<string | undefined> => {
    if (home.platform === "win32") {
        const roots = [home.env["ProgramFiles"], home.env["ProgramFiles(x86)"], home.localAppData].filter((root): root is string => root !== undefined && root !== "");
        for (const root of roots) {
            const exe = win32.join(root, ...browser.windowsExe.split("\\"));
            if (await exists(exe)) {
                return exe;
            }
        }
        const name = win32.basename(browser.windowsExe);
        for (const hive of ["HKCU", "HKLM"]) {
            // a hive with no App Paths entry for it names no program
            const read = await runBounded("reg.exe", ["query", `${hive}\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\App Paths\\${name}`, "/ve"], { timeoutMs: 10_000 }).catch(() => undefined);
            const exe = read?.exitCode === 0 ? /REG_(?:EXPAND_)?SZ\s+(.+)$/mu.exec(read.stdout.text)?.[1]?.trim().replace(/^"|"$/gu, "") : undefined;
            if (exe !== undefined && exe !== "" && (await exists(exe))) {
                return exe;
            }
        }
        return undefined;
    }
    for (const command of browser.linuxCommands) {
        const found = await onPath(command, home.env);
        if (found !== undefined) {
            return found;
        }
    }
    return undefined;
};

/** A new window of the profile, in front; whether it started. The export page cannot be opened this way, only pasted. */
export const openBrowser = async (profile: ChromiumProfile, home: BrowserHome = hereHome()): Promise<boolean> => {
    const program = await browserProgram(profile.browser, home);
    if (program === undefined) {
        return false;
    }
    const child = spawn(program, [`--profile-directory=${profile.dir}`], { detached: true, stdio: "ignore" });
    const started = await new Promise<boolean>((resolve) => {
        child.once("spawn", () => resolve(true));
        child.once("error", () => resolve(false));
    });
    child.unref();
    return started;
};

/** What the app asks a store by: `Brave/Default`. Pure. */
export const chromiumStoreId = (profile: ChromiumProfile): string => `${profile.browser.name}/${profile.dir}`;
