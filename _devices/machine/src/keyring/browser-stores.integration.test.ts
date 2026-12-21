import { mkdir, mkdtemp, readdir, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { CaptureCandidate } from "@intentic/sandbox-contract/policy/keyring-origins";
import {
    type BrowserHome,
    chromiumProfiles,
    chromiumStoreId,
    exportFolders,
    exportLogins,
    findExportFile,
    isPasswordExport,
    missingFrom,
    parseLocalState,
    parseShellFolder,
    parseUserDirs,
    preferredDownloads,
    readChromiumLogins,
    takeExportFile,
    waitForExportFile,
} from "./browser-stores.js";

// A Chromium browser's saved passwords as Passwords finds them: its profiles from Local State, each one's logins counted
// from a private copy of `Login Data` (never a value), how many the vault lacks, and its own CSV export found in
// Downloads after the button was pressed, read and deleted.

let home: string;
const linux = (): BrowserHome => ({ platform: "linux", home, localAppData: join(home, "AppData", "Local"), env: { PATH: "" } });

beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), "browser-stores-"));
});
afterEach(async () => {
    await rm(home, { recursive: true, force: true });
});

interface Login {
    readonly url: string;
    readonly username: string;
    readonly password: string;
    readonly never?: boolean;
}

// A login database in Chromium's shape, the columns read here and a value that is only ever measured.
const loginData = (file: string, logins: readonly Login[]): void => {
    const db = new DatabaseSync(file);
    db.exec("CREATE TABLE logins (origin_url VARCHAR NOT NULL, signon_realm VARCHAR NOT NULL, username_value VARCHAR, password_value BLOB, blacklisted_by_user INTEGER NOT NULL)");
    const insert = db.prepare("INSERT INTO logins VALUES (?, ?, ?, ?, ?)");
    for (const login of logins) {
        const realm = login.url.startsWith("android://") ? login.url : `${new URL(login.url).origin}/`;
        insert.run(login.url.startsWith("android://") ? "" : login.url, realm, login.username, Buffer.from(login.password === "" ? "" : `v20${login.password}`), login.never === true ? 1 : 0);
    }
    db.close();
};

const brave = async (logins: readonly Login[], profiles: Record<string, string> = { Default: "Ada" }): Promise<string> => {
    const data = join(home, ".config", "BraveSoftware", "Brave-Browser");
    await mkdir(data, { recursive: true });
    await writeFile(join(data, "Local State"), JSON.stringify({ profile: { info_cache: Object.fromEntries(Object.entries(profiles).map(([dir, name]) => [dir, { name }])), last_used: "Default" } }));
    for (const dir of Object.keys(profiles)) {
        await mkdir(join(data, dir), { recursive: true });
        loginData(join(data, dir, "Login Data"), dir === "Default" ? logins : []);
    }
    return data;
};

const entry = (name: string, hosts: readonly string[], username?: string): CaptureCandidate => ({ name, rules: { programs: [], packages: [], hosts, askpass: [] }, username });

describe("the profiles and their logins", () => {
    it("lists each profile with a login database, names it as the browser does, and counts logins without a value", async () => {
        await brave(
            [
                { url: "https://github.com/login", username: "ada", password: "one" },
                { url: "https://gitlab.com/users/sign_in", username: "ada", password: "two" },
                { url: "https://bank.example.com/", username: "", password: "", never: true },
                { url: "https://accounts.example.com/", username: "fed", password: "" },
                { url: "android://hash@com.example.app/", username: "ada", password: "three" },
            ],
            { Default: "Ada", "Profile 1": "Work" },
        );
        const profiles = await chromiumProfiles(linux());
        expect(profiles.map((profile) => [chromiumStoreId(profile), profile.name, profile.default])).toEqual([
            ["Brave/Default", "Ada", true],
            ["Brave/Profile 1", "Work", false],
        ]);
        const before = (await readdir(tmpdir())).filter((name) => name.startsWith("intentic-logins-")).length;
        const logins = await readChromiumLogins(profiles[0]?.path ?? "");
        // A "never for this site" and a sign-in with no password are not passwords the export brings.
        expect(logins).toEqual([
            { url: "https://github.com/login", username: "ada" },
            { url: "https://gitlab.com/users/sign_in", username: "ada" },
            { url: "android://hash@com.example.app/", username: "ada" },
        ]);
        expect(JSON.stringify(logins)).not.toContain("one");
        // The private copy is gone once counted.
        expect((await readdir(tmpdir())).filter((name) => name.startsWith("intentic-logins-")).length).toBe(before);
        expect(await readChromiumLogins(profiles[1]?.path ?? "")).toEqual([]);
    });

    it("counts what the vault lacks by place and user, as the import would find an entry to update", () => {
        const logins = [
            { url: "https://github.com/login", username: "ada" },
            { url: "https://github.com/session", username: "Ada" },
            { url: "https://github.com/login", username: "babbage" },
            { url: "https://gist.github.com/", username: "ada" },
            { url: "https://linear.app/", username: "ada" },
            { url: "chrome://settings", username: "x" },
        ];
        expect(missingFrom(logins, [])).toBe(4);
        // github.com for ada covers its subdomain too; another account on it is still missing.
        expect(missingFrom(logins, [entry("GITHUB_COM", ["github.com"], "ada")])).toBe(2);
        expect(missingFrom(logins, [entry("GITHUB_COM", ["github.com"], "ada"), entry("GITHUB_B", ["github.com"], "babbage"), entry("LINEAR", ["linear.app"], "ada")])).toBe(0);
    });

    it("reads Local State's names and last profile, and nothing from a file mid-write", () => {
        expect(parseLocalState(JSON.stringify({ profile: { info_cache: { Default: { name: "radarsu" }, "Profile 2": {} }, last_used: "Profile 2" } }))).toEqual({
            profiles: [
                { dir: "Default", name: "radarsu" },
                { dir: "Profile 2", name: "Profile 2" },
            ],
            lastUsed: "Profile 2",
        });
        expect(parseLocalState(`{"profile": {"info_ca`)).toEqual({ profiles: [] });
    });
});

describe("where the export lands", () => {
    it("watches the profile's own download folder and the system's", async () => {
        const data = await brave([{ url: "https://github.com/", username: "ada", password: "x" }]);
        await writeFile(join(data, "Default", "Preferences"), JSON.stringify({ download: { default_directory: "/mnt/data/dl" } }));
        await mkdir(join(home, ".config"), { recursive: true });
        await writeFile(join(home, ".config", "user-dirs.dirs"), `XDG_DESKTOP_DIR="$HOME/Desktop"\nXDG_DOWNLOAD_DIR="$HOME/Pobrane"\n`);
        const [profile] = await chromiumProfiles(linux());
        expect(profile === undefined ? [] : await exportFolders(profile, linux())).toEqual(["/mnt/data/dl", join(home, "Pobrane")]);
    });

    it("reads Windows' Downloads folder and XDG's, and a profile's own", () => {
        expect(parseShellFolder("\r\nHKEY_CURRENT_USER\\…\\Shell Folders\r\n    {374DE290-123F-4565-9164-39C4925E467B}    REG_SZ    C:\\Users\\radar\\Downloads\r\n")).toBe("C:\\Users\\radar\\Downloads");
        expect(parseShellFolder("ERROR: The system was unable to find the specified registry key or value.")).toBeUndefined();
        expect(parseUserDirs(`XDG_DOWNLOAD_DIR="$HOME/Downloads"`, "/home/ada")).toBe("/home/ada/Downloads");
        // `$HOME/` alone is the folder turned off.
        expect(parseUserDirs(`XDG_DOWNLOAD_DIR="$HOME/"`, "/home/ada")).toBeUndefined();
        expect(preferredDownloads(JSON.stringify({ download: { prompt_for_download: false } }))).toBeUndefined();
        expect(preferredDownloads(JSON.stringify({ download: { default_directory: "D:\\Pobrane" } }))).toBe("D:\\Pobrane");
    });

    it("takes the newest password export saved after the press, never an older one or another CSV", async () => {
        const folder = join(home, "Downloads");
        await mkdir(folder);
        const since = Date.now();
        const old = join(folder, "Brave Passwords (1).csv");
        await writeFile(old, "name,url,username,password,note\n");
        await utimes(old, new Date(since - 60_000), new Date(since - 60_000));
        await writeFile(join(folder, "statement.csv"), "date,amount\n2026-12-01,12\n");
        expect(await findExportFile([folder, join(home, "nowhere")], since, linux())).toBeUndefined();
        const fresh = join(folder, "Brave Passwords.csv");
        await writeFile(fresh, "\uFEFFname,url,username,password,note\ngithub.com,https://github.com/,ada,x,\n");
        expect((await findExportFile([folder], since, linux()))?.path).toBe(fresh);
        expect(isPasswordExport(`"name","url","username","password"`)).toBe(true);
        expect(isPasswordExport("url,username,password,httpRealm")).toBe(false);
    });

    it("hears the export land in a watched folder, and gives up at the deadline", async () => {
        const folder = join(home, "Watched");
        await mkdir(folder);
        const since = Date.now();
        const file = join(folder, "Chrome Passwords.csv");
        // A deadline far past the test's own: only hearing the file can end the wait in time.
        const waiting = waitForExportFile([folder, join(home, "nowhere")], since, 600_000, linux());
        setTimeout(() => void writeFile(file, "name,url,username,password,note\n"), 150);
        expect((await waiting)?.path).toBe(file);
        expect(await waitForExportFile([join(home, "nowhere")], Date.now() + 60_000, 300, linux())).toBeUndefined();
    });
});

describe("the export, read", () => {
    it("reads Chromium's CSV as import rows: quoted cells, an app's login, a blank password left out", () => {
        const csv = [
            "name,url,username,password,note",
            `github.com,https://github.com/login,ada,"a,b ""c""",`,
            `com.example.app,android://hash@com.example.app/,ada, lead space,`,
            `example.org,https://example.org/,ada,,`,
            `nowhere,chrome://settings,ada,x,"two\nlines"`,
        ].join("\r\n");
        const { rows, skipped } = exportLogins(csv);
        expect(rows).toEqual([
            { origin: { kind: "site", host: "github.com" }, username: "ada", value: `a,b "c"` },
            { origin: { kind: "package", package: "com.example.app" }, username: "ada", value: " lead space" },
        ]);
        expect(skipped).toBe(2);
    });

    it("reads the file and deletes it at once", async () => {
        const file = join(home, "Brave Passwords.csv");
        await writeFile(file, "name,url,username,password,note\n");
        expect(await takeExportFile(file)).toEqual({ text: "name,url,username,password,note\n", deleted: true });
        expect(await readdir(home)).not.toContain("Brave Passwords.csv");
    });
});
