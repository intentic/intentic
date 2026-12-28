import type { DesktopEntry } from "@intentic/desktop-automation/desktop-entries";
import { InstalledAppSchema } from "@intentic/sandbox-contract/schemas/native-apps";
import type { CatalogApp } from "./linux-catalog.js";
import { type InstalledInputs, installedApps, type ReadApp, runsApp } from "./installed.js";

const listing = (id: string, name: string, debian: string, desktop: readonly string[], flatpak?: string): CatalogApp => ({
    id,
    name,
    summary: name,
    category: "tools",
    mark: { slug: id, color: "#123456" },
    builds: ["linux"],
    packages: { debian, ...(flatpak === undefined ? {} : { flatpak }) },
    sandbox: { desktop: [...desktop] },
});

const CATALOG: readonly CatalogApp[] = [
    listing("gimp", "GIMP", "gimp", ["gimp"], "org.gimp.GIMP"),
    listing("calibre", "calibre", "calibre", ["calibre-gui", "calibre-ebook-viewer"], "com.calibre_ebook.calibre"),
];

const read = (id: string, name: string, file = `/usr/share/applications/${id}.desktop`, text = "[Desktop Entry]\n"): ReadApp => {
    const entry: DesktopEntry = { id, name, note: null, icon: null, argv: [`/usr/bin/${id}`] };
    return { entry, file, text, icon: null };
};

const inputs = (apps: readonly ReadApp[], extra: Partial<InstalledInputs> = {}): InstalledInputs => ({
    apps,
    catalog: CATALOG,
    owners: new Map(apps.map(({ entry, file }) => [file, entry.id.split("-")[0] ?? entry.id])),
    packages: new Map([["gimp", { version: "3.0.4-3", sizeBytes: 50_000_000 }]]),
    declared: new Set(),
    sinceBirth: new Set(),
    kept: new Map(),
    appImages: { apps: "/opt/intentic-appimages", entries: "/usr/local/share/applications" },
    running: () => false,
    opens: () => "browsers",
    problems: new Map(),
    ...extra,
});

describe("installedApps", () => {
    test("leaves the Windows apps source's entries to it", () => {
        const apps = installedApps(
            inputs([
                read("wine-notepad", "Notepad++", "/srv/project/.intentic/local/windows-apps/share/applications/wine-notepad.desktop"),
                read("winapp-7zip", "7-Zip", "/root/.local/share/applications/winapp-7zip.desktop", "[Desktop Entry]\nX-Intentic-WinApp=7zip\n"),
                read("xterm", "XTerm"),
            ]),
        );
        expect(apps.map(({ app }) => app.key)).toEqual(["debian:xterm"]);
    });

    test("keeps an app's other windows out of the dock while its own is there", () => {
        const both = installedApps(inputs([read("calibre-gui", "calibre"), read("calibre-ebook-viewer", "E-book viewer")]));
        expect(both.map(({ app }) => app.key)).toEqual(["debian:calibre-gui"]);
        const alone = installedApps(inputs([read("calibre-ebook-viewer", "E-book viewer")]));
        expect(alone.map(({ app }) => app.name)).toEqual(["E-book viewer"]);
    });

    test("lets the owner remove what was declared or installed since the sandbox started, never the image's own", () => {
        const apps = [read("gimp", "GIMP"), read("xterm", "XTerm"), read("vim", "Vim")];
        const held = installedApps(inputs(apps, { declared: new Set(["gimp"]), sinceBirth: new Set(["vim"]) }));
        expect(held.map(({ app }) => [app.key, app.removable])).toEqual([
            ["debian:gimp", true],
            ["debian:vim", true],
            ["debian:xterm", false],
        ]);
    });

    test("knows an AppImage this source unpacked by its key, and only under its own folder", () => {
        const entry = "[Desktop Entry]\nX-Intentic-AppImage=kdenlive\n";
        const own = read("intentic-appimage-kdenlive", "Kdenlive", "/usr/local/share/applications/intentic-appimage-kdenlive.desktop", entry);
        const elsewhere = read("fake", "Fake", "/usr/share/applications/fake.desktop", entry);
        const held = installedApps(inputs([own, elsewhere], { owners: new Map() }));
        expect(held.map(({ app, appImage }) => [app.name, appImage, app.removable])).toEqual([
            ["Fake", undefined, false],
            ["Kdenlive", "/opt/intentic-appimages/kdenlive", true],
        ]);
    });
});

describe("an installed app's commands", () => {
    const MAIL = [
        "[Desktop Entry]",
        "Name=Mail",
        "Actions=ComposeMessage;new_window;compose-message;long;",
        "[Desktop Action ComposeMessage]",
        "Name=Write new message",
        "Exec=mail -compose",
        "[Desktop Action new_window]",
        "Name=New window",
        "Exec=mail --new",
        "[Desktop Action compose-message]",
        "Name=The same word again",
        "Exec=mail -again",
        "[Desktop Action long]",
        `Name=${"a name no bar has room for ".repeat(3)}`,
        "Exec=mail --long",
    ].join("\n");
    const mail = read("mail", "Mail", undefined, MAIL);

    test("are its desktop entry's, each by a word of the contract's", () => {
        const [held] = installedApps(inputs([mail]));
        expect(held?.app.commands).toEqual([
            { id: "compose-message", label: "Write new message" },
            { id: "new-window", label: "New window" },
        ]);
        expect(held?.commands.map(({ argv }) => argv)).toEqual([["mail", "-compose"], ["mail", "--new"]]);
        expect(InstalledAppSchema.safeParse(held?.app).success).toBe(true);
        expect(installedApps(inputs([read("xterm", "XTerm")]))[0]?.app).not.toHaveProperty("commands");
    });

    test("are its recipe's where that names any, after the app's own start", () => {
        const known = listing("mail", "Mail", "mail", ["mail"]);
        const commands = [{ id: "archive", label: "Open archive", args: ["--archive"] }];
        const [held] = installedApps(inputs([mail], { catalog: [{ ...known, sandbox: { ...known.sandbox, commands } }] }));
        expect(held?.app.commands).toEqual([{ id: "archive", label: "Open archive" }]);
        expect(held?.commands[0]?.argv).toEqual(["/usr/bin/mail", "--archive"]);
    });
});

describe("runsApp", () => {
    const processes = [
        { pid: 10, parent: 1, group: 10, exe: "/usr/bin/python3.13", argv: ["/usr/bin/python3", "/usr/bin/calibre"] },
        { pid: 20, parent: 1, group: 20, exe: "/opt/intentic-appimages/kdenlive/usr/bin/kdenlive", argv: ["kdenlive"] },
        { pid: 30, parent: 1, group: 30, exe: "/usr/lib/gimp/3.0/gimp", argv: ["gimp"] },
    ];

    test("finds an app by its program, a script's interpreter, its AppImage folder, or a group started here", () => {
        expect(runsApp(processes, { program: "/usr/bin/calibre", groups: new Set(), folder: undefined })).toBe(true);
        expect(runsApp(processes, { program: undefined, groups: new Set(), folder: "/opt/intentic-appimages/kdenlive" })).toBe(true);
        expect(runsApp(processes, { program: "/usr/bin/gimp", groups: new Set([30]), folder: undefined })).toBe(true);
        expect(runsApp(processes, { program: "/usr/bin/inkscape", groups: new Set([99]), folder: "/opt/intentic-appimages/kden" })).toBe(false);
    });
});
