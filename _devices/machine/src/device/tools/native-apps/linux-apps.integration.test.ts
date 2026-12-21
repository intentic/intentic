import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
    entryKeys,
    expandFieldCodes,
    flatpakRunOf,
    notShownBecause,
    parseDpkgOwners,
    parseDpkgVersions,
    parseFlatpakList,
    programOf,
    readDesktopEntries,
    readLinuxApps,
    readLinuxRunning,
    splitExec,
} from "./linux-apps.js";

// A Linux computer's apps are what its launcher shows: the desktop entries, read by the rules a launcher reads them by.

const scratch = async (): Promise<string> => await mkdtemp(join(tmpdir(), "linux-apps-"));

const entry = (keys: Record<string, string>): string =>
    ["[Desktop Entry]", ...Object.entries({ Type: "Application", ...keys }).map(([key, value]) => `${key}=${value}`), "", "[Desktop Action new]", "Name=New window", "Exec=other"].join("\n");

const place = async (dir: string, name: string, text: string): Promise<void> => {
    await mkdir(join(dir, "applications", ...name.split("/").slice(0, -1)), { recursive: true });
    await writeFile(join(dir, "applications", name), text);
};

test("Exec is split as the spec quotes it, and an unclosed quote is no command", () => {
    expect(splitExec('"/opt/My App/app" --name "say \\"hi\\"" %U')).toEqual(["/opt/My App/app", "--name", 'say "hi"', "%U"]);
    expect(splitExec('app "unclosed')).toBeUndefined();
});

test("field codes for files go, %i becomes --icon, %c the name, %% a percent", () => {
    expect(expandFieldCodes(["app", "%U", "%i", "--title=%c", "100%%"], { name: "Gimp", icon: "gimp", file: "/x.desktop" })).toEqual([
        "app",
        "--icon",
        "gimp",
        "--title=Gimp",
        "100%",
    ]);
});

test("only the Desktop Entry group's keys are the app's", () => {
    expect(entryKeys(entry({ Name: "Gimp", Exec: "gimp" })).get("Exec")).toBe("gimp");
});

test("an entry a launcher would not show is not an app", () => {
    const keys = (more: Record<string, string>): ReadonlyMap<string, string> => entryKeys(entry({ Name: "A", Exec: "a", ...more }));
    expect(notShownBecause(keys({}), ["GNOME"])).toBeUndefined();
    expect(notShownBecause(keys({ NoDisplay: "true" }), ["GNOME"])).toBe("hidden from launchers");
    expect(notShownBecause(keys({ Terminal: "true" }), ["GNOME"])).toBe("a terminal program");
    expect(notShownBecause(keys({ OnlyShowIn: "KDE;" }), ["GNOME"])).toBe("made for another desktop");
    expect(notShownBecause(keys({ OnlyShowIn: "KDE;GNOME;" }), ["ubuntu", "GNOME"])).toBeUndefined();
    expect(notShownBecause(keys({ NotShowIn: "GNOME;" }), ["GNOME"])).toBe("kept off this desktop");
    expect(notShownBecause(entryKeys("[Desktop Entry]\nType=Link\nName=A\nURL=x"), [])).toBe("not an application");
});

test("the program an entry starts is past env and its assignments, and a Flatpak's is its app id", () => {
    expect(programOf(["env", "GDK_BACKEND=x11", "-u", "/usr/bin/app", "--flag"])).toBe("/usr/bin/app");
    expect(programOf(["app"])).toBe("app");
    expect(flatpakRunOf(["/usr/bin/flatpak", "run", "--branch=stable", "--command=gimp", "org.gimp.GIMP", "@@u", "@@"])).toBe("org.gimp.GIMP");
    expect(flatpakRunOf(["/usr/bin/gimp"])).toBeUndefined();
});

test("Flatpak's and dpkg's answers are read line by line", () => {
    expect(parseFlatpakList("org.gimp.GIMP\t2.10.38\tuser\ncom.discordapp.Discord\t0.0.70\tsystem\n\n")).toEqual([
        { id: "org.gimp.GIMP", version: "2.10.38", installation: "user" },
        { id: "com.discordapp.Discord", version: "0.0.70", installation: "system" },
    ]);
    expect(parseDpkgOwners("gimp: /usr/share/applications/gimp.desktop\nlibreoffice-writer:amd64, other: /usr/share/applications/w.desktop\ndpkg-query: no path found\n")).toEqual(
        new Map([
            ["/usr/share/applications/gimp.desktop", "gimp"],
            ["/usr/share/applications/w.desktop", "libreoffice-writer"],
        ]),
    );
    expect(parseDpkgVersions("gimp\t2.10.36-3\nbroken\t\n")).toEqual(new Map([["gimp", "2.10.36-3"]]));
});

// The first file of an id decides it: a user's copy with Hidden=true hides the system's, as on the desktop itself.
test("entries are read in the launcher's order: the user's copy of an id decides it, and a subfolder is part of the id", async () => {
    const root = await scratch();
    try {
        const home = join(root, "home");
        const system = join(root, "system");
        await place(join(home, ".local/share"), "hidden.desktop", entry({ Name: "Hidden", Exec: "hidden", Hidden: "true" }));
        await place(system, "hidden.desktop", entry({ Name: "Hidden", Exec: "hidden" }));
        await place(system, "kde/okular.desktop", entry({ Name: "Okular", Exec: "okular %U" }));
        await place(system, "only-kde.desktop", entry({ Name: "Only KDE", Exec: "k", OnlyShowIn: "KDE;" }));
        await place(system, "absent.desktop", entry({ Name: "Absent", Exec: "absent", TryExec: "/no/such/program" }));
        await place(system, "beta.desktop", entry({ Name: "Beta", Exec: "beta" }));
        const read = await readDesktopEntries({ home, env: { XDG_DATA_DIRS: system, XDG_CURRENT_DESKTOP: "GNOME" } });
        expect(read.map((one) => [one.id, one.name, one.argv])).toEqual([
            ["beta", "Beta", ["beta"]],
            ["kde-okular", "Okular", ["okular"]],
        ]);
    } finally {
        await rm(root, { recursive: true, force: true });
    }
});

test("a user's Flatpak is its package, installed for this user, with its theme icon", async () => {
    const root = await scratch();
    try {
        const home = join(root, "home");
        const exports = join(home, ".local/share/flatpak/exports/share");
        await place(exports, "org.gimp.GIMP.desktop", entry({ Name: "GNU Image Manipulation Program", Exec: "/usr/bin/flatpak run --branch=stable org.gimp.GIMP @@u %U @@", Icon: "org.gimp.GIMP" }));
        await mkdir(join(exports, "icons/hicolor/48x48/apps"), { recursive: true });
        await writeFile(join(exports, "icons/hicolor/48x48/apps/org.gimp.GIMP.png"), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
        const [gimp] = await readLinuxApps({ home, env: { XDG_DATA_DIRS: join(root, "empty") } });
        expect(gimp?.id).toBe("org.gimp.GIMP");
        expect(gimp?.package).toEqual({ manager: "flatpak", id: "org.gimp.GIMP" });
        expect(gimp?.scope).toBe("user");
        expect(gimp?.running.flatpak).toBe("org.gimp.GIMP");
        expect(gimp?.running.names).toEqual([]);
        expect(gimp?.icon).toBe("data:image/png;base64,iVBORw==");
        expect(gimp?.launch).toMatchObject({ kind: "desktop-entry", id: "org.gimp.GIMP" });
    } finally {
        await rm(root, { recursive: true, force: true });
    }
});

test("what runs is each process's executable, the first word of its command line, and the script an interpreter runs", async () => {
    const proc = await scratch();
    try {
        await mkdir(join(proc, "41"));
        await writeFile(join(proc, "41", "cmdline"), "/usr/bin/python3\0/usr/bin/meld\0");
        await symlink("/usr/lib/firefox/firefox", join(proc, "41", "exe"));
        await mkdir(join(proc, "self"));
        const running = await readLinuxRunning(proc);
        expect([...running.paths].toSorted()).toEqual(["/usr/bin/meld", "/usr/bin/python3", "/usr/lib/firefox/firefox"]);
        expect(running.names.has("firefox")).toBe(true);
    } finally {
        await rm(proc, { recursive: true, force: true });
    }
});
