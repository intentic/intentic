import { copyFile, mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { posix, win32 } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { isMissing } from "@intentic/base/errors";
import { normalizeHost } from "@intentic/sandbox-contract/policy/keyring-origins";
import { KEYRING_PACKAGE_RE, type KeyringOrigin } from "@intentic/sandbox-contract/schemas/keyring";
import { z } from "zod";
import { decryptLoginValue, decryptPbe, type LoginKeys, NssFormatError, passwordChecks } from "./nss.js";

// PASSWORDS STRAIGHT FROM FIREFOX'S PROFILE, for the Passwords app's import (intentic-machine `keyring app
// import-firefox`). Run as the person's own user, since the protected service cannot see a home folder: the profiles
// profiles.ini names, under each place a Firefox install keeps them; their logins.json; and key4.db, which holds the key
// those logins are encrypted with (nss.ts). The profile is never written: Firefox may be running, holding key4.db
// open, so the database and its journal are copied to a private scratch folder together, the copy is read, and the
// scratch removed. Nothing here logs a value, a user name or an address.

export type FirefoxInstall = "firefox" | "snap" | "flatpak" | "store";

export interface FirefoxRoot {
    /** The folder holding profiles.ini. */
    readonly dir: string;
    readonly install: FirefoxInstall;
}

/** The folders each Firefox install keeps profiles.ini in, on this platform. Pure. */
export const firefoxRoots = (home: string, env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): FirefoxRoot[] => {
    if (platform === "win32") {
        const { join } = win32;
        const roaming = env["APPDATA"] || join(home, "AppData", "Roaming");
        const local = env["LOCALAPPDATA"] || join(home, "AppData", "Local");
        return [
            { dir: join(roaming, "Mozilla", "Firefox"), install: "firefox" },
            // The Microsoft Store's Firefox, whose AppData is redirected into its package.
            { dir: join(local, "Packages", "Mozilla.Firefox_n80bbvh6b1yt2", "LocalCache", "Roaming", "Mozilla", "Firefox"), install: "store" },
        ];
    }
    const { join } = posix;
    if (platform === "darwin") {
        return [{ dir: join(home, "Library", "Application Support", "Firefox"), install: "firefox" }];
    }
    const config = env["XDG_CONFIG_HOME"] || join(home, ".config");
    return [
        { dir: join(home, ".mozilla", "firefox"), install: "firefox" },
        // Firefox following the XDG base directories, for a profile made where ~/.mozilla never existed.
        { dir: join(config, "mozilla", "firefox"), install: "firefox" },
        // Ubuntu's Firefox is a snap.
        { dir: join(home, "snap", "firefox", "common", ".mozilla", "firefox"), install: "snap" },
        { dir: join(home, ".var", "app", "org.mozilla.firefox", ".mozilla", "firefox"), install: "flatpak" },
        { dir: join(home, ".var", "app", "org.mozilla.firefox", "config", "mozilla", "firefox"), install: "flatpak" },
    ];
};

export interface FirefoxProfileEntry {
    /** profiles.ini's name for it: `default-release`. */
    readonly name: string;
    /** The profile folder, absolute. */
    readonly path: string;
    /** The one Firefox opens: its install's `Default=`, or the profile marked `Default=1` where no install names one. */
    readonly default: boolean;
}

/** profiles.ini's profiles, their folders resolved against `root`. Pure. */
export const parseProfilesIni = (text: string, root: string, platform: NodeJS.Platform = process.platform): FirefoxProfileEntry[] => {
    const path = platform === "win32" ? win32 : posix;
    const sections: { name: string; keys: Map<string, string> }[] = [];
    for (const raw of text.split(/\r?\n/u)) {
        const line = raw.trim();
        const header = /^\[(.+)\]$/u.exec(line);
        if (header !== null) {
            sections.push({ name: header[1] ?? "", keys: new Map() });
            continue;
        }
        const equals = line.indexOf("=");
        if (equals > 0 && !line.startsWith(";") && !line.startsWith("#")) {
            sections.at(-1)?.keys.set(line.slice(0, equals).trim(), line.slice(equals + 1).trim());
        }
    }
    const folder = (keys: Map<string, string>): string | undefined => {
        const named = keys.get("Path");
        if (named === undefined || named === "") {
            return undefined;
        }
        const relative = keys.get("IsRelative") !== "0";
        return path.normalize(relative ? path.join(root, ...named.split("/")) : named);
    };
    const installDefaults = new Set(
        sections.filter((section) => section.name.startsWith("Install")).flatMap((section) => {
            const named = section.keys.get("Default");
            return named === undefined || named === "" ? [] : [path.normalize(path.join(root, ...named.split("/")))];
        }),
    );
    return sections
        .filter((section) => /^Profile\d+$/u.test(section.name))
        .flatMap((section) => {
            const at = folder(section.keys);
            if (at === undefined) {
                return [];
            }
            const marked = installDefaults.size > 0 ? installDefaults.has(at) : section.keys.get("Default") === "1";
            return [{ name: section.keys.get("Name") ?? path.basename(at), path: at, default: marked }];
        });
};

export interface FirefoxProfile extends FirefoxProfileEntry {
    readonly install: FirefoxInstall;
    /** Saved logins in logins.json, before any is read. */
    readonly logins: number;
    /** Whether key4.db is locked with a primary password, which reading it then needs. */
    readonly primaryPassword: boolean;
}

/** Why a profile's logins were not read: a primary password it needs (none given, or not this one), or anything else. */
export type FirefoxRefusal = { readonly ok: false; readonly code: "primary-password"; readonly wrong: boolean } | { readonly ok: false; readonly code: "unreadable"; readonly reason: string };

export interface FirefoxLogin {
    /** logins.json's `hostname`: the origin it was saved for, `https://github.com`, or `android://…@com.example.app/`. */
    readonly url: string;
    readonly username: string;
    readonly password: string;
}

export type FirefoxRead = { readonly ok: true; readonly logins: readonly FirefoxLogin[]; readonly skipped: number } | FirefoxRefusal;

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

const exists = async (path: string): Promise<boolean> => {
    try {
        await stat(path);
        return true;
    } catch (error) {
        if (isMissing(error)) {
            return false;
        }
        throw error;
    }
};

// logins.json as Firefox writes it, each login parsed on its own: one this build cannot read is counted, not fatal.
// `encType` 1 is SDR, how every login has been encrypted since Firefox 3.
const LoginsFileSchema = z.object({ logins: z.array(z.unknown()).catch([]) });
const StoredLoginSchema = z.object({ hostname: z.string(), encryptedUsername: z.string(), encryptedPassword: z.string(), encType: z.literal(1) });

const loginsIn = async (profile: string): Promise<readonly unknown[] | undefined> => {
    const text = await readIfThere(posixOrWin(profile).join(profile, "logins.json"));
    return text === undefined ? undefined : LoginsFileSchema.parse(JSON.parse(text)).logins;
};

const posixOrWin = (path: string): typeof posix => (/^[A-Za-z]:[\\/]|^\\\\/u.test(path) ? win32 : posix);

// SQLite's companions of a database in use: the write-ahead log, or the rollback journal of a write under way.
const COMPANIONS = ["", "-wal", "-journal"];

interface KeyStore {
    readonly globalSalt: Buffer;
    readonly check: Buffer;
    readonly keys: readonly { readonly id: string; readonly blob: Buffer }[];
}

/** key4.db read from a private copy; undefined where the profile has none. */
const readKeyStore = async (profile: string): Promise<KeyStore | undefined> => {
    const { join } = posixOrWin(profile);
    const source = join(profile, "key4.db");
    if (!(await exists(source))) {
        return undefined;
    }
    const scratch = await mkdtemp(posix.join(tmpdir(), "intentic-firefox-"));
    try {
        const copy = posix.join(scratch, "key4.db");
        for (const suffix of COMPANIONS) {
            try {
                await copyFile(`${source}${suffix}`, `${copy}${suffix}`);
            } catch (error) {
                // A companion is there only while Firefox has the database open, or mid-write.
                if (suffix === "" || !isMissing(error)) {
                    throw error;
                }
            }
        }
        // Opened writable so SQLite can replay a copied log into the copy; nothing is written to the profile.
        const db = new DatabaseSync(copy);
        try {
            const meta = db.prepare("SELECT item1, item2 FROM metaData WHERE id = 'password'").get();
            const rows = db.prepare("SELECT a11, a102 FROM nssPrivate").all();
            const salt = meta?.["item1"];
            const check = meta?.["item2"];
            if (!(salt instanceof Uint8Array) || !(check instanceof Uint8Array)) {
                throw new NssFormatError("metaData");
            }
            const keys = rows.flatMap((row) => {
                const blob = row["a11"];
                const id = row["a102"];
                return blob instanceof Uint8Array && id instanceof Uint8Array ? [{ id: Buffer.from(id).toString("hex"), blob: Buffer.from(blob) }] : [];
            });
            return { globalSalt: Buffer.from(salt), check: Buffer.from(check), keys };
        } finally {
            db.close();
        }
    } finally {
        await rm(scratch, { recursive: true, force: true });
    }
};

const unreadable = (reason: string): FirefoxRefusal => ({ ok: false, code: "unreadable", reason });

const OLD_FIREFOX = "This Firefox profile is from before Firefox 58, which Passwords cannot read. Export its passwords as a CSV file instead.";

/** Whether the profile's key4.db asks for a primary password; false where it has no key4.db at all. */
const lockedWithPassword = async (profile: string): Promise<boolean> => {
    try {
        const store = await readKeyStore(profile);
        return store !== undefined && !passwordChecks(store.check, store.globalSalt, "");
    } catch {
        // allow(silent-catch): a key store this cannot read is said when its logins are asked for, not in the list
        return false;
    }
};

/**
 * Every Firefox profile on this computer that has saved logins, the one Firefox opens first. A root, a profiles.ini
 * or a profile that is not there is simply not listed.
 */
export const findFirefoxProfiles = async (options: { readonly home?: string; readonly env?: NodeJS.ProcessEnv; readonly platform?: NodeJS.Platform } = {}): Promise<FirefoxProfile[]> => {
    const platform = options.platform ?? process.platform;
    const seen = new Set<string>();
    const found: FirefoxProfile[] = [];
    for (const root of firefoxRoots(options.home ?? homedir(), options.env ?? process.env, platform)) {
        const ini = await readIfThere((platform === "win32" ? win32 : posix).join(root.dir, "profiles.ini"));
        for (const entry of ini === undefined ? [] : parseProfilesIni(ini, root.dir, platform)) {
            if (seen.has(entry.path)) {
                continue;
            }
            seen.add(entry.path);
            // allow(silent-catch): a profile whose logins cannot be read is left out of the list; importing it would say why
            const logins = await loginsIn(entry.path).catch(() => undefined);
            if (logins === undefined || logins.length === 0) {
                continue;
            }
            found.push({ ...entry, install: root.install, logins: logins.length, primaryPassword: await lockedWithPassword(entry.path) });
        }
    }
    return found.sort((a, b) => Number(b.default) - Number(a.default));
};

/**
 * A profile's saved logins, decrypted with its primary password ("" or none for a profile without one). A login that
 * does not decrypt, or is not encrypted the way Firefox has since version 3, is counted in `skipped`.
 */
export const readFirefoxLogins = async (profile: string, primaryPassword = ""): Promise<FirefoxRead> => {
    let stored: readonly unknown[] | undefined;
    let store: KeyStore | undefined;
    try {
        stored = await loginsIn(profile);
        store = await readKeyStore(profile);
    } catch (error) {
        return unreadable(error instanceof NssFormatError ? error.message : "Firefox's saved passwords could not be read from this profile.");
    }
    if (stored === undefined) {
        return unreadable("This Firefox profile has no saved passwords.");
    }
    if (store === undefined) {
        return unreadable(OLD_FIREFOX);
    }
    const keys = new Map<string, Buffer[]>();
    try {
        // A password given for a profile that has none is no reason to refuse.
        const password = passwordChecks(store.check, store.globalSalt, primaryPassword) ? primaryPassword : passwordChecks(store.check, store.globalSalt, "") ? "" : undefined;
        if (password === undefined) {
            // Asked with none, it is the password the profile needs; asked with one, it was not this profile's.
            return { ok: false, code: "primary-password", wrong: primaryPassword !== "" };
        }
        for (const { id, blob } of store.keys) {
            try {
                keys.set(id, [...(keys.get(id) ?? []), decryptPbe(blob, store.globalSalt, password)]);
            } catch (error) {
                if (error instanceof NssFormatError) {
                    throw error;
                }
                // allow(silent-catch): a key that does not open is one no login below can use; those are counted
            }
        }
    } catch (error) {
        return unreadable(error instanceof NssFormatError ? error.message : "Firefox's key store could not be read.");
    }
    return decryptAll(stored, keys);
};

const decryptAll = (stored: readonly unknown[], keys: LoginKeys): FirefoxRead => {
    const logins: FirefoxLogin[] = [];
    let skipped = 0;
    for (const raw of stored) {
        const login = StoredLoginSchema.safeParse(raw);
        if (!login.success) {
            skipped += 1;
            continue;
        }
        const { hostname, encryptedUsername, encryptedPassword } = login.data;
        try {
            const username = decryptLoginValue(encryptedUsername, keys);
            const password = decryptLoginValue(encryptedPassword, keys);
            if (username === undefined || password === undefined || password === "") {
                skipped += 1;
                continue;
            }
            logins.push({ url: hostname, username, password });
        } catch {
            // allow(silent-catch): one login Firefox left corrupt is counted, and the rest still come in
            skipped += 1;
        }
    }
    return { ok: true, logins, skipped };
};

/** Where a Firefox login is used: a site by its host, an Android app by its package. Undefined for anything else. Pure. */
const originOfFirefoxLogin = (url: string): KeyringOrigin | undefined => {
    const android = /^android:\/\/[^@]*@([^/]+)/u.exec(url);
    if (android !== null) {
        const pkg = android[1] ?? "";
        return KEYRING_PACKAGE_RE.test(pkg) ? { kind: "package", package: pkg } : undefined;
    }
    try {
        const parsed = new URL(url);
        if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
            return undefined;
        }
        const host = normalizeHost(parsed.hostname);
        return host === "" || (!host.includes(".") && host !== "localhost") ? undefined : { kind: "site", host };
    } catch {
        // allow(silent-catch): an origin that is no address is a login with no place, counted as skipped by the caller
        return undefined;
    }
};

export interface FirefoxImportRow {
    readonly origin: KeyringOrigin;
    readonly username?: string;
    readonly value: string;
}

// The most a value or a user name sent on to the keyring may be (the app's own import takes no more).
const VALUE_MAX = 32 * 1024;
const USERNAME_MAX = 256;

export interface FirefoxImportRows {
    readonly rows: readonly FirefoxImportRow[];
    /** Logins with no place they are used (a Firefox account's own, a proxy's), or a value too long to be one. */
    readonly skipped: number;
}

/** The logins as rows for the keyring's import, each with the place it is used; one with none is counted. Pure. */
export const firefoxImportRows = (logins: readonly FirefoxLogin[]): FirefoxImportRows => {
    const rows: FirefoxImportRow[] = [];
    let skipped = 0;
    for (const login of logins) {
        const origin = originOfFirefoxLogin(login.url);
        if (origin === undefined || login.password.length > VALUE_MAX) {
            skipped += 1;
            continue;
        }
        const username = login.username.trim().slice(0, USERNAME_MAX);
        rows.push(username === "" ? { origin, value: login.password } : { origin, username, value: login.password });
    }
    return { rows, skipped };
};
